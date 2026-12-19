// drawio 内置符号库的解码与转换（纯逻辑、零依赖；命令行入口在 ../convert-drawio-stencils.mjs）。
//
// 输入是 drawio 发布包里的 `js/stencils.min.js`：一个自解压档案，每行形如
//   f['er.xml'] = '<base64>';
// base64 解开是「原始 deflate 压缩的二进制 XML 树」——drawio 构建时由它的 Xml2Js 工具生成，不是明文 XML。
// `decodeStencilArchive` 的解码步骤移植自该文件尾部的 `decode()`（drawio，Apache-2.0）。
//
// 转换只取几何：轮廓、细节线、默认尺寸、是否等比。文字、图片、颜色一概不取——配色由本产品的主题决定。
// 产物是本产品自己的符号包格式（见 `convertStencilSet`）：路径一律写在 0..1 的「单位框」里，渲染时再按宽高缩放。
import { inflateRawSync } from "node:zlib";

/** 符号包格式版本：改结构就升版，引擎侧（`engine/stencil.rs`）按它校验。 */
export const PACK_SCHEMA = 1;

/** 转换结果的许可说明：drawio 符号库是 Apache-2.0，另有一条不得用于 Atlassian 生态的限制。 */
export const LICENSE_NOTE = {
  license: "Apache-2.0",
  notice:
    "Converted from drawio stencil libraries (https://github.com/jgraph/drawio, Apache-2.0). " +
    "The stencil libraries and derivatives may not be used as software assets in, or distributed " +
    "for use with, Atlassian products or Atlassian marketplace / plugin ecosystem products.",
};

/** drawio 圆角矩形没写 arcsize（或写 0）时的默认值：圆角半径占宽、高的百分比。 */
const DEFAULT_ROUND_RECT_PERCENT = 15;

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
 *   "schema": 1, "generator": "…", "source": { "id", "name", "license", "notice" },
 *   "stencils": [{ "id", "name", "width", "height", "aspect", "outline", "details", "filled" }]
 * }
 * ```
 *
 * - 路径写在单位框里：轮廓的坐标都落在 0..1；渲染时 x 乘宽、y 乘高。圆弧只保留 x 轴倾角为 0 的
 *   （宽高分别缩放半径不会歪）；带倾角的圆弧（很少）直接展平成折线。
 * - `aspect` 为 `fixed` 的符号（源里写 `aspect="fixed"`）等比缩放后居中，其余随宽高拉伸。
 * - 轮廓取「闭合子路径里包围盒最大的那条」；其余子路径都是细节线（只描边）。轮廓原来带填充时 `filled` 为 true。
 *
 * 返回 `{ pack, skipped }`：`skipped` 列出转不了的符号与原因（没有可画的几何、尺寸为 0、用了不支持的写法）。
 */
export function convertStencilSet(shapes, { id, name }) {
  const used = new Set();
  const stencils = [];
  const skipped = [];
  for (const shape of shapes?.children ?? []) {
    if (shape.name !== "shape") continue;
    const label = shape.attrs.name ?? "";
    const width = Number(shape.attrs.w);
    const height = Number(shape.attrs.h);
    if (!(width > 0) || !(height > 0)) {
      skipped.push({ name: label, reason: "尺寸为 0 或缺失" });
      continue;
    }
    let subpaths;
    try {
      subpaths = geometryOf(shape);
    } catch (error) {
      skipped.push({ name: label, reason: error.message });
      continue;
    }
    if (subpaths.length === 0) {
      skipped.push({ name: label, reason: "没有可画的几何（只有文字或图片）" });
      continue;
    }
    const outline = pickOutline(subpaths);
    const details = subpaths
      .filter((subpath) => subpath !== outline && subpath.d !== outline.d)
      .map((subpath) => toUnit(subpath.d, width, height))
      .join(" ");
    const stencilId = uniqueId(used, slugify(`${id}_${label}`));
    stencils.push({
      id: stencilId,
      name: label,
      width,
      height,
      aspect: shape.attrs.aspect === "fixed" ? "fixed" : "variable",
      outline: toUnit(outline.d, width, height),
      details,
      filled: outline.closed && outline.paint !== "stroke",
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

/**
 * 把一个 `<shape>` 的绘制指令走一遍，返回画出来的子路径（源坐标）：
 * `[{ d, closed, paint, box }]`——`paint` 是 `fill` / `stroke` / `both`，`box` 是包围盒 `{ x, y, w, h }`。
 * 几何指令（path / rect / roundrect / ellipse）先攒着，遇到落笔指令（fill / stroke / fillstroke）才画出来。
 */
export function geometryOf(shape) {
  /** 画出来的子路径 */
  const drawn = [];
  /** 攒着还没落笔的几何 */
  let pending = [];
  const paint = (node) => {
    const fills = PAINT_FILL.has(node.name);
    const strokes = PAINT_STROKE.has(node.name);
    for (const subpath of pending) {
      // 只有起点、一段都没画的子路径画不出东西
      if (subpath.segments === 0) continue;
      // 填充本身就会把子路径闭合
      const closed = subpath.closed || fills;
      drawn.push({
        d: subpath.parts.join(" ") + (closed ? " Z" : ""),
        closed,
        paint: fills && strokes ? "both" : fills ? "fill" : "stroke",
        box: subpath.box,
      });
    }
    pending = [];
  };
  const visit = (node) => {
    if (node.name === "path") {
      visitPath(node, (x, y) => {
        const subpath = begin(x, y);
        pending.push(subpath);
        return subpath;
      });
      return;
    }
    if (node.name === "rect" || node.name === "roundrect" || node.name === "ellipse") {
      // 缺失的属性按 0 算（与源实现一致）；零尺寸的图元画不出东西，直接忽略
      const x = n(node.attrs.x);
      const y = n(node.attrs.y);
      const w = n(node.attrs.w);
      const h = n(node.attrs.h);
      if (w > 0 && h > 0) {
        const d =
          node.name === "rect"
            ? [seg("M", x, y), seg("H", x + w), seg("V", y + h), seg("H", x)].join(" ")
            : node.name === "roundrect"
              ? roundRect(x, y, w, h, n(node.attrs.arcsize) || DEFAULT_ROUND_RECT_PERCENT)
              : [
                  seg("M", x, y + h / 2),
                  seg("A", w / 2, h / 2, 0, 1, 1, x + w, y + h / 2),
                  seg("A", w / 2, h / 2, 0, 1, 1, x, y + h / 2),
                ].join(" ");
        pending.push({ parts: [d], segments: 1, closed: true, end: [x, y + h / 2], box: { x, y, w, h } });
      }
    } else if (PAINT_FILL.has(node.name) || PAINT_STROKE.has(node.name)) {
      paint(node);
    }
    // 其余节点（background / foreground / 根）继续往下找；颜色、线宽、透明度、save / restore 只影响样式，
    // 文字与图片不取
    for (const child of node.children) visit(child);
  };
  visit(shape);
  return drawn;
}

/** 属性值 → 数字：缺失按 0 算（与源实现的 Number(null) 一致）。 */
function n(value) {
  return Number(value ?? 0);
}
/** 走一遍 `<path>` 的子指令；`start(x, y)` 开一条新的子路径并返回它的记录。 */
function visitPath(node, start) {
  if (node.attrs.rounded === "1") {
    throw new Error("用了不支持的圆角路径（rounded=\"1\"）");
  }
  if (node.attrs.relative === "1") {
    throw new Error("用了不支持的相对坐标路径（relative=\"1\"）");
  }
  let current = null;
  for (const step of node.children) {
    const a = step.attrs;
    switch (step.name) {
      case "move":
        current = start(n(a.x), n(a.y));
        break;
      case "line":
        extend(current, seg("L", a.x, a.y), a.x, a.y);
        break;
      case "quad":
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
        extend(current, seg("C", a.x1, a.y1, a.x2, a.y2, a.x3, a.y3), a.x3, a.y3, [
          [a.x1, a.y1],
          [a.x2, a.y2],
        ]);
        break;
      case "arc": {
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
        current.closed = true;
        break;
      default:
        break;
    }
  }
}

/** 开一条子路径：`parts` 是路径串的各段，`end` 是当前笔位，`box` 是到目前为止的包围盒。 */
function begin(x, y) {
  return {
    parts: [seg("M", x, y)],
    segments: 0,
    closed: false,
    end: [x, y],
    box: { x, y, w: 0, h: 0 },
  };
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
  subpath.segments += 1;
  subpath.end = [n(x), n(y)];
}

/** 一段路径指令：命令字母 + 空格 + 各个数字。 */
function seg(command, ...values) {
  return `${command} ${values.map(number).join(" ")}`;
}

/**
 * 圆角矩形：`percent` 是圆角半径占宽、高的百分比（半径 = min(宽 × percent%, 高 × percent%)，
 * 与源实现一致，所以扁的矩形四角是椭圆角）；四角用三次贝塞尔近似四分之一椭圆。
 */
function roundRect(x, y, w, h, percent) {
  const factor = percent / 100;
  const rx = Math.min(w * factor, w / 2);
  const ry = Math.min(h * factor, h / 2);
  const k = (4 / 3) * (Math.SQRT2 - 1);
  const right = x + w;
  const bottom = y + h;
  // 四分之一椭圆的三次贝塞尔近似：控制点离端点 k 倍半径（k = 4/3 · (√2 − 1)）
  return [
    seg("M", x + rx, y),
    seg("H", right - rx),
    seg("C", right - rx + k * rx, y, right, y + ry - k * ry, right, y + ry),
    seg("V", bottom - ry),
    seg("C", right, bottom - ry + k * ry, right - rx + k * rx, bottom, right - rx, bottom),
    seg("H", x + rx),
    seg("C", x + rx - k * rx, bottom, x, bottom - ry + k * ry, x, bottom - ry),
    seg("V", y + ry),
    seg("C", x, y + ry - k * ry, x + rx - k * rx, y, x + rx, y),
  ].join(" ");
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

/** 源坐标最多留 3 位小数，去掉尾零，不出现 `-0`。 */
function number(value) {
  const rounded = Math.round(n(value) * 1000) / 1000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/** 单位框坐标：最多留 4 位小数，去掉尾零，不出现 `-0`。 */
function unit(value, size) {
  const rounded = Math.round((value / size) * 10000) / 10000;
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

/**
 * 每种路径命令后面跟着几个数，以及每个数怎么换算到单位框：`x` 除以宽、`y` 除以高、`-` 原样保留。
 * 圆弧的前两个数是两个半径，分别除以宽、高；倾角与大弧 / 顺时针标志不动。
 */
const COMMANDS = {
  M: "xy",
  L: "xy",
  H: "x",
  V: "y",
  Q: "xyxy",
  C: "xyxyxy",
  A: "xy---xy",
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

/** 轮廓：闭合的子路径里包围盒最大的那条；一条都不闭合就取第一条（纯线条符号）。 */
function pickOutline(subpaths) {
  const closed = subpaths.filter((subpath) => subpath.closed);
  const candidates = closed.length > 0 ? closed : subpaths;
  return candidates.reduce((best, subpath) => (area(subpath.box) > area(best.box) ? subpath : best));
}

const area = (box) => box.w * box.h;
