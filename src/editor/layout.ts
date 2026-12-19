import type { Bounds } from "@/lib/types/bindings/Bounds";

/** 页面尺寸（pt）。 */
export interface PageSize {
  width: number;
  height: number;
}

/** 默认页面尺寸（pt）：A4 横向，与 Rust 引擎的 `PageSize::A4_LANDSCAPE` 一致。
 *  实际尺寸以场景里的 `page` 为准（页面可以改大小），这里只在场景还没到时垫底。 */
export const PAGE: PageSize = { width: 842, height: 595 };

/** 页边距（pt）：视图选项卡的「页边距」在页面四边内缩这么多画线。取参考软件的默认值。 */
export const PAGE_MARGIN = 37.7953;

/** 标尺刻度（pt）：细刻度 10，粗刻度 50，数字每 100。 */
export const RULER = { minor: 10, major: 50, label: 100 } as const;

/** 页面四周至少留出的工作区留白（pt）。 */
const VIEWPORT_MARGIN = { x: 150, y: 130 } as const;

/** 可视区四周让开的屏幕像素（滚动条、面板边缘）。 */
const VISIBLE_INSET_PX = 16;

/** 缩放范围：10%–400%。 */
export const ZOOM_LIMITS = { min: 0.1, max: 4 } as const;

/** 把缩放限制在范围内；不是有限数就回到 100%。 */
export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return 1;
  return Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, zoom));
}

/** 功能区 / 状态栏「缩小」「放大」一步的倍率：按比例走，在哪个档位上手感都一样。 */
const ZOOM_STEP = 1.2;

export function zoomOut(zoom: number): number {
  return clampZoom(zoom / ZOOM_STEP);
}

export function zoomIn(zoom: number): number {
  return clampZoom(zoom * ZOOM_STEP);
}

/** 让整页带留白放进视口的缩放。 */
export function fitZoom(viewportWidth: number, viewportHeight: number, page: PageSize): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return 1;
  return clampZoom(
    Math.min(
      (viewportWidth - VIEWPORT_MARGIN.x) / page.width,
      (viewportHeight - VIEWPORT_MARGIN.y) / page.height,
    ),
  );
}

/** 让页面宽度带左右留白放进视口的缩放（页面高度可能超出视口）。 */
export function fitWidthZoom(
  viewportWidth: number,
  viewportHeight: number,
  page: PageSize,
): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return 1;
  return clampZoom((viewportWidth - VIEWPORT_MARGIN.x) / page.width);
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
