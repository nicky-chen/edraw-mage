import type { Bounds } from "@/lib/types/bindings/Bounds";

/** 页面尺寸（pt）。 */
export interface PageSize {
  width: number;
  height: number;
}

/** 默认页面尺寸（pt）：A4 横向，与 Rust 引擎的 `PageSize::A4_LANDSCAPE` 一致。
 *  实际尺寸以场景里的 `page` 为准（页面可以改大小），这里只在场景还没到时垫底。 */
export const PAGE: PageSize = { width: 842, height: 595 };

/** 标尺刻度（pt）：细刻度 10，粗刻度 50，数字每 100。 */
export const RULER = { minor: 10, major: 50, label: 100 } as const;

/** 页面四周至少留出的工作区留白（pt）。 */
const VIEWPORT_MARGIN = { x: 150, y: 130 } as const;

/** 可视区四周让开的屏幕像素（滚动条、面板边缘）。 */
const VISIBLE_INSET_PX = 16;

/** 让整页带留白放进视口的缩放，限制在 10%–400%。 */
export function fitZoom(viewportWidth: number, viewportHeight: number, page: PageSize): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return 1;
  const zoom = Math.min(
    (viewportWidth - VIEWPORT_MARGIN.x) / page.width,
    (viewportHeight - VIEWPORT_MARGIN.y) / page.height,
  );
  return Math.min(4, Math.max(0.1, zoom));
}

/** 页面在视口里的左上角（页面居中）。 */
export function pageOrigin(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
) {
  return {
    x: (viewportWidth - page.width * zoom) / 2,
    y: (viewportHeight - page.height * zoom) / 2,
  };
}

/**
 * 画布当前看得见的范围（页面坐标）：页面居中在视口里，所以左上角是「原点减去页面偏移」再除以缩放。
 * 四周让开一点屏幕像素。插入符号时按它定落点——新图形一定出现在看得见的地方。
 */
export function visibleRect(
  viewportWidth: number,
  viewportHeight: number,
  zoom: number,
  page: PageSize,
): Bounds {
  const origin = pageOrigin(viewportWidth, viewportHeight, zoom, page);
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
): Bounds {
  const visible = visibleRect(viewportWidth, viewportHeight, zoom, page);
  const onPage: Bounds = {
    min_x: Math.max(visible.min_x, 0),
    min_y: Math.max(visible.min_y, 0),
    max_x: Math.min(visible.max_x, page.width),
    max_y: Math.min(visible.max_y, page.height),
  };
  const fits =
    onPage.max_x - onPage.min_x >= width && onPage.max_y - onPage.min_y >= height;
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
