import type { CanvasRequest } from "@/lib/types/bindings/CanvasRequest";

/** 与 Rust 画布的单边和面积限制一致。 */
export function fitsSurface(width: number, height: number) {
  return width > 0 && height > 0 && width <= 4096 && height <= 4096 && width * height <= 8_388_608;
}

/** 视口外预绘一小圈，保留设备像素比例。大显示器优先保证视口本身。 */
export function paddedSurface(request: CanvasRequest, dpr: number) {
  const { width, height, left, top } = request;
  let pad = Math.min(Math.round(96 * dpr), Math.floor(Math.min(width, height) / 6));
  while (pad && !fitsSurface(width + pad * 2, height + pad * 2)) pad = Math.floor(pad / 2);
  return {
    ...request,
    surface: undefined,
    width: width + 2 * pad,
    height: height + 2 * pad,
    left: left + pad,
    top: top + pad,
  };
}

/** 仅在缓存以外显示边缘补画，避免同一段字绘制两次。坐标相对纸面。 */
export function exposedStrips(view: CanvasRequest, buffer: CanvasRequest) {
  const { left, top, width, height, scale } = view;
  const dx = left - buffer.left;
  const dy = top - buffer.top;
  const strips = [];
  const rect = (x: number, y: number, w: number, h: number) => ({
    x: (x - left) / scale,
    y: (y - top) / scale,
    width: w / scale,
    height: h / scale,
  });
  if (dx > 0) strips.push(rect(0, 0, dx, height));
  if (dy > 0) strips.push(rect(0, 0, width, dy));
  const right = dx + buffer.width,
    bottom = dy + buffer.height;
  if (right < width) strips.push(rect(right, 0, width - right, height));
  if (bottom < height) strips.push(rect(0, bottom, width, height - bottom));
  return strips;
}

export function putPixels(
  canvas: HTMLCanvasElement | null,
  pixels: Uint8Array,
  request: CanvasRequest,
) {
  const ctx = canvas?.getContext("2d");
  if (!ctx || pixels.byteLength !== request.width * request.height * 4) throw Error("RGBA");
  const data = new Uint8ClampedArray(
    pixels.buffer as ArrayBuffer,
    pixels.byteOffset,
    pixels.byteLength,
  );
  ctx.putImageData(new ImageData(data, request.width, request.height), 0, 0);
}

/** 迟到的缓冲只有在能减少当前视口的缺口时才值得换入。 */
export function coveredPixels(view: CanvasRequest, buffer: CanvasRequest) {
  const dx = view.left - buffer.left;
  const dy = view.top - buffer.top;
  const w = Math.min(view.width, dx + buffer.width) - Math.max(0, dx);
  const h = Math.min(view.height, dy + buffer.height) - Math.max(0, dy);
  return Math.max(0, w) * Math.max(0, h);
}
