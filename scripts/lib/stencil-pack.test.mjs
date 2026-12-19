import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";

import {
  LICENSE_NOTE,
  PACK_SCHEMA,
  convertStencilSet,
  decodeStencilArchive,
  geometryOf,
  listStencilSets,
  serializePack,
  slugify,
  toUnit,
} from "./stencil-pack.mjs";
import { parseArgs } from "../convert-drawio-stencils.mjs";

/** 画图类节点与坐标属性（与解码逻辑里的两张表一致）。 */
const DRAW_NODES = new Set([
  "move",
  "line",
  "quad",
  "curve",
  "arc",
  "rect",
  "roundrect",
  "ellipse",
  "text",
  "image",
  "include-shape",
]);
const X_ATTRS = new Set(["x", "x1", "x2", "x3"]);
const Y_ATTRS = new Set(["y", "y1", "y2", "y3"]);

/**
 * 测试用编码器：把一棵树按档案格式写回去，与 `decodeStencilArchive` 互逆。
 * 数值能写成「千分之整数」且还原后文本不变的，按数值（差分 varint）编码；其余按字符串编码。
 */
function encodeArchive(root) {
  const ops = [];
  const streams = [[], [], []];
  const strings = [];
  const names = new Map();
  const attrNames = new Map();
  let x = 0;
  let y = 0;
  let running = new Map();

  const varint = (n) => {
    let value = n < 0 ? -2 * n - 1 : 2 * n;
    const bytes = [];
    do {
      let byte = value % 128;
      value = Math.floor(value / 128);
      if (value > 0) byte += 128;
      bytes.push(byte);
    } while (value > 0);
    return bytes;
  };
  /** 名字表、属性名表都是「第一次用到时」从字符串表里按顺序取，编码时按同样的顺序写进去。 */
  const intern = (table, text) => {
    if (!table.has(text)) {
      table.set(text, table.size);
      strings.push(text);
    }
    return table.get(text);
  };

  const visit = (node) => {
    if (node.name === "shape") {
      x = 0;
      y = 0;
      running = new Map();
    }
    const attrs = Object.entries(node.attrs);
    ops.push(intern(names, node.name) * 2 + (node.children.length === 0 ? 1 : 0), attrs.length);
    const draws = DRAW_NODES.has(node.name);
    for (const [attr, text] of attrs) {
      ops.push(intern(attrNames, attr));
      const thousandths = Math.round(Number(text) * 1000);
      if (Number.isNaN(thousandths) || String(thousandths / 1000) !== text) {
        ops.push(0);
        strings.push(text);
        continue;
      }
      ops.push(1);
      if (draws && X_ATTRS.has(attr)) {
        streams[0].push(...varint(thousandths - x));
        x = thousandths;
      } else if (draws && Y_ATTRS.has(attr)) {
        streams[1].push(...varint(thousandths - y));
        y = thousandths;
      } else {
        const key = `${node.name} ${attr}`;
        streams[2].push(...varint(thousandths - (running.get(key) ?? 0)));
        running.set(key, thousandths);
      }
    }
    for (const child of node.children) visit(child);
    if (node.children.length > 0) ops.push(255);
  };
  visit(root);

  const sections = [
    Buffer.from(ops),
    ...streams.map((stream) => Buffer.from(stream)),
    Buffer.from(`${strings.join("\0")}\0`, "utf8"),
  ];
  const header = Buffer.alloc(20);
  sections.forEach((section, index) => header.writeUInt32BE(section.length, index * 4));
  return deflateRawSync(Buffer.concat([header, ...sections])).toString("base64");
}

/** 造节点的简写：`el("shape", { name: "Card" }, el("foreground", {}, ...))`。 */
const el = (name, attrs, ...children) => ({ name, attrs, children });
const leaf = (name, attrs = {}) => el(name, attrs);

/** 去掉解码结果里的 `parent` 指针，方便比较。 */
const strip = (node) => ({
  name: node.name,
  attrs: node.attrs,
  children: node.children.map(strip),
});

/** 一条从 (x0, y0) 走过若干点的折线路径（每个点一条 line，最后一条 close 可选）。 */
const polyline = (points, { close = true, attrs = {} } = {}) =>
  el(
    "path",
    attrs,
    leaf("move", { x: String(points[0][0]), y: String(points[0][1]) }),
    ...points.slice(1).map(([x, y]) => leaf("line", { x: String(x), y: String(y) })),
    ...(close ? [leaf("close")] : []),
  );

/** 轴对齐的矩形环：从左上角顺时针走一圈。 */
const ring = (x, y, w, h) => [
  [x, y],
  [x + w, y],
  [x + w, y + h],
  [x, y + h],
];

/** 环的单位框路径：四个角顺时针 + Z。 */
const ringPath = (x, y, w, h, width, height) => {
  const u = (value, size) => Math.round((value / size) * 10000) / 10000;
  return ring(x, y, w, h)
    .map(([px, py], index) => `${index === 0 ? "M" : "L"} ${u(px, width)} ${u(py, height)}`)
    .join(" ")
    .concat(" Z");
};

/** `<rect>` 图元的单位框路径（横平竖直用 H / V）。 */
const rectPath = (x, y, w, h, width, height) => {
  const u = (value, size) => Math.round((value / size) * 10000) / 10000;
  return `M ${u(x, width)} ${u(y, height)} H ${u(x + w, width)} V ${u(y + h, height)} H ${u(x, width)} Z`;
};

/** 与 drawio 的 flowchart 符号集同构的一棵小树：Card（路径 + 圆弧、带连接点）、Annotation 1（字符串属性）。 */
const card = el(
  "shape",
  { name: "Card", h: "60", w: "98", aspect: "variable", strokewidth: "inherit" },
  el(
    "connections",
    {},
    leaf("constraint", { x: "0.5", y: "0", perimeter: "0", name: "N" }),
    leaf("constraint", { x: "0.015", y: "0.98", perimeter: "0", name: "SW" }),
  ),
  el(
    "background",
    {},
    el(
      "path",
      {},
      leaf("move", { x: "19", y: "0" }),
      leaf("line", { x: "93", y: "0" }),
      leaf("arc", {
        rx: "5",
        ry: "5",
        "x-axis-rotation": "0",
        "large-arc-flag": "0",
        "sweep-flag": "1",
        x: "98",
        y: "5",
      }),
      leaf("line", { x: "0", y: "55" }),
      leaf("close"),
    ),
  ),
  el("foreground", {}, leaf("fillstroke")),
);
const annotation = el(
  "shape",
  { name: "Annotation 1", h: "98", w: "50", aspect: "variable", strokewidth: "inherit" },
  el("connections", {}),
  el(
    "background",
    {},
    el(
      "path",
      {},
      leaf("move", { x: "50", y: "0" }),
      leaf("line", { x: "0", y: "0" }),
      leaf("line", { x: "0", y: "98" }),
    ),
  ),
  el("foreground", {}, leaf("stroke")),
);

describe("stencil-pack · 档案解码", () => {
  it("listStencilSets 取出每个符号集的 base64，保持顺序，忽略其它代码", () => {
    const source = [
      "(function() {",
      "var f = Object.create(null);",
      "f['er.xml'] = 'QUJD';",
      "f['aws/compute.xml'] = 'REVG';",
      "mxStencilRegistry.loadStencil = function() {};",
      "})();",
    ].join("\n");
    expect([...listStencilSets(source)]).toEqual([
      ["er.xml", "QUJD"],
      ["aws/compute.xml", "REVG"],
    ]);
  });

  it("解码与编码互逆：名字表、属性名表、字符串值、三类差分数值都还原成原始文本", () => {
    const tree = el("shapes", { name: "mxGraph.flowchart" }, card, annotation);
    expect(strip(decodeStencilArchive(encodeArchive(tree)))).toEqual(tree);
  });

  it("坐标差分可以走回头路（负的 varint），大数用多字节 varint", () => {
    const tree = el(
      "shapes",
      { name: "mxgraph.big" },
      el(
        "shape",
        { name: "Big", w: "182.308", h: "165.205" },
        el(
          "foreground",
          {},
          el(
            "path",
            {},
            leaf("move", { x: "182.308", y: "165.205" }),
            leaf("line", { x: "0.001", y: "165.205" }),
            leaf("line", { x: "0.001", y: "0.001" }),
          ),
          leaf("stroke"),
        ),
      ),
    );
    expect(strip(decodeStencilArchive(encodeArchive(tree)))).toEqual(tree);
  });

  it("没有子节点的根节点也能原样解回来（叶子指令、没有结束指令）", () => {
    const tree = el("shapes", { name: "mxgraph.empty" });
    expect(strip(decodeStencilArchive(encodeArchive(tree)))).toEqual(tree);
  });
});

describe("stencil-pack · 几何提取", () => {
  it("每次落笔出一条记录：落笔方式、包围盒、各段；填充会让没闭合的段闭合", () => {
    const shape = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el(
        "foreground",
        {},
        polyline(
          [
            [0, 0],
            [100, 0],
            [100, 50],
          ],
          { close: false },
        ),
        leaf("fill"),
        polyline(
          [
            [10, 25],
            [90, 25],
          ],
          { close: false },
        ),
        leaf("stroke"),
      ),
    );
    expect(geometryOf(shape)).toEqual([
      {
        paint: "fill",
        box: { x: 0, y: 0, w: 100, h: 50 },
        parts: [
          {
            kind: "path",
            d: "M 0 0 L 100 0 L 100 50 Z",
            closed: true,
            box: { x: 0, y: 0, w: 100, h: 50 },
          },
        ],
      },
      {
        paint: "stroke",
        box: { x: 10, y: 25, w: 80, h: 0 },
        parts: [
          {
            kind: "path",
            d: "M 10 25 L 90 25",
            closed: false,
            box: { x: 10, y: 25, w: 80, h: 0 },
          },
        ],
      },
    ]);
  });

  it("原始图元：roundrect 保留成图元（圆角按渲染尺寸算），rect / ellipse 是闭合路径；零尺寸的忽略", () => {
    const shape = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el("background", {}, leaf("roundrect", { x: "0", y: "0", w: "100", h: "50", arcsize: "10" })),
      el(
        "foreground",
        {},
        leaf("fillstroke"),
        leaf("rect"),
        leaf("stroke"),
        el(
          "path",
          {},
          leaf("move", { x: "10", y: "10" }),
          leaf("arc", {
            rx: "5",
            ry: "5",
            "x-axis-rotation": "0",
            "large-arc-flag": "1",
            "sweep-flag": "0",
            x: "20",
            y: "10",
          }),
          leaf("close"),
        ),
        leaf("fillstroke"),
        leaf("ellipse", { x: "10", y: "10", w: "20", h: "10" }),
        leaf("fill"),
      ),
    );
    const [outer, arc, ellipse] = geometryOf(shape);
    // 圆角矩形不再在源坐标里展平：圆角半径 = 短边 × arcsize%，要在渲染时按实际尺寸算
    expect(outer).toEqual({
      paint: "both",
      box: { x: 0, y: 0, w: 100, h: 50 },
      parts: [
        {
          kind: "roundrect",
          x: 0,
          y: 0,
          w: 100,
          h: 50,
          arcsize: 10,
          closed: true,
          box: { x: 0, y: 0, w: 100, h: 50 },
        },
      ],
    });
    // 没有倾角的圆弧原样保留；sweep=0 的半圆在弦的下方（屏幕坐标），包围盒盖住它
    expect(arc).toMatchObject({ paint: "both" });
    expect(arc.parts[0].d).toBe("M 10 10 A 5 5 0 1 0 20 10 Z");
    expect(arc.box.x).toBeCloseTo(10, 9);
    expect(arc.box.y).toBeCloseTo(10, 9);
    expect(arc.box.w).toBeCloseTo(10, 9);
    expect(arc.box.h).toBeCloseTo(5, 9);
    // ellipse 是两条半圆弧
    expect(ellipse.parts[0].d).toBe(
      "M 10 15 A 10 5 0 1 1 30 15 A 10 5 0 1 1 10 15 Z",
    );
  });

  it("带倾角的圆弧展平成折线，终点用端点原值", () => {
    const shape = el(
      "shape",
      { name: "X", w: "100", h: "100" },
      el(
        "foreground",
        {},
        el(
          "path",
          {},
          leaf("move", { x: "0", y: "50" }),
          leaf("arc", {
            rx: "50",
            ry: "50",
            "x-axis-rotation": "90",
            "large-arc-flag": "0",
            "sweep-flag": "1",
            x: "100",
            y: "50",
          }),
        ),
        leaf("stroke"),
      ),
    );
    const [{ parts: [subpath], box }] = geometryOf(shape);
    expect(subpath.d).not.toContain("A ");
    expect(subpath.d.endsWith("L 100 50")).toBe(true);
    // 顺时针（sweep=1）从左端点走到右端点：经过顶点 (50, 0)，包围盒盖住整个上半圆
    const [x0, y0, x1, y1] = [box.x, box.y, box.x + box.w, box.y + box.h];
    expect([x0, y0, x1, y1].map((value) => +value.toFixed(6))).toEqual([0, 0, 100, 50]);
  });

  it("一次落笔只认它前面紧挨着的那一个几何节点（与源实现一致，更早的没被落笔就丢了）", () => {
    const shape = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el(
        "foreground",
        {},
        polyline(ring(0, 0, 40, 50)),
        polyline(ring(60, 0, 40, 50)),
        leaf("fillstroke"),
      ),
    );
    expect(geometryOf(shape)).toHaveLength(1);
    expect(geometryOf(shape)[0].parts.map((part) => part.d)).toEqual([
      "M 60 0 L 100 0 L 100 50 L 60 50 Z",
    ]);
  });

  it("close 之后不接 move 直接续画：从子路径起点另起一段，不并进已经闭合的环里", () => {
    const shape = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el(
        "foreground",
        {},
        el(
          "path",
          {},
          leaf("move", { x: "0", y: "0" }),
          leaf("line", { x: "100", y: "0" }),
          leaf("line", { x: "100", y: "50" }),
          leaf("close"),
          leaf("line", { x: "50", y: "10" }),
        ),
        leaf("stroke"),
      ),
    );
    const [{ parts }] = geometryOf(shape);
    expect(parts).toEqual([
      { kind: "path", d: "M 0 0 L 100 0 L 100 50 Z", closed: true, box: { x: 0, y: 0, w: 100, h: 50 } },
      { kind: "path", d: "M 0 0 L 50 10", closed: false, box: { x: 0, y: 0, w: 50, h: 10 } },
    ]);
  });

  it('rounded="1" 的折线：拐角画成二次曲线；路径里有别的指令就按普通路径解析', () => {
    const shape = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el(
        "foreground",
        {},
        // 开放折线：只圆拐角，两头不动
        el(
          "path",
          { rounded: "1", arcSize: "10" },
          leaf("move", { x: "0", y: "0" }),
          leaf("line", { x: "100", y: "0" }),
          leaf("line", { x: "100", y: "50" }),
        ),
        leaf("stroke"),
        // 首尾重合的折线：去掉重复的终点并闭合，起点换成最后一段中点（与源实现一致）
        polyline(ring(0, 0, 100, 50).concat([[0, 0]]), {
          close: false,
          attrs: { rounded: "1", arcSize: "10" },
        }),
        leaf("fillstroke"),
        // 带 <close> 的路径不走圆角分支
        polyline(ring(0, 0, 10, 10), { attrs: { rounded: "1", arcSize: "10" } }),
        leaf("fillstroke"),
      ),
    );
    expect(geometryOf(shape).map((item) => item.parts[0])).toEqual([
      {
        kind: "path",
        d: "M 0 0 L 90 0 Q 100 0 100 10 L 100 50",
        closed: false,
        box: { x: 0, y: 0, w: 100, h: 50 },
      },
      {
        kind: "path",
        d: "M 0 25 L 0 10 Q 0 0 10 0 L 90 0 Q 100 0 100 10 L 100 40 Q 100 50 90 50 L 10 50 Q 0 50 0 40 Z",
        closed: true,
        box: { x: 0, y: 0, w: 100, h: 50 },
      },
      {
        kind: "path",
        d: "M 0 0 L 10 0 L 10 10 L 0 10 Z",
        closed: true,
        box: { x: 0, y: 0, w: 10, h: 10 },
      },
    ]);
  });

  it('relative 属性对符号路径没有意义：照绝对坐标解析（源实现里也没有这条规则）；没以 move 开头的路径报错', () => {
    const shape = (attrs) =>
      el(
        "shape",
        { name: "X", w: "100", h: "50" },
        el("foreground", {}, polyline(ring(0, 0, 100, 50), { attrs }), leaf("fillstroke")),
      );
    expect(geometryOf(shape({ relative: "1" }))).toEqual(geometryOf(shape({})));
    const stray = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el("foreground", {}, el("path", {}, leaf("line", { x: "1", y: "1" })), leaf("stroke")),
    );
    expect(() => geometryOf(stray)).toThrow("move 开头");
  });

  it("include-shape：按子符号自己的宽高比变换后并入，画在背景 → 前景的顺序里", () => {
    const base = el(
      "shape",
      { name: "Base", w: "40", h: "40" },
      el("foreground", {}, leaf("rect", { x: "0", y: "0", w: "40", h: "40" }), leaf("fillstroke")),
    );
    const fixed = el(
      "shape",
      { name: "Fixed", w: "40", h: "40", aspect: "fixed" },
      el("foreground", {}, leaf("rect", { x: "0", y: "0", w: "40", h: "40" }), leaf("fillstroke")),
    );
    const combo = el(
      "shape",
      { name: "Combo", w: "100", h: "60" },
      el(
        "foreground",
        {},
        leaf("include-shape", { name: "Base", x: "10", y: "10", w: "40", h: "20" }),
        leaf("include-shape", { name: "Fixed", x: "60", y: "10", w: "40", h: "20" }),
      ),
    );
    const registry = new Map([
      ["Base", base],
      ["Fixed", fixed],
    ]);
    expect(geometryOf(combo, {}, { registry }).map((item) => item.parts[0].d)).toEqual([
      // 可拉伸的子符号铺满给定的框
      "M 10 10 H 50 V 30 H 10 Z",
      // 等比的子符号按较小的缩放放进框里并居中：40×40 缩成 20×20，横向居中偏 10
      "M 70 10 H 90 V 30 H 70 Z",
    ]);
    // 引用找不到的符号、循环引用都报错（不能悄悄少画一块）
    expect(() => geometryOf(combo, {}, { registry: new Map() })).toThrow(
      '引用了找不到的子符号「Base」',
    );
    const self = el(
      "shape",
      { name: "Self", w: "40", h: "40" },
      el("foreground", {}, leaf("include-shape", { name: "Self", x: "0", y: "0", w: "20", h: "20" })),
    );
    expect(() => geometryOf(self, {}, { registry: new Map([["Self", self]]) })).toThrow("循环引用");
  });
});

describe("stencil-pack · 转成符号包", () => {
  const convert = (...shapes) =>
    convertStencilSet(el("shapes", { name: "mxgraph.x" }, ...shapes), { id: "er", name: "er.xml" });

  it("路径换成单位框坐标；格式版本是 2；来源带许可；轮廓声明 nonzero 填充规则", () => {
    const { pack, skipped } = convert(card, annotation);
    expect(skipped).toEqual([]);
    expect(pack.schema).toBe(PACK_SCHEMA);
    expect(PACK_SCHEMA).toBe(2);
    expect(pack.source).toEqual({ id: "er", name: "er.xml", ...LICENSE_NOTE });
    const [cardStencil, annotationStencil] = pack.stencils;
    // Card：圆弧的两个半径分别除以宽、高，标志原样保留
    expect(cardStencil).toMatchObject({
      id: "er_card",
      name: "Card",
      width: 98,
      height: 60,
      aspect: "variable",
      filled: true,
      fill: "nonzero",
      details: "",
    });
    expect(cardStencil.outline).toBe(
      "M 0.1939 0 L 0.949 0 A 0.051 0.0833 0 0 1 1 0.0833 L 0 0.9167 Z",
    );
    // Annotation 1 只描边、路径没有闭合：不填充
    expect(annotationStencil).toMatchObject({
      id: "er_annotation_1",
      outline: "M 1 0 L 0 0 L 0 1",
      details: "",
      filled: false,
    });
  });

  it("同一次落笔里的多个闭合环都进轮廓，环绕方向原样保留（nonzero 下反向的环就是孔）", () => {
    const shape = el(
      "shape",
      { name: "Rings", w: "100", h: "100" },
      el(
        "foreground",
        {},
        // 外环顺时针、内环逆时针：中间是一个孔
        el(
          "path",
          {},
          leaf("move", { x: "0", y: "0" }),
          leaf("line", { x: "100", y: "0" }),
          leaf("line", { x: "100", y: "100" }),
          leaf("line", { x: "0", y: "100" }),
          leaf("close"),
          leaf("move", { x: "25", y: "25" }),
          leaf("line", { x: "25", y: "75" }),
          leaf("line", { x: "75", y: "75" }),
          leaf("line", { x: "75", y: "25" }),
          leaf("close"),
        ),
        leaf("fillstroke"),
      ),
    );
    expect(convert(shape).pack.stencils[0]).toMatchObject({
      outline:
        "M 0 0 L 1 0 L 1 1 L 0 1 Z M 0.25 0.25 L 0.25 0.75 L 0.75 0.75 L 0.75 0.25 Z",
      details: "",
      filled: true,
    });
  });

  it("另一次落笔的填充部件：和轮廓不相交的并入轮廓（整体一个填充色），嵌在轮廓里的留在细节线", () => {
    const shape = el(
      "shape",
      { name: "Parts", w: "100", h: "100" },
      el("background", {}, polyline(ring(0, 0, 60, 100)), leaf("fill")),
      el(
        "foreground",
        {},
        polyline(ring(70, 0, 30, 100)),
        leaf("fillstroke"),
        polyline(ring(10, 10, 40, 80)),
        leaf("fillstroke"),
      ),
    );
    expect(convert(shape).pack.stencils[0]).toMatchObject({
      outline: `${ringPath(0, 0, 60, 100, 100, 100)} ${ringPath(70, 0, 30, 100, 100, 100)}`,
      details: ringPath(10, 10, 40, 80, 100, 100),
      filled: true,
    });
  });

  it("细节线按段保留：开放的段不闭合、各段自己从 M 开始，重复描一遍轮廓的段丢掉", () => {
    const shape = el(
      "shape",
      { name: "Twice", w: "100", h: "50" },
      el("background", {}, leaf("rect", { x: "0", y: "0", w: "100", h: "50" })),
      el(
        "foreground",
        {},
        leaf("fill"),
        leaf("rect", { x: "0", y: "0", w: "100", h: "50" }),
        leaf("stroke"),
        polyline(
          [
            [10, 10],
            [90, 10],
          ],
          { close: false },
        ),
        leaf("stroke"),
        polyline(
          [
            [10, 40],
            [90, 40],
          ],
          { close: false },
        ),
        leaf("stroke"),
      ),
    );
    expect(convert(shape).pack.stencils[0]).toMatchObject({
      outline: "M 0 0 H 1 V 1 H 0 Z",
      details: "M 0.1 0.2 L 0.9 0.2 M 0.1 0.8 L 0.9 0.8",
      filled: true,
    });
  });

  it("只描边的符号：主落笔的全部段进轮廓、不填充；别的落笔留在细节线", () => {
    const shape = el(
      "shape",
      { name: "Lines", w: "100", h: "50" },
      el(
        "foreground",
        {},
        el(
          "path",
          {},
          leaf("move", { x: "0", y: "0" }),
          leaf("line", { x: "100", y: "0" }),
          leaf("move", { x: "0", y: "50" }),
          leaf("line", { x: "100", y: "50" }),
        ),
        leaf("stroke"),
        polyline(
          [
            [0, 25],
            [100, 25],
          ],
          { close: false },
        ),
        leaf("stroke"),
      ),
    );
    expect(convert(shape).pack.stencils[0]).toMatchObject({
      outline: "M 0 0 L 1 0 M 0 1 L 1 1",
      details: "M 0 0.5 L 1 0.5",
      filled: false,
    });
  });

  it("圆角矩形写成 R 图元（框换成单位框、arcsize 不动）；缺 arcsize 或写 0 按 15%", () => {
    const shape = el(
      "shape",
      { name: "Rounded", w: "100", h: "50" },
      el("background", {}, leaf("roundrect", { x: "0", y: "0", w: "100", h: "50", arcsize: "10" })),
      el(
        "foreground",
        {},
        leaf("fillstroke"),
        leaf("roundrect", { x: "10", y: "10", w: "80", h: "30", arcsize: "0" }),
        leaf("stroke"),
      ),
    );
    const defaults = (arcsize) =>
      convert(
        el(
          "shape",
          { name: "R", w: "40", h: "40" },
          el("background", {}, leaf("roundrect", { x: "0", y: "0", w: "40", h: "40", arcsize })),
          el("foreground", {}, leaf("fillstroke")),
        ),
      ).pack.stencils[0].outline;
    expect(convert(shape).pack.stencils[0]).toMatchObject({
      outline: "R 0 0 1 1 10",
      details: "R 0.1 0.2 0.8 0.6 15",
      filled: true,
    });
    expect(defaults(undefined)).toBe("R 0 0 1 1 15");
    expect(defaults("0")).toBe("R 0 0 1 1 15");
  });

  it("等比的符号记下 fixed；源里写别的（比如 1）按可拉伸算", () => {
    const stencil = (aspect) =>
      el("shape", { name: "S", w: "40", h: "40", aspect }, el("foreground", {}, leaf("rect", { x: "0", y: "0", w: "40", h: "40" }), leaf("fillstroke")));
    expect(convert(stencil("fixed"), stencil("1")).pack.stencils.map((item) => item.aspect)).toEqual([
      "fixed",
      "variable",
    ]);
  });

  it("撞名、纯数字开头的名字都有稳定的标识", () => {
    const shape = (name) =>
      el("shape", { name, w: "40", h: "40" }, el("foreground", {}, leaf("ellipse", { x: "0", y: "0", w: "40", h: "40" }), leaf("fillstroke")));
    expect(
      convert(shape("Data Base"), shape("data base"), shape("42"), shape("")).pack.stencils.map((item) => item.id),
    ).toEqual(["er_data_base", "er_data_base_2", "er_42", "er"]);
  });

  it("转不了的符号进 skipped：尺寸不是正数、没有可画的几何", () => {
    const { pack, skipped } = convert(
      el("shape", { name: "Flat", w: "0", h: "40" }, el("foreground", {}, leaf("stroke"))),
      el("shape", { name: "Odd", w: "wide", h: "40" }, el("foreground", {}, leaf("stroke"))),
      el("shape", { name: "Icon", w: "40", h: "40" }, el("foreground", {}, leaf("image", { src: "x.png", x: "0", y: "0", w: "40", h: "40" }))),
      el("shape", { name: "Empty", w: "40", h: "40" }, el("foreground", {}, leaf("rect"), leaf("stroke"))),
    );
    expect(pack.stencils).toEqual([]);
    expect(skipped).toEqual([
      { name: "Flat", reason: "默认尺寸不是正数" },
      { name: "Odd", reason: "默认尺寸不是正数" },
      { name: "Icon", reason: "没有可画的几何（只有文字或图片）" },
      { name: "Empty", reason: "没有可画的几何（只有文字或图片）" },
    ]);
  });

  it("缺 w / h 的符号按 100×100 算（与源实现一致），照常转换", () => {
    const process = el(
      "shape",
      { name: "Process", aspect: "variable", strokewidth: "inherit" },
      el(
        "connections",
        {},
        leaf("constraint", { x: "0.5", y: "0", perimeter: "0", name: "N" }),
        leaf("constraint", { x: "1", y: "0.5", perimeter: "0", name: "E" }),
      ),
      el("background", {}, leaf("roundrect", { x: "0", y: "0", w: "100", h: "100", arcsize: "6" })),
      el("foreground", {}, leaf("fillstroke")),
    );
    const { pack, skipped } = convert(process);
    expect(skipped).toEqual([]);
    expect(pack.stencils[0]).toMatchObject({
      id: "er_process",
      width: 100,
      height: 100,
      outline: "R 0 0 1 1 6",
      connections: [
        { x: 0.5, y: 0, perimeter: false, name: "N" },
        { x: 1, y: 0.5, perimeter: false, name: "E" },
      ],
    });
  });

  it("include-shape 引入同文件里的子符号：几何变换后并入；找不到引用或循环引用的符号进 skipped", () => {
    const base = el(
      "shape",
      { name: "Base", w: "40", h: "40" },
      el("foreground", {}, leaf("rect", { x: "0", y: "0", w: "40", h: "40" }), leaf("fillstroke")),
    );
    const combo = el(
      "shape",
      { name: "Combo", w: "100", h: "60" },
      el("background", {}, polyline(ring(0, 0, 100, 60))),
      el("foreground", {}, leaf("fillstroke"), leaf("include-shape", { name: "Base", x: "110", y: "10", w: "40", h: "20" })),
    );
    const ghost = el(
      "shape",
      { name: "Ghost", w: "40", h: "40" },
      el("foreground", {}, leaf("include-shape", { name: "Nope", x: "0", y: "0", w: "40", h: "40" })),
    );
    const { pack, skipped } = convert(base, combo, ghost);
    expect(skipped).toEqual([{ name: "Ghost", reason: '引用了找不到的子符号「Nope」' }]);
    expect(pack.stencils.map((item) => item.id)).toEqual(["er_base", "er_combo"]);
    // Base 落在 Combo 自己的框外面：和主环不相交，并入轮廓
    expect(pack.stencils[1].outline).toBe(
      `${ringPath(0, 0, 100, 60, 100, 60)} ${rectPath(110, 10, 40, 20, 100, 60)}`,
    );
  });

  it("connections 转成单位框连接点：比例坐标、周界投影标记、名称；绝对偏移只在非零时带上", () => {
    const shape = el(
      "shape",
      { name: "C", w: "200", h: "100" },
      el(
        "connections",
        {},
        leaf("constraint", { x: "0.5", y: "0", perimeter: "0", name: "N" }),
        leaf("constraint", { x: "1", y: "0.5", perimeter: "1", name: "E", dx: "-10", dy: "0" }),
        leaf("constraint", { x: "-0.25", y: "1.5", perimeter: "0" }),
      ),
      el("foreground", {}, leaf("ellipse", { x: "0", y: "0", w: "200", h: "100" }), leaf("fillstroke")),
    );
    const { pack } = convert(shape, el("shape", { name: "Bare", w: "10", h: "10" },
      el("foreground", {}, leaf("rect", { x: "0", y: "0", w: "10", h: "10" }), leaf("fillstroke"))));
    expect(pack.stencils[0].connections).toEqual([
      { x: 0.5, y: 0, perimeter: false, name: "N" },
      // x、y 是相对符号框的比例坐标，本来就不随宽高缩放；越界的值原样保留
      { x: 1, y: 0.5, perimeter: true, name: "E", dx: -10 },
      { x: -0.25, y: 1.5, perimeter: false, name: "" },
    ]);
    expect(pack.stencils[1].connections).toEqual([]);
  });
});

describe("stencil-pack · 单位框换算与输出", () => {
  it("toUnit：x 除以宽、y 除以高；圆弧的半径分别缩放、标志不动；R 的框缩放、arcsize 不动", () => {
    expect(toUnit("M 50 20 H 100 V 60", 100, 60)).toBe("M 0.5 0.3333 H 1 V 1");
    expect(toUnit("M 0 30 A 50 30 0 1 1 100 30", 100, 60)).toBe("M 0 0.5 A 0.5 0.5 0 1 1 1 0.5");
    expect(toUnit("Q 10 20 30 40", 100, 50)).toBe("Q 0.1 0.4 0.3 0.8");
    expect(toUnit("R 10 20 80 30 12.5", 100, 50)).toBe("R 0.1 0.4 0.8 0.6 12.5");
  });

  it("toUnit：不认识的片段、缺参数都报错", () => {
    expect(() => toUnit("X 1 2", 10, 10)).toThrow("无法识别");
    expect(() => toUnit("L 1", 10, 10)).toThrow("缺参数");
    expect(() => toUnit("R 0 0 1", 10, 10)).toThrow("缺参数");
  });

  it("slugify 折成小写下划线标识", () => {
    expect(slugify("ER / Entities")).toBe("er_entities");
    expect(slugify("Café")).toBe("cafe");
    expect(slugify("___")).toBe("item");
  });

  it("serializePack 每个符号占一行，能原样解析回来", () => {
    const { pack } = convertStencilSet(el("shapes", {}, card), { id: "er", name: "er.xml" });
    const text = serializePack(pack);
    expect(text.split("\n").filter((line) => line.startsWith("    {"))).toHaveLength(1);
    expect(JSON.parse(text)).toEqual(pack);
    expect(text.endsWith("}\n")).toBe(true);
  });
});

describe("convert-drawio-stencils · 命令行", () => {
  it("parseArgs 支持 --k v 与 --k=v 两种写法，没有值的开关记为空串", () => {
    expect(parseArgs(["--input", "/tmp/stencils.min.js", "--out=packs", "--only", "er,flowchart", "--verbose"])).toEqual({
      input: "/tmp/stencils.min.js",
      out: "packs",
      only: "er,flowchart",
      verbose: "",
    });
  });
});
