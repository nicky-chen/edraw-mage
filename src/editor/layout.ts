/** 页面默认尺寸（pt）：A4 横向，与 Rust 引擎的 `PageSize::A4_LANDSCAPE` 一致。 */
export const PAGE = { width: 842, height: 595 } as const;

/** 标尺刻度（pt）：细刻度 10，粗刻度 50，数字每 100。 */
export const RULER = { minor: 10, major: 50, label: 100 } as const;

/** 页面四周至少留出的工作区留白（pt）。 */
const VIEWPORT_MARGIN = { x: 150, y: 130 } as const;

/** 让整页带留白放进视口的缩放，限制在 10%–400%。 */
export function fitZoom(viewportWidth: number, viewportHeight: number): number {
  if (viewportWidth <= 0 || viewportHeight <= 0) return 1;
  const zoom = Math.min(
    (viewportWidth - VIEWPORT_MARGIN.x) / PAGE.width,
    (viewportHeight - VIEWPORT_MARGIN.y) / PAGE.height,
  );
  return Math.min(4, Math.max(0.1, zoom));
}

/** 页面在视口里的左上角（页面居中）。 */
export function pageOrigin(viewportWidth: number, viewportHeight: number, zoom: number) {
  return {
    x: (viewportWidth - PAGE.width * zoom) / 2,
    y: (viewportHeight - PAGE.height * zoom) / 2,
  };
}

/** 生成 [from, to] 内 step 间隔的刻度位置（页面坐标，原点在页面左上角，向外为负）。 */
export function rulerTicks(viewportSize: number, origin: number, zoom: number, step: number) {
  const ticks: number[] = [];
  const first = Math.ceil(-origin / (step * zoom));
  const last = Math.floor((viewportSize - origin) / (step * zoom));
  for (let i = first; i <= last; i++) ticks.push(i * step);
  return ticks;
}
