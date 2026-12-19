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

/** 与 drawio 的 flowchart 符号集同构的一棵小树：Card（路径 + 圆弧）、Annotation 1（字符串属性）。 */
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
  it("路径按落笔指令切成子路径；填充会让子路径闭合", () => {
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
        ),
        leaf("fill"),
        el("path", {}, leaf("move", { x: "10", y: "25" }), leaf("line", { x: "90", y: "25" })),
        leaf("stroke"),
      ),
    );
    expect(geometryOf(shape)).toEqual([
      {
        d: "M 0 0 L 100 0 L 100 50 Z",
        closed: true,
        paint: "fill",
        box: { x: 0, y: 0, w: 100, h: 50 },
      },
      {
        d: "M 10 25 L 90 25",
        closed: false,
        paint: "stroke",
        box: { x: 10, y: 25, w: 80, h: 0 },
      },
    ]);
  });

  it("原始图元：rect / roundrect / ellipse 各成一条闭合子路径；零尺寸的忽略", () => {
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
      ),
    );
    const [outer, arc] = geometryOf(shape);
    // 圆角半径 = 10%：横向 10、纵向 5，所以是椭圆角
    expect(outer.d).toBe(
      "M 10 0 H 90 C 95.523 0 100 2.239 100 5 V 45 C 100 47.761 95.523 50 90 50 H 10 C 4.477 50 0 47.761 0 45 V 5 C 0 2.239 4.477 0 10 0 Z",
    );
    expect(outer).toMatchObject({ closed: true, paint: "both", box: { x: 0, y: 0, w: 100, h: 50 } });
    // 没有倾角的圆弧原样保留；sweep=0 的半圆在弦的下方（屏幕坐标），包围盒盖住它
    expect(arc.d).toBe("M 10 10 A 5 5 0 1 0 20 10 Z");
    expect(arc.box.x).toBeCloseTo(10, 9);
    expect(arc.box.y).toBeCloseTo(10, 9);
    expect(arc.box.w).toBeCloseTo(10, 9);
    expect(arc.box.h).toBeCloseTo(5, 9);
    expect(arc.paint).toBe("both");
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
    const [subpath] = geometryOf(shape);
    expect(subpath.d).not.toContain("A ");
    expect(subpath.d.endsWith("L 100 50")).toBe(true);
    // 顺时针（sweep=1）从左端点走到右端点：经过顶点 (50, 0)，包围盒盖住整个上半圆
    const [x0, y0, x1, y1] = [
      subpath.box.x,
      subpath.box.y,
      subpath.box.x + subpath.box.w,
      subpath.box.y + subpath.box.h,
    ];
    expect([x0, y0, x1, y1].map((value) => +value.toFixed(6))).toEqual([0, 0, 100, 50]);
  });

  it("不支持的写法给出原因：相对坐标路径、没以 move 开头的路径", () => {
    const relative = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el("foreground", {}, el("path", { relative: "1" }, leaf("move", { x: "0", y: "0" })), leaf("stroke")),
    );
    expect(() => geometryOf(relative)).toThrow("相对坐标");
    const stray = el(
      "shape",
      { name: "X", w: "100", h: "50" },
      el("foreground", {}, el("path", {}, leaf("line", { x: "1", y: "1" })), leaf("stroke")),
    );
    expect(() => geometryOf(stray)).toThrow("move 开头");
  });
});

describe("stencil-pack · 转成符号包", () => {
  const convert = (...shapes) => convertStencilSet(el("shapes", { name: "mxgraph.x" }, ...shapes), { id: "er", name: "er.xml" });

  it("路径换成单位框坐标；轮廓取包围盒最大的闭合子路径，其余进细节线", () => {
    const { pack, skipped } = convert(card, annotation);
    expect(skipped).toEqual([]);
    expect(pack.schema).toBe(PACK_SCHEMA);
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

  it("转不了的符号进 skipped：尺寸为 0、没有可画的几何", () => {
    const { pack, skipped } = convert(
      el("shape", { name: "Flat", w: "0", h: "40" }, el("foreground", {}, leaf("stroke"))),
      el("shape", { name: "Icon", w: "40", h: "40" }, el("foreground", {}, leaf("image", { src: "x.png", x: "0", y: "0", w: "40", h: "40" }))),
      el("shape", { name: "Empty", w: "40", h: "40" }, el("foreground", {}, leaf("rect"), leaf("stroke"))),
    );
    expect(pack.stencils).toEqual([]);
    expect(skipped).toEqual([
      { name: "Flat", reason: "尺寸为 0 或缺失" },
      { name: "Icon", reason: "没有可画的几何（只有文字或图片）" },
      { name: "Empty", reason: "没有可画的几何（只有文字或图片）" },
    ]);
  });

  it("细节线里原样重复一遍轮廓的子路径被丢掉（先填充、再单独描边的写法）", () => {
    const { pack } = convert(
      el(
        "shape",
        { name: "Twice", w: "40", h: "40" },
        el("background", {}, leaf("rect", { x: "0", y: "0", w: "40", h: "40" })),
        el("foreground", {}, leaf("fill"), leaf("rect", { x: "0", y: "0", w: "40", h: "40" }), leaf("stroke")),
      ),
    );
    expect(pack.stencils[0]).toMatchObject({ details: "", filled: true });
  });
});

describe("stencil-pack · 单位框换算与输出", () => {
  it("toUnit：x 除以宽、y 除以高；圆弧的半径分别缩放、标志不动", () => {
    expect(toUnit("M 50 20 H 100 V 60", 100, 60)).toBe("M 0.5 0.3333 H 1 V 1");
    expect(toUnit("M 0 30 A 50 30 0 1 1 100 30", 100, 60)).toBe("M 0 0.5 A 0.5 0.5 0 1 1 1 0.5");
    expect(toUnit("Q 10 20 30 40", 100, 50)).toBe("Q 0.1 0.4 0.3 0.8");
  });

  it("toUnit：不认识的片段、缺参数都报错", () => {
    expect(() => toUnit("X 1 2", 10, 10)).toThrow("无法识别");
    expect(() => toUnit("L 1", 10, 10)).toThrow("缺参数");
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
