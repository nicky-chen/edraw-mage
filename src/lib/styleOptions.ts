import { formatSpec, matchesSpec, type ShortcutKeyState } from "@/lib/shortcutFormat";
import type { LastUsedStyle } from "@/lib/editorActions";
import documentColors from "@/lib/documentColors.json";
import { SHADOW_PRESETS, shadowPresetPatch } from "@/lib/shadowPresets";
import type { Arrowhead } from "@/lib/types/bindings/Arrowhead";
import type { DashStyle } from "@/lib/types/bindings/DashStyle";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { FillKind } from "@/lib/types/bindings/FillKind";
import type { ShadowKind } from "@/lib/types/bindings/ShadowKind";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import type { QuickStyle } from "@/lib/types/bindings/QuickStyle";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { Stroke } from "@/lib/types/bindings/Stroke";
import type { TileStyle } from "@/lib/types/bindings/TileStyle";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";

/**
 * 样式选项表：线宽档位、线型、箭头、色板的分区。功能区弹层与右侧面板共用这一份，
 * 改档位只改这里。显示名走词条（见各表的 `id` 与 `labelKey`）。
 */

/** 线宽档位（pt）：从模板或符号包来的 0.5 / 0.75pt 也能选回去，其余走自定义输入。 */
export const LINE_WIDTHS: readonly number[] = [0.5, 1, 2, 3, 4];
/** 线宽范围（pt）：0 就是「无线条」。 */
export const LINE_WIDTH_MIN = 0;
export const LINE_WIDTH_MAX = 100;

/** 元素宽高的范围（pt），与引擎一致。 */
export const ELEMENT_SIZE_MIN = 1;
export const ELEMENT_SIZE_MAX = 20_000;
/** 旋转角度的显示与步进。 */
export const ROTATION_STEP = 15;

/** 线型档位：`id` 是词条 `panel.option.dash<Id>` 的后缀。 */
export const LINE_DASHES: readonly { value: DashStyle; id: string }[] = [
  { value: "solid", id: "Solid" },
  { value: "dash", id: "Dashed" },
  { value: "dot", id: "Dotted" },
  { value: "dash_dot", id: "DashDot" },
  { value: "long_dash", id: "LongDash" },
  { value: "dash_dot_dot", id: "DashDotDot" },
];

/** 箭头档位：`id` 是词条 `panel.option.arrow.<id>` 的后缀。 */
export const ARROWHEADS: readonly { value: Arrowhead; id: string }[] = [
  { value: "none", id: "none" },
  { value: "triangle", id: "triangle" },
  { value: "open", id: "open" },
  { value: "stealth", id: "stealth" },
  { value: "diamond", id: "diamond" },
  { value: "circle", id: "circle" },
  { value: "hollow_triangle", id: "hollow_triangle" },
  { value: "hollow_diamond", id: "hollow_diamond" },
  { value: "er_one", id: "er_one" },
  { value: "er_optional", id: "er_optional" },
  { value: "er_one_many", id: "er_one_many" },
  { value: "er_many", id: "er_many" },
];

/** 主题颜色里每个基准色带的亮暗变体数（与引擎 `THEME_COLOR_VARIANTS` 一致）：亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%。 */
const THEME_COLOR_VARIANTS = 5;

/** 标准颜色：按色相族排列的色池（文档数据，见 documentColors.json 的 `standard` 段）。 */
export const STANDARD_COLORS: readonly string[] = documentColors.standard.colors;
/** 标准色板的列数（每个色相族一列，每列 5 档由浅到深）。 */
export const STANDARD_COLOR_COLUMNS = 12;

/** 主题颜色色板的列数：每个基准色一列。 */
export function themeColorColumns(themeColors: readonly string[]): number {
  return Math.ceil(themeColors.length / THEME_COLOR_VARIANTS);
}

/**
 * 主题颜色按行展开：引擎按列给（每个基准色连续 5 档），色板按行画——
 * 每行一个亮度档（由浅到深）、每列一个基准色。
 */
export function themeColorRows(themeColors: readonly string[]): string[] {
  const groups = themeColorColumns(themeColors);
  const rows: string[] = [];
  for (let step = 0; step < THEME_COLOR_VARIANTS; step++) {
    for (let group = 0; group < groups; group++) {
      const color = themeColors[group * THEME_COLOR_VARIANTS + step];
      if (color !== undefined) rows.push(color);
    }
  }
  return rows;
}

/** 渐变的默认角度（度）：自上而下，与快速样式里的渐变一致。 */
export const GRADIENT_DEFAULT_ANGLE = 90;

/** 把十六进制颜色拆成 0–255 的分量：认 `#rrggbb` 与 `#aarrggbb`，其余写法返回 null。 */
export function parseHexColor(color: string): [number, number, number, number] | null {
  const match = /^#([0-9a-f]{6}|[0-9a-f]{8})$/i.exec(color.trim());
  if (!match) return null;
  const hex = match[1];
  const at = (index: number) => Number.parseInt(hex.slice(index, index + 2), 16);
  return hex.length === 6 ? [at(0), at(2), at(4), 255] : [at(2), at(4), at(6), at(0)];
}

/** 把颜色写成小写的 `#rrggbb`（丢掉透明通道：透明度另有字段）。 */
export function normalizeHexColor(color: string): string | null {
  const parsed = parseHexColor(color);
  return parsed
    ? `#${parsed
        .slice(0, 3)
        .map((channel) => channel.toString(16).padStart(2, "0"))
        .join("")}`
    : null;
}

/**
 * 亮暗：`percent` 为正向白插值（变亮），为负向黑插值（变暗），范围 −100–100，0 是原色。
 * 与引擎给主题颜色算亮暗变体是同一个算法（线性插值、四舍五入）。色值不合法时原样返回。
 */
export function shadeColor(color: string, percent: number): string {
  const parsed = parseHexColor(color);
  if (!parsed) return color;
  const amount = Math.min(Math.abs(percent), 100) / 100;
  const target = percent >= 0 ? 255 : 0;
  const mixed = parsed
    .slice(0, 3)
    .map((channel) => Math.round(channel + (target - channel) * amount));
  return `#${mixed.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

/** 单色渐变是同色系预置，终止色随起始色自动计算，仍存为可导出的普通渐变。 */
export function monoEnd(color: string) {
  return shadeColor(color, shadeColor(color, 65) === color.toLowerCase() ? -35 : 65);
}

/** 不透明度（0–1）↔ 界面上的透明度百分比（0 = 不透明，100 = 全透明）。 */
export const toTransparency = (opacity: number) => Math.round((1 - opacity) * 100);
export const toOpacity = (transparency: number) => 1 - transparency / 100;

/** 把不透明度写成 0–100 的整数百分比（不透明度）。 */
const toOpacityPercent = (opacity: number) => Math.round(opacity * 100);

/** 无填充 / 无线条的请求体。 */
export const NO_FILL: Fill = { kind: "none", color: null, opacity: 1, gradient: null };

/** 单色填充的请求体。 */
export function solidFill(color: string, opacity = 1): Fill {
  return { kind: "solid", color, opacity, gradient: null };
}

/** 线性渐变的请求体。 */
export function gradientFill(from: string, to: string, angle = GRADIENT_DEFAULT_ANGLE): Fill {
  return { kind: "gradient", color: from, opacity: 1, gradient: { to, angle } };
}

/** 保留两位小数（界面显示与提交用）。 */
export const round2 = (value: number) => Math.round(value * 100) / 100;

/** 画面上完全不透明的填充（透明度 100%）也没了填充面：按「无填充」算。 */
export const isVisibleFill = (item: RenderItem) => item.fill !== null && item.fill_opacity > 0;

/** 选择集里的元素在画面上「有线」：线宽大于 0 且没完全透明。 */
export const hasVisibleStroke = (item: RenderItem) =>
  item.stroke_width > 0 && item.stroke_opacity > 0;

/** 临时播放、文档动效与关联高亮都只沿可见的连接线绘制。 */
export const isFlowLine = (item: RenderItem): item is RenderItem & { path: string } =>
  item.kind === "connector" && !!item.path && hasVisibleStroke(item);

/** 渲染项当前的填充（给面板与弹层回显、给「上次使用」记值）。图案 / 纹理时 `fill` 是背景色，
 *  前景色与样式在渲染项的 `pattern` 里。 */
export function fillOf(item: RenderItem | null): Fill | null {
  if (!item || item.fill === null) return NO_FILL;
  const common = {
    opacity: item.fill_opacity,
    ...(item.fill_tone ? { tone: item.fill_tone } : {}),
    ...(item.fill_end_tone ? { end_tone: item.fill_end_tone } : {}),
  };
  if (item.image_fill) {
    return { kind: "image", color: null, gradient: null, image: item.image_fill, ...common };
  }
  if (item.pattern) {
    return {
      kind: item.pattern.kind,
      color: item.pattern.foreground,
      ...common,
      gradient: null,
      tile: { style: item.pattern.style, background: item.pattern.background },
    };
  }
  if (item.gradient) {
    return {
      kind: "gradient",
      color: item.fill,
      ...common,
      gradient: { to: item.gradient.to, angle: item.gradient.angle },
    };
  }
  return { kind: "solid", color: item.fill, ...common, gradient: null };
}

export const ARROW_SCALES = [0.5, 0.75, 1, 1.5, 2, 3] as const;
export const LINE_CAPS = ["butt", "round", "square"] as const;

export const COMPOUND_LINES = ["single", "double", "triple"] as const;

function lineEnds({
  corner_radius,
  sketch,
  line_cap,
  arrow_scale,
  begin_arrow_scale,
  end_arrow_scale,
  compound,
  line_gradient,
}: Pick<StrokePatch, "corner_radius" | "sketch" | "line_cap" | "arrow_scale" | "begin_arrow_scale" | "end_arrow_scale" | "compound" | "line_gradient">) {
  return {
    ...(corner_radius !== undefined ? { corner_radius } : {}),
    ...(sketch !== undefined ? { sketch } : {}),
    ...(compound ? { compound } : {}),
    ...(line_gradient
      ? { line_gradient: { to: line_gradient.to, angle: line_gradient.angle } }
      : {}),
    ...(line_cap !== undefined ? { line_cap } : {}),
    ...(arrow_scale !== undefined ? { arrow_scale } : {}),
    ...(begin_arrow_scale !== undefined ? { begin_arrow_scale } : {}),
    ...(end_arrow_scale !== undefined ? { end_arrow_scale } : {}),
  };
}

/** 渲染项当前的线条。 */
export function strokeOf(item: RenderItem | null): StrokePatch {
  if (!item) return { color: null, width: null, dash: null };
  return {
    color: item.stroke,
    width: item.stroke_width,
    dash: item.dash,
    opacity: item.stroke_opacity,
    ...lineEnds({ ...item, line_gradient: item.stroke_gradient }),
  };
}

/** 连接线类快速样式对应的线条补丁。 */
export function strokePatchOf(stroke: Stroke): StrokePatch {
  return {
    color: stroke.color,
    width: stroke.width,
    dash: stroke.dash,
    opacity: stroke.opacity,
    ...lineEnds(stroke),
  };
}

/** 两个颜色是否相同：不分大小写；两个都是 null 也算相同。 */
const sameColor = (a: string | null | undefined, b: string | null | undefined) =>
  (!!a && !!b && normalizeHexColor(a) === normalizeHexColor(b)) || a === b;

/** 两个填充请求体是否等价（回显「当前套」用）。 */
export function sameFill(a: Fill | null, b: Fill | null): boolean {
  if (!a || !b) return false;
  if (a.kind !== b.kind) return false;
  if (!sameColor(a.color, b.color) || toOpacityPercent(a.opacity) !== toOpacityPercent(b.opacity)) {
    return false;
  }
  if (a.kind === "image") return a.image?.asset_id === b.image?.asset_id && a.image?.fit === b.image?.fit;
  if ((a.gradient === null) !== (b.gradient === null)) return false;
  if (a.gradient && b.gradient) {
    if (
      normalizeHexColor(a.gradient.to) !== normalizeHexColor(b.gradient.to) ||
      a.gradient.angle !== b.gradient.angle
    ) {
      return false;
    }
  }
  if (((a.tile ?? null) === null) !== ((b.tile ?? null) === null)) return false;
  if (a.tile && b.tile) {
    return a.tile.style === b.tile.style && sameColor(a.tile.background, b.tile.background);
  }
  return true;
}

/** 两个线条是否等价（颜色不分大小写，数值取两位小数）。 */
export function sameStroke(a: StrokePatch | null, b: StrokePatch | null): boolean {
  if (!a || !b) return false;
  return (
    sameColor(a.color, b.color) &&
    round2(a.width ?? 0) === round2(b.width ?? 0) &&
    (a.compound ?? "single") === (b.compound ?? "single") &&
    sameColor(a.line_gradient?.to, b.line_gradient?.to) &&
    a.line_gradient?.angle === b.line_gradient?.angle &&
    (a.line_cap ?? "round") === (b.line_cap ?? "round") &&
    (a.begin_arrow_scale ?? a.arrow_scale ?? 1) === (b.begin_arrow_scale ?? b.arrow_scale ?? 1) &&
    (a.corner_radius ?? 0) === (b.corner_radius ?? 0) &&
    !!a.sketch === !!b.sketch &&
    (a.end_arrow_scale ?? a.arrow_scale ?? 1) === (b.end_arrow_scale ?? b.arrow_scale ?? 1) &&
    (a.dash ?? "solid") === (b.dash ?? "solid") &&
    toOpacityPercent(a.opacity ?? 1) === toOpacityPercent(b.opacity ?? 1)
  );
}

/**
 * 选中元素当前套的是哪一套快速样式：填充、线条、文字色（图形 / 文本框）都对上才算。
 * 连接线只比线条与箭头（它没有填充面，标注没有就不比文字色）。对不上任何一套返回 null。
 */
export function matchQuickStyle(
  presets: readonly QuickStyle[],
  item: RenderItem | null,
): QuickStyle | null {
  if (!item) return null;
  const connector = item.kind === "connector";
  const textColor = item.text[0]?.style.color;
  const arrow = (value: Arrowhead | null | undefined) => value ?? "none";
  return (
    presets.find((preset) => {
      const arrowsMatch =
        !connector ||
        (preset.begin_arrow != null &&
          preset.end_arrow != null &&
          arrow(item.begin_arrow) === preset.begin_arrow &&
          arrow(item.end_arrow) === preset.end_arrow);
      const textMatches = !textColor || connector || sameColor(preset.text, textColor);
      return (
        sameFill(preset.fill, fillOf(item)) &&
        sameStroke(strokePatchOf(preset.stroke), strokeOf(item)) &&
        arrowsMatch &&
        textMatches
      );
    }) ?? null
  );
}

/** 线型 → SVG `stroke-dasharray`（与引擎同一张表：段长与间隔都是线宽的倍数）；实线返回 null。 */
export function dashArray(dash: DashStyle | null | undefined, width: number): string | null {
  const pattern: Record<DashStyle, readonly number[]> = {
    solid: [],
    dash: [4, 3],
    dot: [1, 3],
    dash_dot: [4, 3, 1, 3],
    long_dash: [8, 3],
    dash_dot_dot: [4, 3, 1, 3, 1, 3],
  };
  const segments = pattern[dash ?? "solid"];
  const scale = Math.max(width, 0.01);
  return segments.length === 0
    ? null
    : segments.map((segment) => String(round2(segment * scale))).join(" ");
}

/** 改填充的透明度（收到 0–1），其余不变。 */
export function fillWithOpacity(fill: Fill, opacity: number): Fill {
  return { ...fill, opacity: Math.min(1, Math.max(0, opacity)) };
}

/**
 * 在现有线条上改几个字段，补成整套（四个字段都有值）：弹层里只改线型时，「上次使用的线条」
 * 记下的也是改完的整套，分离按钮的主体一键套用的就是它。
 */
export function mergeStroke(current: StrokePatch | null, patch: Partial<StrokePatch>): StrokePatch {
  const base: StrokePatch = {
    color: current?.color ?? null,
    width: current?.width ?? null,
    dash: current?.dash ?? null,
    ...(current?.opacity === undefined ? {} : { opacity: current.opacity }),
  };
  // 字段级补丁里的 null 与「没给」都是「不改」
  const pick = <T>(next: T | null | undefined, kept: T | null): T | null =>
    next === undefined || next === null ? kept : next;
  return {
    color: pick(patch.color, base.color),
    width: pick(patch.width, base.width),
    dash: pick(patch.dash, base.dash),
    opacity: patch.opacity ?? base.opacity ?? 1,
    ...lineEnds({
      ...current,
      ...patch,
      ...(patch.arrow_scale === undefined ? {} : {
        begin_arrow_scale: patch.begin_arrow_scale,
        end_arrow_scale: patch.end_arrow_scale,
      }),
      line_gradient: patch.clear_line_gradient
        ? undefined
        : (patch.line_gradient ?? (current?.line_gradient && {
            angle: patch.line_gradient_angle ?? current.line_gradient.angle,
            to: patch.line_gradient_to ?? current.line_gradient.to,
          })),
    }),
  };
}

/**
 * 排列类操作的快捷键：`mod` 是 Cmd / Ctrl。功能区菜单的提示与编辑器的键盘处理共用这一张表。
 * 都不与已有的快捷键（删除、撤销重做、全选、剪切复制粘贴、组合、方向键微调、进入编辑、Esc）冲突。
 */
export const SHORTCUTS = {
  bringToFront: { key: "]", mod: true, shift: true },
  sendToBack: { key: "[", mod: true, shift: true },
  bringForward: { key: "]", mod: true },
  sendBackward: { key: "[", mod: true },
  toggleLock: { key: "l", mod: true },
  rotateClockwise: { key: "r", mod: true },
  rotateCounterClockwise: { key: "r", mod: true, shift: true },
  alignLeft: { key: "ArrowLeft", mod: true, shift: true },
  alignRight: { key: "ArrowRight", mod: true, shift: true },
  alignTop: { key: "ArrowUp", mod: true, shift: true },
  alignBottom: { key: "ArrowDown", mod: true, shift: true },
  alignCenterH: { key: "c", mod: true, shift: true },
  alignMiddle: { key: "m", mod: true, shift: true },
  distributeH: { key: "d", mod: true, shift: true },
  flipHorizontal: { key: "h", mod: true, shift: true },
  flipVertical: { key: "v", mod: true, shift: true },
} as const;

export type ShortcutId = keyof typeof SHORTCUTS;

/** 一次按键的修饰键与主键（与共用机制里的判据同形）。 */
export type ShortcutEvent = ShortcutKeyState & { altKey: boolean };

/** 这次按键是不是 `id` 对应的快捷键（修饰键必须正好一致：多按了 Shift 就不是它）。 */
export function matchesShortcut(event: ShortcutEvent, id: ShortcutId): boolean {
  // Shift 会把方括号键的 key 变成 { 或 }。保留修饰键本身，避免把置顶误判为上移一层。
  if (event.shiftKey && (event.key === "{" || event.key === "}")) {
    const { metaKey, ctrlKey, shiftKey } = event;
    const key = event.key === "{" ? "[" : "]";
    return matchesSpec({ key, metaKey, ctrlKey, shiftKey }, SHORTCUTS[id], true);
  }
  return matchesSpec(event, SHORTCUTS[id], true);
}

/** 快捷键的提示文字（机制与编辑器快捷键共用：Mac 用符号，其余平台写 Ctrl / Shift）。 */
export function shortcutLabel(id: ShortcutId, mac: boolean): string {
  return formatSpec(SHORTCUTS[id], mac);
}

/** 任何对象。 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const FILL_KINDS: readonly string[] = ["none", "solid", "gradient", "pattern", "texture"];
const TILE_STYLES: readonly string[] = [
  "diagonal",
  "reverse_diagonal",
  "cross_hatch",
  "horizontal",
  "vertical",
  "grid",
  "dots",
  "brick",
  "weave",
  "basket",
  "linen",
  "grain",
  "wave",
  "honeycomb",
  "scales",
  "zigzag",
];
const SHADOW_KINDS: readonly string[] = ["outer", "inner", "perspective"];
const DASH_STYLES: readonly string[] = [
  "solid",
  "dash",
  "dot",
  "dash_dot",
  "long_dash",
  "dash_dot_dot",
];
const finite = (value: unknown, fallback: number) =>
  typeof value === "number" && Number.isFinite(value) ? value : fallback;

/** 读回一份填充：类型不认、渐变缺终止色、图案 / 纹理缺背景色都按「没用过」算。 */
function readFill(value: unknown): Fill | null {
  if (!isRecord(value) || typeof value.kind !== "string") return null;
  if (!FILL_KINDS.includes(value.kind)) return null;
  const color = typeof value.color === "string" && value.color ? value.color : null;
  if (value.kind !== "none" && color === null) return null;
  const raw = value.gradient;
  const gradient =
    value.kind === "gradient" && isRecord(raw) && typeof raw.to === "string"
      ? { to: raw.to, angle: finite(raw.angle, 0) }
      : null;
  if (value.kind === "gradient" && gradient === null) return null;
  const rawTile = value.tile;
  const tile =
    (value.kind === "pattern" || value.kind === "texture") &&
    isRecord(rawTile) &&
    typeof rawTile.background === "string" &&
    rawTile.background &&
    typeof rawTile.style === "string" &&
    TILE_STYLES.includes(rawTile.style)
      ? { style: rawTile.style as TileStyle, background: rawTile.background }
      : undefined;
  if ((value.kind === "pattern" || value.kind === "texture") && tile === undefined) return null;
  return {
    kind: value.kind as FillKind,
    color,
    opacity: Math.min(1, Math.max(0, finite(value.opacity, 1))),
    gradient,
    tile,
  };
}

function readArrowScale(value: unknown) {
  return typeof value === "number" && value >= 0.5 && value <= 3 ? value : undefined;
}

/** 读回一份线条：颜色与粗细缺一不可。 */
function readStroke(value: unknown): StrokePatch | null {
  if (!isRecord(value) || typeof value.color !== "string") return null;
  if (typeof value.width !== "number" || !Number.isFinite(value.width)) return null;
  const dash =
    typeof value.dash === "string" && DASH_STYLES.includes(value.dash) ? value.dash : "solid";
  return {
    color: value.color,
    width: value.width,
    dash: dash as DashStyle,
    ...lineEnds({
      line_cap: LINE_CAPS.find((v) => v === value.line_cap),
      arrow_scale: readArrowScale(value.arrow_scale),
      begin_arrow_scale: readArrowScale(value.begin_arrow_scale),
      end_arrow_scale: readArrowScale(value.end_arrow_scale),
      corner_radius: typeof value.corner_radius === "number" ? value.corner_radius : undefined,
      sketch: value.sketch === true ? true : undefined,
      compound: COMPOUND_LINES.find((v) => v === value.compound),
      line_gradient:
        isRecord(value.line_gradient) &&
        typeof value.line_gradient.to === "string" &&
        /^#[0-9a-f]{6}$/i.test(value.line_gradient.to)
          ? { to: value.line_gradient.to, angle: finite(value.line_gradient.angle, 0) }
          : undefined,
    }),
    opacity: Math.min(1, Math.max(0, finite(value.opacity, 1))),
  };
}

/** 读回一份阴影：去掉阴影，或者五个数都齐的自定义阴影（种类字段有就带上，没有按向外投影）。 */
function readShadow(value: unknown): ShadowPatch | null {
  if (!isRecord(value)) return null;
  if (value.kind === "none") return { kind: "none" };
  if (value.kind !== "set") return null;
  const numbers = [value.opacity, value.blur, value.offset_x, value.offset_y];
  if (typeof value.color !== "string" || numbers.some((n) => typeof n !== "number")) return null;
  const stored =
    typeof value.shadow_kind === "string" && SHADOW_KINDS.includes(value.shadow_kind)
      ? (value.shadow_kind as ShadowKind)
      : null;
  return {
    kind: "set",
    color: value.color,
    opacity: finite(value.opacity, 1),
    blur: finite(value.blur, 0),
    ...(typeof value.size === "number" ? {size:finite(value.size,100)} : {}),
    offset_x: finite(value.offset_x, 0),
    offset_y: finite(value.offset_y, 0),
    // 种类是向后加的字段：存的值里没有（或不认）就不带——后端按向外投影补默认，
    // 也保证不涉及它的请求与从前一字不差
    ...(stored ? { shadow_kind: stored } : {}),
  };
}

/** 套用得了的一整套值（三项都不为 null）。 */
export interface AppliedStyle {
  fill: Fill;
  stroke: StrokePatch;
  shadow: ShadowPatch;
}

/** 分离按钮主体一键套用的值：上次用过的；没用过的那一项取当前主题的第一个填充色 / 线条色 / 第一个阴影预置。 */
export function lastUsedOrTheme(
  lastUsed: LastUsedStyle,
  themeFills: readonly string[],
  themeLine: string,
): AppliedStyle {
  return {
    fill: lastUsed.fill ?? solidFill(themeFills[0] ?? ""),
    stroke: lastUsed.stroke ?? {
      color: themeLine,
      width: LINE_WIDTHS[1],
      dash: "solid",
      opacity: 1,
    },
    shadow: lastUsed.shadow ?? shadowPresetPatch(SHADOW_PRESETS[0].id),
  };
}

/**
 * 从本地存储读回「上次使用的值」：存坏了、字段不对的那一项按「没用过」算（null），
 * 分离按钮的主体就退回当前主题的默认值。
 */
export function parseLastUsedStyle(raw: unknown): LastUsedStyle {
  if (!isRecord(raw)) return { fill: null, stroke: null, shadow: null };
  return {
    fill: readFill(raw.fill),
    stroke: readStroke(raw.stroke),
    shadow: readShadow(raw.shadow),
  };
}
