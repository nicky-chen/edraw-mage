import type { ViewSettings } from "@/lib/editorActions";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { Bounds } from "@/lib/types/bindings/Bounds";

/** 库中符号以指针为中心。空位偏移交给插入和预览共用的引擎函数。 */
export function symbolAtPointer(x: number, y: number, size?: PageSize) {
  const { width, height } = size ?? { width: 120, height: 80 };
  return { x: Math.round(x - width / 2), y: Math.round(y - height / 2), width, height };
}

/** 悬停胶点的热区半径为 10 屏幕像素，中心至少留出 8 像素用于直接点选。 */
export function roomForHoverPorts(item: PageSize, zoom: number): boolean {
  return Math.min(item.width, item.height) * zoom >= 28;
}

/** 页面尺寸（pt）。 */
export interface PageSize {
  width: number;
  height: number;
}

/** 默认页面尺寸（pt）：A4 横向，与 Rust 引擎的 `PageSize::A4_LANDSCAPE` 一致。
 *  实际尺寸以场景里的 `page` 为准（页面可以改大小），这里只在场景还没到时垫底。 */
export const PAGE: PageSize = { width: 842, height: 595 };

// ---- 标尺：单位与自适应刻度 ----

import type { RulerUnit } from "@/lib/rulerUnits";

export { RULER_UNITS, readRulerUnit, writeRulerUnit, type RulerUnit } from "@/lib/rulerUnits";

import {UNIT_PT} from "@/lib/rulerUnits";
export {toRulerUnit,fromRulerUnit} from "@/lib/rulerUnits";

/** 相邻细刻度在屏幕上至少这么多像素（再密就糊成一片）。 */
export const RULER_MIN_MINOR_PX = 6;
/** 相邻两个数字在屏幕上至少这么多像素（三位数的数字约 20 像素宽，再密就叠在一起）。 */
export const RULER_MIN_LABEL_PX = 36;

export interface RulerScale {
  /** 细刻度的间隔（单位）。 */
  minor: number;
  /** 粗刻度的间隔（单位）：细刻度里隔几个画长一点。 */
  major: number;
  /** 标数字的间隔（单位）：取 1 / 2 / 5 × 10ⁿ。 */
  label: number;
}

/** 「1 / 2 / 5 × 10ⁿ」里不小于 `min` 的最小一个。 */
function niceStep(min: number): number {
  const power = 10 ** Math.floor(Math.log10(min));
  for (const mantissa of [1, 2, 5, 10]) {
    if (mantissa * power >= min * (1 - 1e-9)) return mantissa * power;
  }
  return power;
}

/** 「1 / 2 / 5 × 10ⁿ」形式的步长的尾数（1 / 2 / 5）。 */
function mantissaOf(step: number): number {
  return Math.round(step / 10 ** Math.floor(Math.log10(step) + 1e-9));
}

/** 每个数字对应一条长线。公制按毫米分格，让毫米与厘米只改变读数。 */
export function rulerScale(unit: RulerUnit, zoom: number): RulerScale {
  const label = niceStep(RULER_MIN_LABEL_PX / (UNIT_PT[unit] * zoom));
  const mm = unit === "cm" ? label * 10 : label;
  const divisions = mantissaOf(label) === 2 ? 4 : mantissaOf(label) === 5 && mm > 5 ? 5 : 2;
  return { minor: label / divisions, major: label, label };
}

/** 显示用的网格周期。自动跟随标尺，手动按横纵两组间距和细分绘制。 */
export function gridSpacing(view: ViewSettings, unit: RulerUnit, zoom: number, scale: number) {
  if (view.gridAuto) {
    const step = rulerScale(unit, zoom / scale).minor * UNIT_PT[unit] / scale;
    return { x: step, y: step };
  }
  const { horizontal, vertical, rows, columns } = view.gridNumbers;
  return {
    x: horizontal * UNIT_PT.cm / columns / scale,
    y: vertical * UNIT_PT.cm / rows / scale,
  };
}

/** 四边参考线，与引擎的 arrangement_page_bounds 共用视图中的毫米值。纸面很小时不生成负尺寸矩形。 */
export function marginGuide(page: PageSize, values: ViewSettings["gridNumbers"]) {
  return {
    x: values.left * UNIT_PT.mm,
    y: values.top * UNIT_PT.mm,
    width: Math.max(0, page.width - (values.left + values.right) * UNIT_PT.mm),
    height: Math.max(0, page.height - (values.top + values.bottom) * UNIT_PT.mm),
  };
}

/** 标尺上的数字：去掉浮点噪声（步长 0.1 的第 3 格是 0.30000000000000004），最多留 4 位小数。 */
export function rulerLabel(value: number): string {
  return String(Number(value.toFixed(4)));
}

/** 适配时两侧工作区的总留白（屏幕 px）。 */
const VIEWPORT_MARGIN = { x: 52, y: 64 } as const;

/** 可视区四周让开的屏幕像素（滚动条、面板边缘）。 */
const VISIBLE_INSET_PX = 16;

/** 纸面 100% 时每磅占用的 CSS 像素。设备像素比只由栅格渲染器处理。 */
export const ACTUAL_SIZE = 96 / 72;

/** 界面倍率转画布比例（px/pt）。手势、命中、标尺和引擎均使用画布比例。 */
export function canvasZoom(ratio: number): number {
  return clampZoom(ratio) * ACTUAL_SIZE;
}

/** 缩放范围：10%–400%。 */
export const ZOOM_LIMITS = { min: 0.1, max: 4 } as const;

/** 把缩放限制在范围内；不是有限数就回到 100%。 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, zoom));
}

/** 按状态栏显示的整数百分比增减，不影响滚轮的连续缩放。 */
const ZOOM_STEP_PERCENT = 5;

export function zoomOut(zoom: number): number {
  return clampZoom((Math.round(zoom * 100) - ZOOM_STEP_PERCENT) / 100);
}

export function zoomIn(zoom: number): number {
  return clampZoom((Math.round(zoom * 100) + ZOOM_STEP_PERCENT) / 100);
}

function pageMarginX(width:number){
  return Math.min(VIEWPORT_MARGIN.x,Math.max(24,24+(width-250)*(VIEWPORT_MARGIN.x-24)/150));
}

/** 让整页带留白放进视口的缩放。 */
export function fitZoom(viewportWidth: number, viewportHeight: number, page: PageSize): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return ACTUAL_SIZE;
  return canvasZoom(
    Math.min(
      (viewportWidth - pageMarginX(viewportWidth)) / page.width,
      (viewportHeight - VIEWPORT_MARGIN.y) / page.height,
    ) / ACTUAL_SIZE,
  );
}

/** 让页面宽度带左右留白放进视口的缩放（页面高度可能超出视口）。 */
export function fitWidthZoom(
  viewportWidth: number,
  viewportHeight: number,
  page: PageSize,
): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return ACTUAL_SIZE;
  return canvasZoom((viewportWidth - pageMarginX(viewportWidth)) / page.width / ACTUAL_SIZE);
}

/** 视口里的一个点（屏幕 px）。 */
export interface ViewportPoint {
  x: number;
  y: number;
}

/** 页面在视口里的左上角（页面居中、没有平移时）。 */
export function pageOrigin(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
): ViewportPoint {
  return {
    x: (viewportWidth - page.width * zoom) / 2,
    y: (viewportHeight - page.height * zoom) / 2,
  };
}

/** 平移偏移（px，向右 / 向下为正）：相对「页面居中」的位置。 */
export type Pan = ViewportPoint;

/** 扩页会改变居中位置，左上扩页还会平移页面内容。这两项都从视口抵消。 */
export function expansionPan(
  before: Pick<PageSummary, "width" | "height" | "expansion_offset">,
  after: Pick<PageSummary, "width" | "height" | "expansion_offset">,
  zoom: number,
  pan: Pan,
): Pan {
  const shift = (axis: "x" | "y") =>
    (after.expansion_offset?.[axis] ?? 0) - (before.expansion_offset?.[axis] ?? 0);
  return {
    x: pan.x + (shift("x") - (after.width - before.width) / 2) * zoom,
    y: pan.y + (shift("y") - (after.height - before.height) / 2) * zoom,
  };
}

/** 一份文档的视口（缩放 + 平移）：外壳按文档记住，切走再切回来照旧。 */
export interface DocView {
  zoom: number;
  pan: Pan;
}

/** 页面外还能滚出来的工作区（px）：画在页面边缘附近的内容也能滚进视野。 */
export const PAN_OVERSCROLL = 240;

/** 平移后页面左上角允许出现的范围（相对居中位置，正负各 `reach`）。 */
function panReach(viewportSize: number, pageSizePx: number) {
  // 页面比视口大：先能把它滚完（多出来的那一半），再各多滚一段工作区
  return Math.max(0, (pageSizePx - viewportSize) / 2) + PAN_OVERSCROLL;
}

export interface PagePlacement {
  /** 居中时的页面左上角。 */
  home: ViewportPoint;
  /** 平移（并限制在能滚到的范围内）之后的页面左上角。 */
  origin: ViewportPoint;
  /** 左上角相对居中位置最多能偏移多少。 */
  reach: ViewportPoint;
}

/** 页面左上角在视口里的位置：居中位置减去平移偏移，再限制在能滚到的范围内。 */
export function pagePlacement(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
  pan: Pan,
): PagePlacement {
  const home = pageOrigin(viewportWidth, viewportHeight, zoom, page);
  const reach = {
    x: panReach(viewportWidth, page.width * zoom),
    y: panReach(viewportHeight, page.height * zoom),
  };
  const within = (value: number, limit: number) => Math.min(limit, Math.max(-limit, value));
  return {
    home,
    reach,
    origin: { x: home.x - within(pan.x, reach.x), y: home.y - within(pan.y, reach.y) },
  };
}

/**
 * 缩放到 `next` 并保持 `anchor`（视口 px）处的文档点不动时，该用的平移偏移。
 * 缩放按钮以视口中心为锚点；滚轮 / 触控板缩放以指针位置为锚点。
 */
export function zoomedPan(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  next: number,
  page: PageSize,
  pan: Pan,
  anchor: ViewportPoint,
): Pan {
  const now = pagePlacement(viewportWidth, viewportHeight, zoom, page, pan).origin;
  const home = pageOrigin(viewportWidth, viewportHeight, next, page);
  return {
    x: home.x - (anchor.x - ((anchor.x - now.x) / zoom) * next),
    y: home.y - (anchor.y - ((anchor.y - now.y) / zoom) * next),
  };
}

/** 视口里当前看得见的范围（页面坐标）：不加任何让边，就是视口本身。页面导航器照它画视口框。 */
export function viewportRect(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  origin: ViewportPoint,
): Bounds {
  return {
    min_x: -origin.x / zoom,
    min_y: -origin.y / zoom,
    max_x: (viewportWidth - origin.x) / zoom,
    max_y: (viewportHeight - origin.y) / zoom,
  };
}

/**
 * 把一个范围按比例装进 `width × height` 的框（居中，四周至少留 `inset`）：
 * 返回缩放与内容在框里的左上角。页面导航器按它把指针位置换回页面坐标。
 */
export function fitBounds(
  bounds: Bounds,
  width: number,
  height: number,
  inset = 0,
): { scale: number; left: number; top: number } {
  const boundsWidth = bounds.max_x - bounds.min_x;
  const boundsHeight = bounds.max_y - bounds.min_y;
  const scale = Math.min(
    (width - 2 * inset) / Math.max(boundsWidth, 1e-6),
    (height - 2 * inset) / Math.max(boundsHeight, 1e-6),
  );
  return {
    scale,
    left: inset + (width - 2 * inset - boundsWidth * scale) / 2,
    top: inset + (height - 2 * inset - boundsHeight * scale) / 2,
  };
}

/** 仅换算引擎给出的包围盒。窄窗仍给浮动工具条留出上下边距。 */
export function framedView(bounds: Bounds, viewport: PageSize, page: PageSize, maxZoom = canvasZoom(2)): DocView {
  const inset = Math.min(36, viewport.width / 6, viewport.height / 6);
  const vertical = Math.min(96, viewport.height / 4);
  const fit = fitBounds(bounds, viewport.width, viewport.height - 2 * (vertical - inset), inset);
  const zoom = Math.min(maxZoom, canvasZoom(fit.scale / ACTUAL_SIZE));
  return {
    zoom,
    pan: panCenteredAt(viewport.width, viewport.height, zoom, page, {
      x: (bounds.min_x + bounds.max_x) / 2,
      y: (bounds.min_y + bounds.max_y) / 2,
    }),
  };
}

/** 只在插入结果被裁切时调整视口，不放大已可见的小图。 */
export function revealTemplateView(
  bounds: Bounds,
  viewport: PageSize,
  page: PageSize,
  { zoom, pan }: DocView,
): DocView | null {
  if (!viewport.width || !viewport.height) return null;
  const { origin } = pagePlacement(viewport.width, viewport.height, zoom, page, pan);
  const area = visibleRect(viewport.width, viewport.height, zoom, page, origin);
  if (bounds.min_x >= area.min_x && bounds.max_x <= area.max_x &&
      bounds.min_y >= area.min_y && bounds.max_y <= area.max_y) return null;
  return framedView(bounds, viewport, page, zoom);
}

/** 视口中心落在页面坐标 `center` 上时的平移偏移（能不能滚到那里由 `pagePlacement` 限制）。 */
export function panCenteredAt(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
  center: ViewportPoint,
): Pan {
  const home = pageOrigin(viewportWidth, viewportHeight, zoom, page);
  return {
    x: home.x - viewportWidth / 2 + center.x * zoom,
    y: home.y - viewportHeight / 2 + center.y * zoom,
  };
}

/**
 * 页面导航器里画的世界范围（页面坐标）：页面加上视口能滚到的全部位置——平移到头时视口也不会出这个框。
 * 视口比页面大时（缩小看整页）范围跟着视口走，页面在框里只占中间一块。
 */
export function navigatorWorld(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
  pan: Pan,
): Bounds {
  const { home, reach } = pagePlacement(viewportWidth, viewportHeight, zoom, page, pan);
  return {
    min_x: Math.min(0, -(home.x + reach.x) / zoom),
    min_y: Math.min(0, -(home.y + reach.y) / zoom),
    max_x: Math.max(page.width, (viewportWidth - home.x + reach.x) / zoom),
    max_y: Math.max(page.height, (viewportHeight - home.y + reach.y) / zoom),
  };
}

/**
 * 画布当前看得见的范围（页面坐标）：左上角是「原点减去页面偏移」再除以缩放。
 * 四周让开一点屏幕像素。插入符号时按它定落点——新图形一定出现在看得见的地方。
 */
export function visibleRect(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
  origin: ViewportPoint = pageOrigin(viewportWidth, viewportHeight, zoom, page),
): Bounds {
  const inset = VISIBLE_INSET_PX / zoom;
  return {
    min_x: -origin.x / zoom + inset,
    min_y: -origin.y / zoom + inset,
    max_x: (viewportWidth - origin.x) / zoom - inset,
    max_y: (viewportHeight - origin.y) / zoom - inset,
  };
}

/**
 * 插入符号时找空位的范围：优先用「页面 ∩ 可视区」——新图形既留在页面上、也看得见。
 * 页面露在视口里的那部分放不下这个尺寸（比如放大到了页面边缘、页面本身很小）就只用可视区。
 */
export function insertArea(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
  width: number,
  height: number,
  origin?: ViewportPoint,
): Bounds {
  const visible = visibleRect(viewportWidth, viewportHeight, zoom, page, origin);
  const onPage: Bounds = {
    min_x: Math.max(visible.min_x, 0),
    min_y: Math.max(visible.min_y, 0),
    max_x: Math.min(visible.max_x, page.width),
    max_y: Math.min(visible.max_y, page.height),
  };
  const fits = onPage.max_x - onPage.min_x >= width && onPage.max_y - onPage.min_y >= height;
  return fits ? onPage : visible;
}

/** 生成 [from, to] 内 step 间隔的刻度位置（页面坐标，原点在页面左上角，向外为负）。 */
export function rulerTicks(viewportSize: number, origin: number, zoom: number, step: number) {
  const ticks: number[] = [];
  const first = Math.ceil(-origin / (step * zoom));
  const last = Math.floor((viewportSize - origin) / (step * zoom));
  for (let i = first; i <= last; i++) ticks.push(i * step);
  return ticks;
}

/** 内容层的挂载窗口。每边预留至少一格屏幕像素，平移跨格才更新节点。 */
export function paintWindow(
  width: number,
  height: number,
  zoom: number,
  origin: ViewportPoint,
): Bounds | null {
  if (width <= 0 || height <= 0 || zoom <= 0) return null;
  const step = 128;
  const unit = step / zoom;
  return {
    min_x: (Math.floor(-origin.x / step) - 1) * unit,
    min_y: (Math.floor(-origin.y / step) - 1) * unit,
    max_x: (Math.ceil((width - origin.x) / step) + 1) * unit,
    max_y: (Math.ceil((height - origin.y) / step) + 1) * unit,
  };
}

/** 标题带随视口顶边移动，下一行接近时被本行下缘推出视口。 */
export function pinnedTitleY(viewport: Bounds, top: number, bottom: number, height: number) {
  if (top >= viewport.min_y || bottom <= viewport.min_y || height <= 0 || bottom - top <= height)
    return null;
  return Math.min(viewport.min_y, bottom - height);
}

/** 对齐、撤销及重做后仅滚动发生移动且已被裁切的轴，缩放与另一轴保持不变。 */
export function revealAlignedBounds(
  before: Bounds, after: Bounds, viewport: PageSize, page: PageSize, { zoom, pan }: DocView, inset: number,
): Pan {
  const { origin } = pagePlacement(viewport.width, viewport.height, zoom, page, pan);
  function shift(lo: number, hi: number, start: number, end: number, offset: number, extent: number) {
    if ((lo === start && hi === end) || extent <= 2 * inset) return 0;
    const left = offset + start * zoom - inset;
    const right = offset + end * zoom + inset - extent;
    // 超过视口宽高时取较近的一端，已跨过整个视口则保持不动。
    return Math.min(0, Math.max(left, right)) + Math.max(0, Math.min(left, right));
  }
  const x = shift(before.min_x, before.max_x, after.min_x, after.max_x, origin.x, viewport.width);
  const y = shift(before.min_y, before.max_y, after.min_y, after.max_y, origin.y, viewport.height);
  return x || y ? scrolledPan(viewport, zoom, page, pan, { x, y }) : pan;
}

export function scrolledPan(viewport: PageSize, zoom: number, page: PageSize, pan: Pan, delta: Pan): Pan {
  const {home,origin,reach} = pagePlacement(viewport.width,viewport.height,zoom,page,pan);
  const next = (axis:"x"|"y") => Math.max(-reach[axis],Math.min(reach[axis],home[axis]-origin[axis]+delta[axis]));
  return { x: next("x"), y: next("y") };
}

/** 滚轮每格都有确定的目标。反向小步应当立即响应，不必先消耗上次未走完的距离。 */
export function wheelTarget(current: Pan, target: Pan | undefined, delta: Pan): Pan {
  if (!target) return current;
  const base = (axis: keyof Pan) => {
    const remaining = target[axis] - current[axis];
    const step = delta[axis];
    return remaining * step < 0 && Math.abs(step) < Math.abs(remaining)
      ? current[axis]
      : target[axis];
  };
  return { x: base("x"), y: base("y") };
}

/** 以时间而非显示器刷新率推进，最后一帧准确落在目标位置。 */
export function wheelPosition(from: Pan, to: Pan, elapsed: number): Pan {
  if (elapsed >= 128) return to;
  const t = 1 - (1 - Math.max(0, elapsed) / 128) ** 2;
  return { x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t };
}

/** 浮栏只消费引擎下发的选区和绘制范围。候选位置均为视口 CSS 像素。 */
export function selectionToolbarPosition(
  bounds: Bounds,
  origin: ViewportPoint,
  zoom: number,
  viewport: PageSize,
  toolbar: PageSize,
  items: readonly { paint_bounds?: Bounds }[],
) {
  const left = origin.x + bounds.min_x * zoom;
  const right = origin.x + bounds.max_x * zoom;
  const top = origin.y + bounds.min_y * zoom;
  const bottom = origin.y + bounds.max_y * zoom;
  const gap = 4;
  if (right < 0 || left > viewport.width || bottom < 0 || top > viewport.height) return;
  const x = Math.max(gap, Math.min(viewport.width - gap - toolbar.width, (left + right - toolbar.width) / 2));
  const maxY = viewport.height - gap - toolbar.height;
  // 先试近处，再试同侧边缘，留出旋转、快速连接和插入手柄。
  const above = top - toolbar.height - 60;
  const below = bottom + 60;
  const choices = [above, below, ...(above >= gap ? [gap] : []), ...(below <= maxY ? [maxY] : [])];
  for (const y of choices) {
    if (y < gap || y > maxY) continue;
    const overlaps = items.some(({paint_bounds:b}) => b &&
      origin.x + b.max_x * zoom > x - gap && origin.x + b.min_x * zoom < x + toolbar.width + gap &&
      origin.y + b.max_y * zoom > y - gap && origin.y + b.min_y * zoom < y + toolbar.height + gap);
    if (!overlaps) return { x, y };
  }
}
