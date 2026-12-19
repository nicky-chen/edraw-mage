// drawio 内置符号库的解码与转换（纯逻辑、零依赖；命令行入口在 ../convert-drawio-stencils.mjs）。
//
// 输入是 drawio 发布包里的 `js/stencils.min.js`：一个自解压档案，每行形如
//   f['er.xml'] = '<base64>';
// base64 解开是「原始 deflate 压缩的二进制 XML 树」——drawio 构建时由它的 Xml2Js 工具生成，不是明文 XML。
// `decodeStencilArchive` 的解码步骤移植自该文件尾部的 `decode()`（drawio，Apache-2.0）。
//
// 转换只取几何：轮廓、细节线、默认尺寸、是否等比、连接点。文字、图片、颜色一概不取——配色由本产品的主题决定。
// 产物是本产品自己的符号包格式（见 `convertStencilSet`）：路径一律写在 0..1 的「单位框」里，渲染时再按宽高缩放。
//
// 形状元素的求值规则对照 mxStencil.js（同一个发布包）：
// - 一个符号按「背景 → 前景」的顺序画，只有这两个容器的直接子节点参与；`<path>` / `<rect>` /
//   `<roundrect>` / `<ellipse>` / `<include-shape>` 先占住画布，紧跟着的 `fill` / `stroke` / `fillstroke` 才落笔，
//   再往前的几何没等到落笔就被顶掉（不画）。一次落笔画出来的全部段在源实现里是同一个 SVG 路径（nonzero 填充）。
// - `<roundrect>` 的圆角是单值：半径 = 短边 × arcsize%，在落笔时按缩放后的宽高算——所以包里保留成图元，
//   等渲染时再算（`R` 命令），宽高分别缩放后圆角还是圆的。
// - `<connections>` 里的 `<constraint>` 是相对符号框的比例坐标；`perimeter="1"` 表示投影到周界。
// - `w` / `h` 缺省是 100；`relative` 属性对符号路径没有意义（源实现里没有这条规则，照绝对坐标解析）。
import { inflateRawSync } from "node:zlib";

/** 符号包格式版本：改结构就升版，引擎侧（`engine/stencil.rs`）按它校验。 */
export const PACK_SCHEMA = 2;

/**
 * 轮廓的填充规则。轮廓可以由多个环组成（同一次落笔里的多个 `move…close`）：环绕方向原样保留，
 * nonzero 下与外环反向的嵌套环就是孔。
 */
export const FILL_RULE = "nonzero";

/** 转换结果的许可说明：drawio 符号库是 Apache-2.0，另有一条不得用于 Atlassian 生态的限制。 */
export const LICENSE_NOTE = {
  license: "Apache-2.0",
  notice:
    "Converted from drawio stencil libraries (https://github.com/jgraph/drawio, Apache-2.0). " +
    "The stencil libraries and derivatives may not be used as software assets in, or distributed " +
    "for use with, Atlassian products or Atlassian marketplace / plugin ecosystem products.",
};

/** 源实现的圆角矩形没写 arcsize（或写 0）时的默认值：圆角半径占短边的百分比。 */
const DEFAULT_ROUND_RECT_PERCENT = 15;

/** 源实现的符号没写 w / h（或写了空串）时的默认尺寸。 */
const DEFAULT_SIZE = 100;

/** 画图类节点：它们的坐标属性在档案里按 x / y 两路做差分编码。 */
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

/** 落笔指令里带填充的 / 带描边的（`fillstrokecolor` 是个别符号里的笔误，按填充加描边处理）。 */
const PAINT_FILL = new Set(["fill", "fillstroke", "fillstrokecolor"]);
const PAINT_STROKE = new Set(["stroke", "fillstroke", "fillstrokecolor"]);

/** 从档案脚本里取出全部符号集：`f['名字'] = '<base64>'` → Map（保持文件里的顺序）。 */
export function listStencilSets(source) {
  const sets = new Map();
  for (const match of source.matchAll(/^f\['([^']*)'\] = '([A-Za-z0-9+/=]+)';?\s*$/gm)) {
    sets.set(match[1], match[2]);
  }
  return sets;
}

/**
 * 解开一个符号集：base64 → 原始 deflate → 五段数据流（指令、x 差分、y 差分、其它数值差分、字符串表）→ 元素树。
 * 返回根节点 `<shapes>`：`{ name, attrs, children }`，属性值一律是字符串（和 XML 里一样）。
 *
 * 数值的编码：指令流里每个属性带一位类型——0 表示值取自字符串表；1 表示数值，按 zigzag varint 存在差分流里，
 * 单位是千分之一。画图节点的 x / y 属性按「同一个 shape 内、跨节点连续累加」解码，其余数值属性按
 * 「节点名 + 属性名」各自累加，每进入一个新的 `<shape>` 清零。
 */
export function decodeStencilArchive(base64) {
  const data = inflateRawSync(Buffer.from(base64, "base64"));
  const sections = [];
  let offset = 20;
  for (let index = 0; index < 5; index++) {
    const length = data.readUInt32BE(index * 4);
    sections.push(data.subarray(offset, offset + length));
    offset += length;
  }
  const [ops] = sections;
  const strings = new TextDecoder().decode(sections[4]).split("\0");

  /** 从第 `stream` 路差分流（1..3）里读下一个 zigzag varint，还原成整数。 */
  const position = [0, 0, 0, 0];
  const read = (stream) => {
    const bytes = sections[stream];
    let value = 0;
    let multiplier = 1;
    let byte;
    do {
      byte = bytes[position[stream]++];
      value += (byte & 127) * multiplier;
      multiplier *= 128;
    } while (byte & 128);
    return value % 2 === 1 ? -(value + 1) / 2 : value / 2;
  };
  /** 千分之整数 → 与源文件完全一致的数字文本。 */
  const format = (thousandths) => String(thousandths / 1000);

  const root = { name: null, attrs: {}, children: [], parent: null };
  const names = [];
  const attrNames = [];
  let stringIndex = 0;
  let parent = root;
  let x = 0;
  let y = 0;
  let running = new Map();

  let cursor = 0;
  while (cursor < ops.length) {
    const op = ops[cursor++];
    if (op === 255) {
      // 结束标签：回到父节点。之后新建的节点接在刚结束的节点后面，也就是父节点的末尾。
      parent = parent.parent;
      continue;
    }
    if (op >> 1 === names.length) names.push(strings[stringIndex++]);
    const name = names[op >> 1];
    const node = { name, attrs: {}, children: [], parent };
    // 新节点总是接在父节点最后：上一个同级节点要么是叶子、要么刚刚结束，都已经是最后一个孩子
    parent.children.push(node);
    if (name === "shape") {
      x = 0;
      y = 0;
      running = new Map();
    }
    const count = ops[cursor++];
    const draws = DRAW_NODES.has(name);
    for (let index = 0; index < count; index++) {
      const id = ops[cursor++];
      if (id === attrNames.length) attrNames.push(strings[stringIndex++]);
      const attr = attrNames[id];
      if (ops[cursor++] === 0) {
        node.attrs[attr] = strings[stringIndex++];
      } else if (draws && X_ATTRS.has(attr)) {
        x += read(1);
        node.attrs[attr] = format(x);
      } else if (draws && Y_ATTRS.has(attr)) {
        y += read(2);
        node.attrs[attr] = format(y);
      } else {
        const key = `${name} ${attr}`;
        const next = (running.get(key) ?? 0) + read(3);
        running.set(key, next);
        node.attrs[attr] = format(next);
      }
    }
    // 指令的最低位是「是不是叶子」：叶子留在本层等下一个同级节点；不是叶子就往下走一层
    if ((op & 1) === 0) parent = node;
  }
  return root.children[0] ?? null;
}

/**
 * 把一个符号集（`<shapes>` 树）转成符号包。
 *
 * ```json
 * {
 *   "schema": 2, "generator": "…", "source": { "id", "name", "license", "notice" },
 *   "stencils": [{
 *     "id", "name", "width", "height", "aspect",
 *     "outline", "details", "filled", "fill": "nonzero",
 *     "connections": [{ "x", "y", "perimeter", "name", "dx"?, "dy"? }]
 *   }]
 * }
 * ```
 *
 * - 路径写在单位框里：坐标都落在以默认宽高为单位的 0..1 附近（可以越界）；渲染时 x 乘宽、y 乘高。
 *   圆弧只保留 x 轴倾角为 0 的（宽高分别缩放半径不会歪）；带倾角的圆弧（很少）直接展平成折线。
 *   圆角矩形写成 `R x y w h arcsize`：框是单位框坐标，arcsize 是圆角半径占短边的百分比，渲染时按实际尺寸算圆角。
 * - `aspect` 为 `fixed` 的符号（源里写 `aspect="fixed"`）等比缩放后居中，其余随宽高拉伸。
 * - 轮廓是「主落笔」的全部段：带填充的落笔里最大的闭合环所在的那一次（都不带填充就是纯线条符号）；
 *   同一次落笔里不相干的、与轮廓不相交的其它填充落笔也并入——整体一个填充色。环绕方向原样保留，
 *   填充规则是 nonzero（`fill`）。其余段都是细节线（只描边、按段保留、开放的不闭合），
 *   与轮廓里某一段完全相同的描边副本不重复进细节线。
 * - `connections` 是符号声明的连接点（单位框比例坐标 + 周界投影标记 + 名称）；`dx` / `dy` 是绝对偏移
 *   （默认尺寸下的单位，不随元素大小缩放），为 0 时不写。
 *
 * 返回 `{ pack, skipped }`：`skipped` 列出转不了的符号与原因（默认尺寸不是正数、没有可画的几何、用了不支持的写法）。
 */
export function convertStencilSet(shapes, { id, name }) {
  const registry = registryOf(shapes?.children);
  const used = new Set();
  const stencils = [];
  const skipped = [];
  for (const shape of shapes?.children ?? []) {
    if (shape.name !== "shape") continue;
    const label = shape.attrs.name ?? "";
    const { width, height, aspect } = sizeOf(shape);
    if (!(width > 0) || !(height > 0)) {
      skipped.push({ name: label, reason: "默认尺寸不是正数" });
      continue;
    }
    let painted;
    try {
      painted = geometryOf(shape, {}, { registry });
    } catch (error) {
      skipped.push({ name: label, reason: error.message });
      continue;
    }
    const outline = pickOutline(painted);
    if (!outline) {
      skipped.push({ name: label, reason: "没有可画的几何（只有文字或图片）" });
      continue;
    }
    const key = (part) => partToUnit(part, width, height);
    const drawn = new Set(outline.flatMap((item) => item.parts).map(key));
    stencils.push({
      id: uniqueId(used, slugify(`${id}_${label}`)),
      name: label,
      width,
      height,
      aspect,
      outline: outline
        .flatMap((item) => item.parts.map(key))
        .join(" "),
      details: painted
        .filter((item) => !outline.includes(item))
        .flatMap((item) => item.parts)
        .filter((part) => !drawn.has(key(part)))
        .map(key)
        .join(" "),
      filled: outline.some((item) => item.paint !== "stroke"),
      fill: FILL_RULE,
      connections: connectionsOf(shape),
    });
  }
  return {
    pack: {
      schema: PACK_SCHEMA,
      generator: "edraw-mage convert-drawio-stencils",
      source: { id, name, ...LICENSE_NOTE },
      stencils,
    },
    skipped,
  };
}

/** 把符号包写成稳定的 JSON：每个符号占一行，便于阅读与 diff。 */
export function serializePack(pack) {
  const last = pack.stencils.length - 1;
  return [
    "{",
    `  "schema": ${pack.schema},`,
    `  "generator": ${JSON.stringify(pack.generator)},`,
    `  "source": ${JSON.stringify(pack.source, null, 2).replaceAll("\n", "\n  ")},`,
    '  "stencils": [',
    ...pack.stencils.map(
      (stencil, index) => `    ${JSON.stringify(stencil)}${index === last ? "" : ","}`,
    ),
    "  ]",
    "}",
    "",
  ].join("\n");
}

/** 文本 → 标识：小写，非字母数字一律折成下划线；空的结果回退为 `item`。 */
export function slugify(text) {
  const slug = String(text)
    .normalize("NFKD")
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();
  return slug || "item";
}

/** 标识以数字开头时加前缀；撞名时依次加 `_2`、`_3`… */
function uniqueId(used, base) {
  const root = /^[a-z]/.test(base) ? base : `s_${base}`;
  let id = root;
  for (let n = 2; used.has(id); n++) id = `${root}_${n}`;
  used.add(id);
  return id;
}

/** 符号的默认尺寸与等比规则：`w` / `h` 没写或是空串按 100 算（与源实现一致），其余原样取数。 */
function sizeOf(shape) {
  const dimension = (text) => Number(text === undefined || text === "" ? DEFAULT_SIZE : text);
  return {
    width: dimension(shape.attrs.w),
    height: dimension(shape.attrs.h),
    aspect: shape.attrs.aspect === "fixed" ? "fixed" : "variable",
  };
}

/** `<connections>` 里的连接点 → 单位框连接点（比例坐标原样保留、保留 4 位小数）。 */
function connectionsOf(shape) {
  const ports = [];
  for (const node of firstDescendant(shape, "connections")?.children ?? []) {
    if (node.name !== "constraint") continue;
    const x = Number(node.attrs.x ?? 0);
    const y = Number(node.attrs.y ?? 0);
    // 坐标不是数字的连接点没法用（源实现里也是个坏点）
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    const port = {
      x: unit(x, 1),
      y: unit(y, 1),
      perimeter: node.attrs.perimeter === "1",
      name: node.attrs.name ?? "",
    };
    for (const axis of ["dx", "dy"]) {
      const offset = Number(node.attrs[axis]);
      if (Number.isFinite(offset) && offset !== 0) port[axis] = offset;
    }
    ports.push(port);
  }
  return ports;
}

/**
 * 把一个 `<shape>` 走一遍，返回落笔画出来的记录（源坐标，按落笔的先后）：
 * `[{ paint, box, parts }]`——`paint` 是 `fill` / `stroke` / `both`，`box` 是这次落笔的包围盒 `{ x, y, w, h }`，
 * `parts` 是画出来的各段：
 *   - `{ kind: "path", d, closed, box }`：一段路径（`closed` 为 true 时 `d` 以 `Z` 结尾）；
 *   - `{ kind: "roundrect", x, y, w, h, arcsize, closed: true, box }`：圆角矩形图元，圆角留给渲染时算。
 *
 * `transform` 是把符号自己的坐标系放进上一级坐标系的仿射（`include-shape` 用）：`(x, y) → (x0 + x·sx, y0 + y·sy)`。
 * `context.registry` 是可以被 `include-shape` 引用的符号（按 `name`），默认取同一个 `<shapes>` 下的兄弟节点。
 */
export function geometryOf(shape, transform = {}, context = {}) {
  const ctx = {
    registry: context.registry ?? registryOf(shape.parent?.children),
    stack: context.stack ?? new Set(),
  };
  return drawShape(shape, { x0: 0, y0: 0, sx: 1, sy: 1, ...transform }, ctx).painted;
}

/** 同一个符号集里的符号按名字索引（源实现是全局注册表，这里只认同一个 `<shapes>` 下的）；重名时后者覆盖前者。 */
function registryOf(shapes) {
  return new Map(
    (shapes ?? []).filter((node) => node.name === "shape").map((node) => [node.attrs.name, node]),
  );
}

/** 先序找第一个叫 `name` 的后代节点（与源实现的 getElementsByTagName(...)[0] 一致）。 */
function firstDescendant(node, name) {
  for (const child of node?.children ?? []) {
    if (child.name === name) return child;
    const found = firstDescendant(child, name);
    if (found) return found;
  }
  return null;
}

/**
 * 画一个符号：先画背景、再画前景，各自只走直接子节点（与源实现的 drawShape / drawChildren 一致）。
 * 几何节点先占住画布（顶掉上一次没等到落笔的几何），遇到落笔指令才画出来；最后没落笔的几何不画。
 */
function drawShape(shape, transform, ctx) {
  const state = { pending: null, touched: false, painted: [] };
  for (const container of [firstDescendant(shape, "background"), firstDescendant(shape, "foreground")]) {
    for (const node of container?.children ?? []) {
      switch (node.name) {
        case "path":
          state.pending = transformParts(tracePath(node), transform);
          state.touched = true;
          break;
        case "rect":
        case "ellipse":
        case "roundrect":
          state.pending = transformParts([primitive(node)], transform);
          state.touched = true;
          break;
        case "include-shape": {
          const included = drawIncluded(node, transform, ctx);
          // 子符号里画过几何的话，画布上已经是它的东西了：上一级没落笔的几何同样被顶掉
          if (included.touched) state.pending = null;
          state.painted.push(...included.painted);
          break;
        }
        case "fill":
        case "stroke":
        case "fillstroke":
        case "fillstrokecolor":
          paint(state, node.name);
          break;
        default:
          // 样式、save / restore、线宽、透明度只影响外观，文字与图片不取
          break;
      }
    }
  }
  return state;
}

/** 落笔：把占着画布的几何画出来。填充本身会让开放的段闭合；没几何可画的落笔什么也不画。 */
function paint(state, name) {
  const pending = state.pending;
  state.pending = null;
  if (!pending) return;
  const fills = PAINT_FILL.has(name);
  const strokes = PAINT_STROKE.has(name);
  // 只有起点、一段都没画的子路径画不出东西
  const parts = pending.filter((part) => part.kind !== "path" || part.segments > 0);
  if (parts.length === 0) return;
  state.painted.push({
    paint: fills && strokes ? "both" : fills ? "fill" : "stroke",
    box: union(parts.map((part) => part.box)),
    parts: parts.map((part) => {
      if (part.kind !== "path") return part;
      // `segments` 只是走指令时的记录，不进产物
      const closed = part.closed || fills;
      return {
        kind: "path",
        d: closed ? `${part.d} Z` : part.d,
        closed,
        box: part.box,
      };
    }),
  });
}

/** `<include-shape name x y w h>`：把 `name` 指的符号画进给定的框（上一级坐标系），返回它落笔画出的记录。 */
function drawIncluded(node, transform, ctx) {
  const name = node.attrs.name;
  const stencil = ctx.registry.get(name);
  if (stencil === undefined) throw new Error(`引用了找不到的子符号「${name}」`);
  if (ctx.stack.has(stencil)) throw new Error(`子符号「${name}」循环引用`);
  const x = n(node.attrs.x);
  const y = n(node.attrs.y);
  const w = n(node.attrs.w);
  const h = n(node.attrs.h);
  // 源实现：框不是正面积的子符号什么都不画
  if (!(w > 0) || !(h > 0)) return { painted: [], touched: false };
  // 子符号按自己的默认宽高与等比规则放进这个框（可拉伸的铺满，等比的取较小的缩放并居中）
  const { width, height, aspect } = sizeOf(stencil);
  const frame = {
    x0: transform.x0 + x * transform.sx,
    y0: transform.y0 + y * transform.sy,
    sx: (w * transform.sx) / width,
    sy: (h * transform.sy) / height,
  };
  if (aspect === "fixed") {
    const scale = Math.min(frame.sx, frame.sy);
    frame.x0 += (w * transform.sx - width * scale) / 2;
    frame.y0 += (h * transform.sy - height * scale) / 2;
    frame.sx = scale;
    frame.sy = scale;
  }
  ctx.stack.add(stencil);
  try {
    return drawShape(stencil, frame, ctx);
  } finally {
    ctx.stack.delete(stencil);
  }
}

/** `<rect>` / `<roundrect>` / `<ellipse>` → 一个图元（缺失的属性按 0 算，与源实现一致）。 */
function primitive(node) {
  const x = n(node.attrs.x);
  const y = n(node.attrs.y);
  const w = n(node.attrs.w);
  const h = n(node.attrs.h);
  const box = { x, y, w, h };
  if (node.name === "roundrect") {
    return {
      kind: "roundrect",
      ...box,
      arcsize: n(node.attrs.arcsize) || DEFAULT_ROUND_RECT_PERCENT,
      closed: true,
      box,
    };
  }
  const d =
    node.name === "rect"
      ? [seg("M", x, y), seg("H", x + w), seg("V", y + h), seg("H", x)].join(" ")
      : [
          seg("M", x, y + h / 2),
          seg("A", w / 2, h / 2, 0, 1, 1, x + w, y + h / 2),
          seg("A", w / 2, h / 2, 0, 1, 1, x, y + h / 2),
        ].join(" ");
  // 零尺寸（或负的）图元画不出东西：交出去一个空段，落笔时滤掉
  return { kind: "path", d, closed: true, segments: w > 0 && h > 0 ? 1 : 0, box };
}

/**
 * 走一遍 `<path>` 的子指令，返回画出来的各段（符号自己的坐标）：`{ kind: "path", d, closed, segments, box }`。
 * `rounded="1"` 且子指令只有 move / line 时走圆角折线分支，否则按普通指令解析。
 */
function tracePath(node) {
  if (node.attrs.rounded === "1") {
    const rounded = traceRounded(node);
    if (rounded) return rounded;
  }
  const parts = [];
  let current = null;
  /** 在 (x, y) 开一段。 */
  const begin = (x, y) => {
    current = { kind: "path", parts: [seg("M", x, y)], closed: false, end: [x, y], start: [x, y], box: { x, y, w: 0, h: 0 } };
    parts.push(current);
  };
  for (const step of node.children) {
    const a = step.attrs;
    switch (step.name) {
      case "move":
        begin(n(a.x), n(a.y));
        break;
      case "line":
        // 闭合之后再不接 move 直接画：笔位在子路径起点，从那里另起一段（不能并进已经闭合的环里）
        if (current?.closed) begin(...current.start);
        extend(current, seg("L", a.x, a.y), a.x, a.y);
        break;
      case "quad":
        if (current?.closed) begin(...current.start);
        extend(
          current,
          seg("Q", a.x1, a.y1, a.x2, a.y2),
          a.x2,
          a.y2,
          [
            [a.x1, a.y1],
            [a.x1, a.y1],
          ],
        );
        break;
      case "curve":
        if (current?.closed) begin(...current.start);
        extend(current, seg("C", a.x1, a.y1, a.x2, a.y2, a.x3, a.y3), a.x3, a.y3, [
          [a.x1, a.y1],
          [a.x2, a.y2],
        ]);
        break;
      case "arc": {
        if (current?.closed) begin(...current.start);
        const rotation = n(a["x-axis-rotation"]) % 360;
        const rx = n(a.rx);
        const ry = n(a.ry);
        if (rx === 0 || ry === 0) {
          // 半径为 0 的圆弧退化成直线
          extend(current, seg("L", a.x, a.y), a.x, a.y);
          break;
        }
        // 沿圆弧取一圈点：带倾角的圆弧直接连成折线；没有倾角的圆弧保留原命令，只用这些点扩包围盒
        const points = flattenArc(current?.end ?? [0, 0], a);
        if (rotation === 0) {
          // 单位化时两个半径分别除以宽、高就是正确的椭圆
          extend(
            current,
            seg("A", rx, ry, 0, a["large-arc-flag"], a["sweep-flag"], a.x, a.y),
            a.x,
            a.y,
            points,
          );
        } else {
          // 带倾角的圆弧在宽高分别缩放时会歪：展平成折线
          for (const [px, py] of points) extend(current, seg("L", px, py), px, py);
        }
        break;
      }
      case "close":
        // 闭合后笔位回到子路径起点
        if (current) {
          current.closed = true;
          current.end = [...current.start];
        }
        break;
      default:
        break;
    }
  }
  return parts.map((part) => ({
    kind: "path",
    d: part.parts.join(" "),
    closed: part.closed,
    // `end` / `start` 只是走指令时的笔位记录，不进产物
    segments: part.parts.length - 1,
    box: part.box,
  }));
}

/**
 * `rounded="1"` 的路径：子指令只有 move / line 才走这里（与源实现一致），否则返回 null 按普通指令解析。
 * 每个 move 起一条折线；首尾重合的折线去掉重复的终点并闭合。拐角画成二次曲线，`arcSize` 是拐角离顶点的距离。
 */
function traceRounded(node) {
  const polylines = [];
  let count = 0;
  for (const step of node.children) {
    if (step.name !== "move" && step.name !== "line") return null;
    if (step.name === "move" || polylines.length === 0) polylines.push([]);
    polylines.at(-1).push([n(step.attrs.x), n(step.attrs.y)]);
    count += 1;
  }
  if (count === 0) return null;
  const arcSize = n(node.attrs.arcSize);
  const parts = [];
  for (let points of polylines) {
    let closed = false;
    const [first] = points;
    const last = points.at(-1);
    if (first[0] === last[0] && first[1] === last[1]) {
      points = points.slice(0, -1);
      closed = true;
    }
    if (points.length < 2) continue;
    const { commands, box } = roundedPolyline(points, arcSize, closed);
    if (commands.length > 1) {
      parts.push({
        kind: "path",
        d: commands.join(" "),
        closed,
        segments: commands.length - 1,
        box,
      });
    }
  }
  return parts;
}

/**
 * 圆角折线（移植自源实现的 addPoints）：从第一个点走到最后一个点，离每个顶点 `arcSize`（最多半个段长）处收住、
 * 用控制点为顶点的二次曲线拐过去。闭合的折线在开头补一个「终点与起点中点」的虚拟顶点，这样起点处的拐角也圆。
 */
function roundedPolyline(points, arcSize, closed) {
  points = points.slice();
  const last = points.at(-1);
  if (closed) points.unshift([(last[0] + (points[0][0] - last[0]) / 2), (last[1] + (points[0][1] - last[1]) / 2)]);
  const commands = [seg("M", ...points[0])];
  let box = { x: points[0][0], y: points[0][1], w: 0, h: 0 };
  let from = points[0];
  let index = 1;
  while (index < (closed ? points.length : points.length - 1)) {
    let vertex = points[index % points.length];
    const dx = from[0] - vertex[0];
    const dy = from[1] - vertex[1];
    if (dx !== 0 || dy !== 0) {
      // 直线走到离顶点 arcSize 处
      const distance = Math.hypot(dx, dy);
      const near = Math.min(arcSize, distance / 2) / distance;
      const before = [vertex[0] + dx * near, vertex[1] + dy * near];
      commands.push(seg("L", ...before));
      // 再从顶点朝下一个点拐过去；下一个点与顶点重合时往后找一个不重合的
      let next = points[(index + 1) % points.length];
      while (
        index < points.length - 2 &&
        Math.round(next[0] - vertex[0]) === 0 &&
        Math.round(next[1] - vertex[1]) === 0
      ) {
        next = points[(index + 2) % points.length];
        index += 1;
      }
      const ex = next[0] - vertex[0];
      const ey = next[1] - vertex[1];
      const length = Math.max(1, Math.hypot(ex, ey));
      const far = Math.min(arcSize, length / 2) / length;
      const after = [vertex[0] + ex * far, vertex[1] + ey * far];
      commands.push(seg("Q", vertex[0], vertex[1], ...after));
      vertex = after;
    } else {
      commands.push(seg("L", ...vertex));
    }
    from = vertex;
    index += 1;
  }
  if (!closed) commands.push(seg("L", ...last));
  for (const point of points) box = union([box, { x: point[0], y: point[1], w: 0, h: 0 }]);
  return { commands, box };
}

/** 把各段从符号自己的坐标放进上一级坐标系：路径的坐标缩放平移，圆角矩形只变换框（arcsize 不动）。 */
function transformParts(parts, t) {
  if (t.x0 === 0 && t.y0 === 0 && t.sx === 1 && t.sy === 1) return parts;
  return parts.map((part) => {
    if (part.kind === "roundrect") {
      const frame = { x: t.x0 + part.x * t.sx, y: t.y0 + part.y * t.sy, w: part.w * t.sx, h: part.h * t.sy };
      return { ...part, ...frame, box: frame };
    }
    const tokens = part.d.split(" ");
    const out = [];
    for (let index = 0; index < tokens.length; ) {
      const command = tokens[index];
      const layout = COMMANDS[command];
      const args = tokens.slice(index + 1, index + 1 + layout.length);
      out.push(
        command,
        ...args.map((value, position) => {
          if (layout[position] === "-") return value;
          const along = layout[position] === "x";
          const scaled = Number(value) * (along ? t.sx : t.sy);
          // 圆弧的两个半径只缩放、不平移
          const origin = command === "A" && position < 2 ? 0 : along ? t.x0 : t.y0;
          return number(scaled + origin);
        }),
      );
      index += layout.length + 1;
    }
    return {
      ...part,
      d: out.join(" "),
      box: {
        x: t.x0 + part.box.x * t.sx,
        y: t.y0 + part.box.y * t.sy,
        w: part.box.w * t.sx,
        h: part.box.h * t.sy,
      },
    };
  });
}

/**
 * 往子路径末尾接一段，同时把笔位推进到新终点、包围盒扩到新终点与 `inside`（控制点、圆弧经过的点）。
 * 包围盒只用来挑轮廓（见 pickOutline），所以宁可略大、不能漏掉曲线鼓出去的部分。
 */
function extend(subpath, text, x, y, inside = []) {
  if (!subpath) throw new Error("路径没有以 move 开头");
  let x0 = subpath.box.x;
  let y0 = subpath.box.y;
  let x1 = subpath.box.x + subpath.box.w;
  let y1 = subpath.box.y + subpath.box.h;
  for (const [px, py] of [[n(x), n(y)], ...inside.map(([px, py]) => [n(px), n(py)])]) {
    x0 = Math.min(x0, px);
    y0 = Math.min(y0, py);
    x1 = Math.max(x1, px);
    y1 = Math.max(y1, py);
  }
  subpath.box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  subpath.parts.push(text);
  subpath.end = [n(x), n(y)];
}

/** 一段路径指令：命令字母 + 空格 + 各个数字。 */
function seg(command, ...values) {
  return `${command} ${values.map(number).join(" ")}`;
}

/**
 * SVG 圆弧（终点参数化）展平成折线：只在圆弧带 x 轴倾角时使用。
 * 先按 SVG 规范 F.6.5 换算成「圆心 + 起止角」，再沿着椭圆取点（每四分之一圆周 16 段）。
 */
export function flattenArc(from, attrs) {
  const to = [n(attrs.x), n(attrs.y)];
  const large = n(attrs["large-arc-flag"]);
  const sweep = n(attrs["sweep-flag"]);
  const rotation = (n(attrs["x-axis-rotation"]) * Math.PI) / 180;
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  // 端点换到「以圆弧中点为原点、抵消倾角」的坐标系
  const dx = (from[0] - to[0]) / 2;
  const dy = (from[1] - to[1]) / 2;
  const ux = cos * dx + sin * dy;
  const uy = -sin * dx + cos * dy;
  let rx = Math.abs(n(attrs.rx));
  let ry = Math.abs(n(attrs.ry));
  // 端点落在椭圆外：按规范把半径放大到刚好经过端点
  const ratio = (ux * ux) / (rx * rx) + (uy * uy) / (ry * ry);
  if (ratio > 1) {
    rx *= Math.sqrt(ratio);
    ry *= Math.sqrt(ratio);
  }
  const numerator = rx * rx * ry * ry - rx * rx * uy * uy - ry * ry * ux * ux;
  const denominator = rx * rx * uy * uy + ry * ry * ux * ux;
  const sign = large !== sweep ? 1 : -1;
  const coef = sign * Math.sqrt(Math.max(0, numerator / denominator));
  const cx1 = (coef * rx * uy) / ry;
  const cy1 = (-coef * ry * ux) / rx;
  const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
  const theta = angle(1, 0, (ux - cx1) / rx, (uy - cy1) / ry);
  let delta = angle((ux - cx1) / rx, (uy - cy1) / ry, (-ux - cx1) / rx, (-uy - cy1) / ry);
  // 只走指定的那一半：顺时针（屏幕上）必须画出正的转角，逆时针必须画出负的转角
  if (!sweep && delta > 0) delta -= 2 * Math.PI;
  if (sweep && delta < 0) delta += 2 * Math.PI;

  const steps = Math.max(2, Math.ceil((Math.abs(delta) / (Math.PI / 2)) * 16));
  const points = [];
  for (let index = 1; index <= steps; index++) {
    if (index === steps) {
      // 最后一个点用端点原值，免得展平误差让子路径的终点对不上
      points.push(to);
      break;
    }
    const t = theta + (delta * index) / steps;
    const ex = rx * Math.cos(t);
    const ey = ry * Math.sin(t);
    points.push([cx + cos * ex - sin * ey, cy + sin * ex + cos * ey]);
  }
  return points;
}

/** 两个向量的夹角（带方向）。 */
function angle(ux, uy, vx, vy) {
  const dot = ux * vx + uy * vy;
  const length = Math.hypot(ux, uy) * Math.hypot(vx, vy);
  const value = Math.acos(Math.min(1, Math.max(-1, length === 0 ? 1 : dot / length)));
  return ux * vy - uy * vx < 0 ? -value : value;
}

/** 属性值 → 数字：缺失按 0 算（与源实现的 Number(null) 一致）。 */
function n(value) {
  return Number(value ?? 0);
}

/** 源坐标最多留 3 位小数，去掉尾零，不出现 `-0`。 */
function number(value) {
  const rounded = Math.round(n(value) * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** 单位框坐标：最多留 4 位小数，去掉尾零，不出现 `-0`。 */
function unit(value, size) {
  const rounded = Math.round((value / size) * 10000) / 10000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * 每种路径命令后面跟着几个数，以及每个数怎么换算到单位框：`x` 除以宽、`y` 除以高、`-` 原样保留。
 * 圆弧的前两个数是两个半径，分别除以宽、高；倾角与大弧 / 顺时针标志不动。
 * `R x y w h arcsize` 是圆角矩形：位置与宽高按坐标换算，arcsize 是圆角半径占短边的百分比、原样保留。
 */
const COMMANDS = {
  M: "xy",
  L: "xy",
  H: "x",
  V: "y",
  Q: "xyxy",
  C: "xyxyxy",
  A: "xy---xy",
  R: "xyxy-",
  Z: "",
};

/** 源坐标路径 → 单位框路径。 */
export function toUnit(d, width, height) {
  const tokens = d.split(" ");
  const out = [];
  let index = 0;
  while (index < tokens.length) {
    const command = tokens[index];
    const layout = COMMANDS[command];
    if (layout === undefined) throw new Error(`无法识别的路径片段「${command}」：${d}`);
    const args = tokens.slice(index + 1, index + 1 + layout.length);
    if (args.length < layout.length) throw new Error(`路径命令后面缺参数：${d}`);
    out.push(
      command,
      ...args.map((value, position) => {
        if (layout[position] === "-") return value;
        return unit(Number(value), layout[position] === "x" ? width : height);
      }),
    );
    index += layout.length + 1;
  }
  return out.join(" ");
}

/** 一段几何 → 单位框：路径按命令换算；圆角矩形的框换算、arcsize 原样保留。 */
function partToUnit(part, width, height) {
  return part.kind === "roundrect"
    ? toUnit(`R ${part.x} ${part.y} ${part.w} ${part.h} ${part.arcsize}`, width, height)
    : toUnit(part.d, width, height);
}

/**
 * 轮廓：主落笔的全部段（见 convertStencilSet），外加与轮廓不相交的其它填充落笔；返回选中的落笔记录（保持先后）。
 * 一段可画的都没有时返回 null。
 */
function pickOutline(painted) {
  const filled = painted.filter((item) => item.paint !== "stroke");
  const pool = filled.length > 0 ? filled : painted;
  const closed = pool.filter((item) => item.parts.some((part) => part.closed));
  // 带填充的落笔里包围盒最大的闭合环所在的那一次是主落笔；一条都不闭合就取全体里包围盒最大的一段（纯线条符号）
  const candidates = closed.length > 0 ? closed : pool;
  let main = candidates[0];
  let best = -Infinity;
  for (const item of candidates) {
    for (const part of item.parts) {
      if (closed.length > 0 && !part.closed) continue;
      const size = area(part.box);
      if (size > best) {
        best = size;
        main = item;
      }
    }
  }
  if (!main) return null;
  const chosen = [main];
  // 纯线条符号没有「整体填充」可言：只取主落笔
  if (main.paint !== "stroke") {
    for (const item of filled) {
      if (chosen.includes(item)) continue;
      // 与已选的轮廓都不相交的填充部件并入（单色渲染下就是整体的轮廓）；
      // 嵌在轮廓里或与轮廓交叠的是画在上层的另一块，留在细节线
      if (chosen.every((other) => !intersects(other.box, item.box))) chosen.push(item);
    }
  }
  return chosen;
}

const area = (box) => box.w * box.h;

/** 两个包围盒有没有公共面积（只是贴边不算相交）。 */
const intersects = (a, b) =>
  Math.min(a.x + a.w, b.x + b.w) > Math.max(a.x, b.x) &&
  Math.min(a.y + a.h, b.y + b.h) > Math.max(a.y, b.y);

/** 几个包围盒的并。 */
function union(boxes) {
  const x0 = Math.min(...boxes.map((box) => box.x));
  const y0 = Math.min(...boxes.map((box) => box.y));
  const x1 = Math.max(...boxes.map((box) => box.x + box.w));
  const y1 = Math.max(...boxes.map((box) => box.y + box.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}
