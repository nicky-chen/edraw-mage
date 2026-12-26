import {
  createFileSink,
  fileStem,
  inlineAssetImages,
  rasterizePage,
  svgPageSize,
  type ExportLabels,
} from "./export";
import { exportSvg } from "./ipc";
import type { SlideshowSummary } from "./types/bindings/SlideshowSummary";

function imageData(bytes: Uint8Array<ArrayBuffer>) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(new Blob([bytes], { type: "image/png" }));
  });
}

/** 由 Rust 生成每页的 SVG，按放映框截取，再交给离线 PPTX 写入器。 */
export async function exportSlides(
  plan: SlideshowSummary,
  wide: boolean,
  title: string,
  labels: ExportLabels,
  signal?: AbortSignal,
  progress?: (index: number) => void,
  options?: { standard?: boolean; omitBackground?: boolean; percent?: number },
) {
  const { default: PptxGenJS } = await import("pptxgenjs");
  const ppt = new PptxGenJS();
  const width = options?.standard ? 12 : wide ? 16 : 15;
  const height = options?.standard || wide ? 9 : 10;
  ppt.defineLayout({ name: "slides", width, height });
  ppt.layout = "slides";
  ppt.title = title;
  for (const [i, page] of plan.pages.entries()) {
    signal?.throwIfAborted();
    progress?.(i + 1);
    const svg = await inlineAssetImages(
      new TextDecoder().decode(
        await exportSvg({
          page,
          transparent: false,
          ...(options?.omitBackground ? { omit_background: true } : {}),
        }),
      ),
      page,
    );
    const box = plan.regions?.[i] ?? { x: 0, y: 0, ...svgPageSize(svg) };
    const source = new DOMParser().parseFromString(svg, "image/svg+xml");
    const root = source.documentElement;
    root.setAttribute("viewBox", [box.x, box.y, box.width, box.height].join(" "));
    // 内层严格裁掉取景框以外的部分，外层再适应演示文稿的统一比例。
    root.setAttribute("width", String(box.width));
    root.setAttribute("height", String(box.height));
    root.setAttribute("overflow", "hidden");
    const sheet = source.createElementNS("http://www.w3.org/2000/svg", "svg");
    sheet.setAttribute("width", String(width * 100));
    sheet.setAttribute("height", String(height * 100));
    sheet.setAttribute("viewBox", [0, 0, box.width, box.height].join(" "));
    sheet.append(root);
    const bytes = await rasterizePage(new XMLSerializer().serializeToString(sheet), 1);
    const factor = (options?.percent ?? 100) / 100;
    ppt
      .addSlide()
      .addImage({
        data: await imageData(bytes),
        x: (width * (1 - factor)) / 2,
        y: (height * (1 - factor)) / 2,
        w: width * factor,
        h: height * factor,
      });
  }
  signal?.throwIfAborted();
  const buffer = await ppt.write({ outputType: "arraybuffer", compression: true });
  if (!(buffer instanceof ArrayBuffer)) throw new Error(labels.filterName("pptx"));
  signal?.throwIfAborted();
  return createFileSink(labels).open({
    stem: fileStem(title, labels.untitled),
    extension: "pptx",
    number: null,
    data: new Uint8Array(buffer),
  });
}
