import {
  createFileSink,
  fileStem,
  inlineAssetImages,
  rasterizePage,
  svgPageSize,
  ExportError,
  type ExportContext,
  type BookKind,
  type PaperOptions,
} from "./export";
import { exportSlides } from "./exportSlides";
import { exportSvg, pagesRender } from "./ipc";
import type { PageSummary } from "./types/bindings/PageSummary";

const limit = 128 * 1024 * 1024;
interface BookOptions {
  title?: boolean;
  navigation?: boolean;
  standard?: boolean;
  percent?: number;
  omitBackground?: boolean;
  paper?: (page: PageSummary) => PaperOptions;
}

function htmlBook(title: string, options: BookOptions) {
  const doc = document.implementation.createHTMLDocument(title);
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
  const style = doc.createElement("style");
  style.textContent = `body{margin:0;background:Canvas;color:CanvasText;font:14px system-ui,sans-serif}
nav{display:flex;align-items:center;gap:1rem;position:sticky;top:0;padding:1rem;background:white;overflow-x:auto;white-space:nowrap}
a{color:LinkText;text-decoration:none}a:hover{text-decoration:underline}
figure{max-width:90rem;margin:2rem auto;padding:0 1.5rem;scroll-margin-top:5rem}
figcaption{font-weight:600;margin-bottom:.6rem}
img{display:block;width:100%;height:auto;background:white;box-shadow:0 1px 6px color-mix(in srgb, CanvasText 15%, transparent)}
@media print{nav,figcaption{display:none}body{background:white}figure{padding:0;margin:0;break-inside:avoid}figure+figure{break-before:page}img{max-height:96vh;object-fit:contain;box-shadow:none}}`;
  doc.head.prepend(charset, policy, style);
  const nav = doc.createElement("nav");
  const header = doc.createElement("strong");
  header.textContent = title;
  if (options.title !== false) nav.append(header);
  if (options.title !== false || options.navigation !== false) doc.body.append(nav);
  function add(page: PageSummary, svg: string) {
    const fig = doc.createElement("figure");
    fig.id = "page-" + (page.index + 1);
    const anchor = doc.createElement("a");
    anchor.setAttribute("href", "#" + fig.id);
    const caption = doc.createElement("figcaption");
    caption.textContent = anchor.textContent = page.name;
    if (options.navigation !== false) nav.append(anchor);
    // 使用非交互图片隔离各页的 SVG id、样式与内容，标题和页名只写入文本节点。
    const img = doc.createElement("img");
    img.alt = page.name;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    fig.append(caption, img);
    doc.body.append(fig);
    return img.getAttribute("src")!.length;
  }
  return {
    add,
    finish: () => new TextEncoder().encode("<!doctype html>\n" + doc.documentElement.outerHTML),
  };
}

export async function exportBook(
  kind: Exclude<BookKind, "svg" | "dxf" | "gif">,
  ctx: ExportContext,
  pages: PageSummary[],
  headers: string[],
  signal: AbortSignal,
  progress: (n: number) => void,
  options: BookOptions = {},
) {
  const title = ctx.title || ctx.labels.untitled;
  if (kind === "pptx") {
    return exportSlides(
      { id: "", name: title, pages: pages.map((page) => page.index) },
      true,
      title,
      ctx.labels,
      signal,
      progress,
      options,
    );
  }
  const preview = kind === "xlsx" ? await pagesRender() : null;
  const html = kind === "html" ? htmlBook(title, options) : null;
  const archive =
    kind === "html"
      ? null
      : kind === "vsdx"
        ? (await import("./officePackage")).visioPackage()
        : (await import("./officePackage")).officePackage(kind, headers, options.percent);
  let size = 0;
  for (const [i, page] of pages.entries()) {
    signal.throwIfAborted();
    progress(i + 1);
    const bytes = await exportSvg({
      page: page.index,
      transparent: false,
      ...options.paper?.(page),
    });
    const svg = await inlineAssetImages(new TextDecoder().decode(bytes), page.index);
    signal.throwIfAborted();
    if (archive) {
      const rendered = preview?.[page.index];
      if (preview && rendered?.id !== page.id) throw new ExportError("encode");
      const png = await rasterizePage(svg, 2);
      size += png.length;
      const { width, height } = svgPageSize(svg);
      archive.add(page.name, png, width, height, rendered);
    } else if (html) size += html.add(page, svg);
    if (size > limit) throw new ExportError("packageLimit");
  }
  signal.throwIfAborted();
  const data = archive ? await archive.finish() : html!.finish();
  signal.throwIfAborted();
  return createFileSink(ctx.labels).open({
    stem: fileStem(title, ctx.labels.untitled),
    extension: kind,
    number: null,
    data,
  });
}
