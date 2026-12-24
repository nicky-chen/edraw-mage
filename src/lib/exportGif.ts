import { applyPalette, GIFEncoder, quantize } from "gifenc";
import { exportFlowSvg } from "./ipc";
import {
  createFileSink,
  ExportError,
  fileStem,
  inlineAssetImages,
  rasterCanvas,
  svgPageSize,
  type ExportContext,
} from "./export";

// 固定调色板并复用底图，避免量化抖动、动态图片和前一帧的亮点残留。
export async function exportGif(
  context: ExportContext,
  scale: 1 | 2,
  loop: boolean,
  signal: AbortSignal,
  progress: (index: number, count: number) => void,
) {
  signal.throwIfAborted();
  const source = new TextDecoder().decode(await exportFlowSvg());
  signal.throwIfAborted();
  const svg = new DOMParser().parseFromString(source, "image/svg+xml").documentElement;
  if (svg.localName !== "svg") throw new ExportError("rasterize");
  const defs = svg.querySelector("defs[data-flow-frames]");
  if (!defs || !defs.children.length) throw new ExportError("noFlow");
  const frames = Array.from(defs.children);
  defs.remove();
  const size = svgPageSize(svg.outerHTML);
  if (
    size.width * size.height * scale * scale > 4_000_000 ||
    Math.max(size.width, size.height) * scale > 8192
  )
    throw new ExportError("gifLimit");
  const base = await inlineAssetImages(svg.outerHTML);
  if (base.includes('href="asset:')) throw new ExportError("rasterize");
  signal.throwIfAborted();
  const background = await rasterCanvas(base, scale);
  const { width, height } = background;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new ExportError("rasterize");
  const encoder = GIFEncoder();
  const overlay = svg.cloneNode(false) as Element;
  const primary = getComputedStyle(document.documentElement).getPropertyValue("--primary").trim();
  overlay.setAttribute("color", "hsl(" + primary + ")");
  let palette: number[][] | undefined;
  for (const [i, frame] of frames.entries()) {
    signal.throwIfAborted();
    progress(i + 1, frames.length);
    overlay.replaceChildren(frame);
    const layer = await rasterCanvas(overlay.outerHTML, scale);
    signal.throwIfAborted();
    ctx.clearRect(0, 0, width, height);
    ctx.drawImage(background, 0, 0);
    ctx.drawImage(layer, 0, 0);
    layer.width = 0;
    const pixels = ctx.getImageData(0, 0, width, height).data;
    palette ??= quantize(pixels, 256, { format: "rgb444" });
    encoder.writeFrame(applyPalette(pixels, palette), width, height, {
      palette: i === 0 ? palette : undefined,
      delay: 1600 / frames.length,
      repeat: loop ? 0 : -1,
    });
    // 让取消、关闭和进度绘制有机会执行，最后一帧也一样。
    await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  }
  signal.throwIfAborted();
  encoder.finish();
  return createFileSink(context.labels).open({
    stem: fileStem(context.title, context.labels.untitled),
    extension: "gif",
    number: null,
    data: encoder.bytes(),
  });
}
