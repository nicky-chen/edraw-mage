// 导出（图片 / PDF / SVG）的界面侧流程：桌面与浏览器两条通道的分流都在这个文件。
//
// - 文件内容由后端出：PDF、SVG 是现成的字节。PNG 后端没有光栅化能力，逐页取 SVG，在 webview 里
//   画到 canvas 再编码——文字用的是系统字体，与引擎排版度量的是同一套。
// - 保存：桌面端（Tauri 壳）经 `fileSave` 弹系统「另存为」再写盘；多页默认只问第一份，
//   后续文件重名时再次确认。浏览器联调桥没有系统对话框，走 Blob + `<a download>` 下载。
//
// 这个模块不进 i18n（架构策略里 lib 不依赖 i18n）：给用户看的文案——没标题时的文件名、
// 「另存为」里的文件类型名、出错提示——由调用方按当前语言传进来。

import type { ImageAsset } from "./types/bindings/ImageAsset";
import type { SceneDto } from "./types/bindings/SceneDto";
import type { ExportSvgRequest } from "./types/bindings/ExportSvgRequest";
import type { ExportPdfRequest } from "./types/bindings/ExportPdfRequest";
import { isTauri } from "@tauri-apps/api/core";

import { assetGet, exportDxf, exportPdf, exportSvg, fileSave, project } from "@/lib/ipc";

import { withSource } from "./pngText";
import { MAX_TILES, needsTiling, tileManifest, tilePlan, tileSvg } from "./exportTiles";

/** 文件菜单、快捷导出、格式选项和命令搜索使用相同的顺序及作用范围。 */
export const IMAGE_FORMATS = [
  { extension: "png", transparent: true, multi: true },
  { extension: "jpg", transparent: false, multi: true },
  { extension: "tiff", transparent: true, multi: true },
  { extension: "ps", transparent: false, multi: true },
  { extension: "eps", transparent: false, multi: false },
] as const;

export const PROJECT_FORMATS = [
  { kind: "save", copy: false, label: "qat.fileMenu.save", extension: "emage" },
  { kind: "saveAs", copy: true, label: "qat.fileMenu.saveAs", extension: "emage" },
] as const;

export const PRIMARY_FORMATS = [
  { kind: "image", label: "qat.fileMenu.exportImage", scope: "choose", extensions: IMAGE_FORMATS.map((f) => f.extension) },
  { kind: "pdf", label: "qat.fileMenu.exportPdf", scope: "all", extensions: ["pdf"] },
] as const;

export const MORE_FORMATS = [
  { kind: "docx", label: "export.docx", scope: "all", extensions: ["docx"] },
  { kind: "xlsx", label: "export.xlsx", scope: "all", extensions: ["xlsx"] },
  { kind: "pptx", label: "export.pptx", scope: "all", extensions: ["pptx"] },
  { kind: "svg", label: "export.svg", scope: "current", extensions: ["svg", "emf"] },
  { kind: "html", label: "export.html", scope: "all", extensions: ["html"] },
  { kind: "vsdx", label: "export.vsdx", scope: "all", extensions: ["vsdx"] },
  { kind: "dxf", label: "export.dxf", scope: "current", extensions: ["dxf"] },
  { kind: "gif", label: "export.gif", scope: "current", extensions: ["gif"] },
] as const;
export const EXPORT_FORMATS = [...PRIMARY_FORMATS, ...MORE_FORMATS];
export type BookKind = (typeof MORE_FORMATS)[number]["kind"];
export type ExportKind = (typeof EXPORT_FORMATS)[number]["kind"];

export function canExport(format: (typeof EXPORT_FORMATS)[number], scene: Pick<SceneDto, "page" | "pages"> | null) {
  return format.scope === "current" ? !!scene?.page : !!scene?.pages.length;
}

/** 导出图片的选项。 */
export type PaperOptions = Pick<ExportSvgRequest, "grid" | "omit_background" | "crop" | "paginate">;

export interface ImageExportOptions extends PaperOptions {
  /** 指定页仍按文档顺序。页下标从零开始，输出文件从一编号。 */
  scope: "current" | "all" | "pages" | "selection";
  format?: (typeof IMAGE_FORMATS)[number]["extension"];
  pages?: number[];
  selection?: string[];
  /** 清晰度：页面上 1pt 画成几个像素。 */
  scale: number;
  gridFor?: (index: number) => NonNullable<PaperOptions["grid"]>;
  /** 透明背景：去掉页面底色。 */
  transparent: boolean;
  /** 超出 canvas 上限的大页面不降清晰度，切成几块各出一张、打成一个 zip（只对 PNG / JPG）。 */
  tile_oversize?: boolean;
}

/** 图片导出的默认选项。 */
export const DEFAULT_IMAGE_OPTIONS: Readonly<ImageExportOptions> = {
  scope: "current",
  scale: 2,
  transparent: false,
};

/** 图片导出的清晰度档位（顺序即界面上的顺序）。 */
export const IMAGE_SCALES = [1, 2, 3] as const;

/** 界面这边会出的失败；`code` 对应语言包 `export.error.<code>`。后端的错误照旧是 `IpcError`。 */
export type ExportErrorCode =
  "asset" | "rasterize" | "encode" | "write" | "packageLimit" | "noFlow" | "gifLimit";

export class ExportError extends Error {
  readonly code: ExportErrorCode;

  constructor(
    code: ExportErrorCode,
    readonly detail?: string,
  ) {
    super(code);
    this.name = "ExportError";
    this.code = code;
  }
}

/** 导出失败的提示文案：界面这边的失败按 `export.error.<code>` 翻译，其余的 message 可直接展示。 */
export function exportErrorMessage(error: unknown, translate: (key: string) => string): string {
  if (error instanceof ExportError)
    return [translate(`export.error.${error.code}`), error.detail].filter(Boolean).join(" · ");
  return error instanceof Error ? error.message : String(error);
}

/** 导出时要用的界面文案（调用方按当前语言给）。 */
export interface ExportLabels {
  /** 文档没有标题时用的文件名。 */
  untitled: string;
  /** 某种扩展名在「另存为」对话框里的文件类型名（如「PNG 图片」）。 */
  filterName: (extension: string) => string;
}

// ---------------------------------------------------------------------------
// 文件名
// ---------------------------------------------------------------------------

/** 文件名里不能出现的字符：路径分隔符与 Windows 保留的几个符号（取三家系统的交集），外加控制字符
 *  （`\p{Cc}`：C0 与 C1 控制字符，不写字面转义，免得被「正则里出现控制字符」的检查拦下）。 */
const ILLEGAL_NAME = /[\\/:*?"<>|\p{Cc}]/gu;
/** 文件名主体的长度上限（字符）：汉字一个字占三个字节，常见的文件系统上限是 255 字节。 */
const STEM_MAX = 80;

/** 文档标题 → 文件名主体：非法字符换成下划线，收掉首尾的空白与点（点开头是隐藏文件），空了用 `fallback`。 */
export function fileStem(title: string, fallback: string): string {
  const stem = title
    .normalize("NFC")
    .replace(ILLEGAL_NAME, "_")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^\.+|\.+$/g, "")
    .trim()
    .slice(0, STEM_MAX)
    .trim();
  return stem === "" ? fallback.trim() || "export" : stem;
}

/** 多页导出的文件名主体：单页就是标题，多页在后面加序号（`标题-1`、`标题-2`…）。 */
function stemOf(title: string, labels: ExportLabels, number: number | string | null): string {
  const stem = fileStem(title, labels.untitled);
  return number === null ? stem : `${stem}-${number}`;
}

// ---------------------------------------------------------------------------
// 图片：SVG → PNG
// ---------------------------------------------------------------------------

/** canvas 的尺寸上限：一边不超过 16384 像素、总面积不超过 6700 万像素（再大浏览器直接画不出来）。 */
export const MAX_CANVAS_SIDE = 16384;
export const MAX_CANVAS_PIXELS = 67_108_864;
/** SVG 以 `image/svg+xml` 的 Blob 交给 `<img>`：同源、不引外部资源，画到 canvas 上不会污染它。 */
const SVG_MIME = "image/svg+xml;charset=utf-8";

/** 一页的页面尺寸（pt）。 */
export interface PageSize {
  width: number;
  height: number;
}

export function parseSvg(source: string): XMLDocument {
  const doc = new DOMParser().parseFromString(source, "image/svg+xml");
  const root = doc.documentElement;
  // 解析失败时各家给的不一样：根是 <parsererror>，或者里面夹一个
  if (
    !root ||
    root.nodeName.toLowerCase() !== "svg" ||
    doc.getElementsByTagName("parsererror").length > 0
  ) {
    throw new ExportError("rasterize");
  }
  return doc;
}

/** SVG 根元素上的页面尺寸：先看 `width` / `height`（引擎写的是不带单位的 pt），没有再看 `viewBox`。 */
export function svgPageSize(svg: string): PageSize {
  return rootPageSize(parseSvg(svg).documentElement);
}

function rootPageSize(root: Element): PageSize {
  const length = (name: "width" | "height"): number => {
    const raw = root.getAttribute(name);
    const value = raw === null ? NaN : Number.parseFloat(raw);
    return Number.isFinite(value) && value > 0 ? value : NaN;
  };
  let width = length("width");
  let height = length("height");
  if (!(width > 0 && height > 0)) {
    const [x, y, w, h] = (root.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
    if ([x, y, w, h].every((value) => Number.isFinite(value))) {
      width = w;
      height = h;
    }
  }
  if (!(width > 0 && height > 0)) throw new ExportError("rasterize");
  return { width, height };
}

/**
 * 按清晰度算出图片的像素尺寸；超出 canvas 上限的大页面把倍数降下来（保持长宽比），
 * 宁可没那么清楚，也不让导出整个失败。
 */
export function pixelSize(page: PageSize, scale: number): { width: number; height: number } {
  const factor = Math.min(
    scale,
    MAX_CANVAS_SIDE / page.width,
    MAX_CANVAS_SIDE / page.height,
    Math.sqrt(MAX_CANVAS_PIXELS / (page.width * page.height)),
  );
  // 长的那一边取整，短的一边按比例跟着算：长宽比不因为取整而歪掉
  const long = Math.max(page.width, page.height);
  const short = Math.min(page.width, page.height);
  const along = Math.max(1, Math.round(long * factor));
  const across = Math.max(1, Math.round((along * short) / long));
  return page.width >= page.height
    ? { width: along, height: across }
    : { width: across, height: along };
}

/** 把 SVG 根元素的 `width` / `height` 换成像素尺寸（`viewBox` 不动）。 */
export function svgAtPixelSize(svg: string, size: { width: number; height: number }): string {
  const root = parseSvg(svg).documentElement;
  root.setAttribute("width", String(size.width));
  root.setAttribute("height", String(size.height));
  return new XMLSerializer().serializeToString(root.ownerDocument);
}

function loadImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new ExportError("rasterize"));
    image.src = url;
  });
}

function blobBytes(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(new Uint8Array(reader.result as ArrayBuffer));
    reader.onerror = () => reject(new ExportError("encode"));
    reader.readAsArrayBuffer(blob);
  });
}

function canvasBytes(
  canvas: HTMLCanvasElement,
  mime = "image/png",
): Promise<Uint8Array<ArrayBuffer>> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        reject(new ExportError("encode"));
        return;
      }
      blobBytes(blob).then(resolve, reject);
    }, mime);
  });
}

/**
 * 把一页的 SVG 画成 PNG。`<img>` 按改过的 `width` / `height` 解码，1:1 画到同样大的 canvas 上——
 * 放大导出时矢量图形由浏览器按目标分辨率重新光栅化，线条与文字照样清晰。
 */
/**
 * 只校验引擎实际写入的 image，避免把正文里的 href 当作资源。
 * 外层 SVG 即使缺图也能栅格化成功，因此在内嵌前逐个确认图片可解码。
 */
export async function inlineAssetImages(svg: string, page?: number): Promise<string> {
  const pattern = /(<image\s[^>]*?\bhref=")asset:([^"]*)"/g;
  const ids = new Set(Array.from(svg.matchAll(pattern), (match) => match[2]));
  if (!ids.size) return svg;
  const urls = new Map<string, string>();
  for (const id of ids) {
    try {
      const url = (await assetGet({ id })).data_url;
      if (!url.startsWith("data:image/")) throw new Error();
      const image = new Image();
      image.src = url;
      await image.decode();
      urls.set(id, url);
    } catch {
      throw new ExportError(
        "asset",
        [page === undefined ? "" : "#" + (page + 1), id].filter(Boolean).join(" · "),
      );
    }
  }
  return svg.replace(pattern, (_, prefix: string, id: string) => prefix + urls.get(id) + '"');
}

export async function rasterizePage(svg: string, scale: number): Promise<Uint8Array<ArrayBuffer>> {
  return canvasBytes(await rasterCanvas(svg, scale));
}

export async function rasterizeJpeg(svg: string, scale = 1): Promise<Uint8Array<ArrayBuffer>> {
  return canvasBytes(overWhite(await rasterCanvas(svg, scale)), "image/jpeg");
}

/** JPEG 没有透明：透明处铺白底（不铺的话编出来是黑的）。 */
function overWhite(canvas: HTMLCanvasElement): HTMLCanvasElement {
  const context = canvas.getContext("2d");
  if (!context) throw new ExportError("rasterize");
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = "white";
  context.fillRect(0, 0, canvas.width, canvas.height);
  return canvas;
}

export async function rasterCanvas(svg: string, scale: number, limit = MAX_CANVAS_PIXELS) {
  const size = pixelSize(svgPageSize(svg), scale);
  if (size.width * size.height > limit) throw new ExportError("packageLimit");
  return rasterSized(svgAtPixelSize(svg, size), size.width, size.height);
}

/** 把宽高已是像素尺寸的 SVG 按原大小画到 canvas 上（分带的每一块走这里）。 */
async function rasterSized(source: string, width: number, height: number) {
  const url = URL.createObjectURL(new Blob([source], { type: SVG_MIME }));
  try {
    const image = await loadImage(url);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) throw new ExportError("rasterize");
    context.drawImage(image, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** 分带打包的体积上限（zip 默认不压缩，就是各块 PNG 的总和）：再大 webview 撑不住。 */
const MAX_TILE_ARCHIVE = 128 * 1024 * 1024;

/**
 * 分带导出一页：按原清晰度切成几块、各画一张，连同一份说明拼法的 tiles.json 打成一个 zip。
 * 块数或总体积超过上限就报「文件太大」，不悄悄降清晰度。
 */
async function tileArchive(svg: string, scale: number, jpeg: boolean): Promise<Uint8Array<ArrayBuffer>> {
  const page = svgPageSize(svg);
  const plan = tilePlan(page, scale);
  if (plan.tiles.length > MAX_TILES) throw new ExportError("packageLimit");
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  const extension = jpeg ? "jpg" : "png";
  // 写错的 MIME（`image/jpg`）会被 toBlob 按规范退回 PNG：文件名是 .jpg、内容却是 PNG
  const mime = jpeg ? "image/jpeg" : "image/png";
  let total = 0;
  for (const [index, tile] of plan.tiles.entries()) {
    const canvas = await rasterSized(tileSvg(svg, plan, tile), tile.width, tile.height);
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = await canvasBytes(jpeg ? overWhite(canvas) : canvas, mime);
    } finally {
      canvas.width = canvas.height = 0;
    }
    total += bytes.length;
    if (total > MAX_TILE_ARCHIVE) throw new ExportError("packageLimit");
    zip.file(`${index + 1}.${extension}`, bytes);
  }
  zip.file("tiles.json", tileManifest(page, plan, extension));
  return new Uint8Array(await zip.generateAsync({ type: "uint8array" }));
}

// ---------------------------------------------------------------------------
// 保存：桌面另存为 / 浏览器下载
// ---------------------------------------------------------------------------

/** 一个待保存的导出文件（本模块内部流转，不对外）。 */
interface ExportFile {
  /** 不带扩展名的文件名。 */
  stem: string;
  extension: string;
  /** 多页导出时的页序号（从 1 起）；单文件没有。桌面端靠它给后续文件续编号。 */
  number: number | string | null;
  data: Uint8Array<ArrayBuffer>;
}

/** 导出文件的落点：第一个文件定位置（桌面端弹「另存为」），之后的文件挨着它放。 */
export interface FileSink {
  /** 写第一个文件。返回 false 表示用户取消。 */
  open: (file: ExportFile) => Promise<boolean>;
  /** 后续文件如遇同名可取消，返回 false；写入失败仍抛出错误。 */
  write: (file: ExportFile) => Promise<boolean>;
}

/** 浏览器连续触发下载之间隔一小会儿：挨得太紧有的浏览器会把后面的当成弹窗拦掉。 */
const DOWNLOAD_GAP_MS = 300;
/** 下载触发之后过一会儿再收回 Blob 地址：马上收回会让还没开始的下载拿不到内容。 */
const REVOKE_DELAY_MS = 10_000;

const MIME_TYPES: Record<string, string> = {
  dxf: "image/vnd.dxf",
  gif: "image/gif",
  webp: "image/webp",
  emf: "image/emf",
  vsdx: "application/vnd.ms-visio.drawing",
  html: "text/html;charset=utf-8",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  png: "image/png",
  jpg: "image/jpeg",
  tiff: "image/tiff",
  ps: "application/postscript",
  eps: "application/postscript",
  json: "application/json;charset=utf-8",
  csv: "text/csv;charset=utf-8",
  txt: "text/plain;charset=utf-8",
  tex: "text/plain;charset=utf-8",
  mml: "application/mathml+xml",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  svg: "image/svg+xml;charset=utf-8",
  zip: "application/zip",
};

/** 直接写库内字节。画布的尺寸、阴影和旋转都不参与编码。 */
export async function saveOriginalImage(asset: ImageAsset, { title, labels }: ExportContext) {
  const extension = ["png", "jpg", "gif", "webp", "svg"].find(
    (ext) => MIME_TYPES[ext].split(";")[0] === asset.mime,
  );
  const prefix = `data:${asset.mime};base64,`;
  if (!extension || !asset.data_url.startsWith(prefix)) throw new ExportError("asset");
  let data: Uint8Array<ArrayBuffer>;
  try {
    const bytes = atob(asset.data_url.slice(prefix.length));
    data = new Uint8Array(bytes.length);
    for (let i = 0; i < bytes.length; i++) data[i] = bytes.charCodeAt(i);
  } catch {
    throw new ExportError("asset");
  }
  if (!data.length) throw new ExportError("asset");
  return createFileSink(labels).open({
    stem: fileStem(title, labels.untitled),
    extension,
    data,
    number: null,
  });
}

function download(file: ExportFile): void {
  const url = URL.createObjectURL(
    new Blob([file.data], { type: MIME_TYPES[file.extension] ?? "application/octet-stream" }),
  );
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = `${file.stem}.${file.extension}`;
  anchor.rel = "noopener";
  anchor.hidden = true;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));

/** 用户保存下来的第一个文件的路径拆开：目录、主体（去掉了扩展名）与这一份的页序号。 */
interface PathTemplate {
  directory: string;
  stem: string;
  extension: string;
  number: number | string | null;
}

function splitPath(path: string, file: ExportFile): PathTemplate {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1;
  const name = path.slice(cut);
  const suffix = `.${file.extension}`;
  const stem = name.toLowerCase().endsWith(suffix.toLowerCase())
    ? name.slice(0, -suffix.length)
    : name;
  return { directory: path.slice(0, cut), stem, extension: file.extension, number: file.number };
}

/**
 * 后续文件挨着第一个放。用户保留了默认名（`标题-1`）就把序号换成这一页的；改了名字
 * （`报告`）就在新名字后面续编号（`报告-2`、`报告-3`）。
 */
export function siblingPath(template: PathTemplate, number: number | string): string {
  const first = template.number === null ? "" : `-${template.number}`;
  const base =
    first !== "" && template.stem.endsWith(first)
      ? template.stem.slice(0, -first.length)
      : template.stem;
  return `${template.directory}${base}-${number}.${template.extension}`;
}

/** 按运行环境给出文件的落点：桌面端另存为，浏览器下载。 */
export function createFileSink(labels: ExportLabels, signal?: AbortSignal): FileSink {
  if (!isTauri()) {
    return {
      open: async (file) => {
        download(file);
        return true;
      },
      write: async (file) => {
        await delay(DOWNLOAD_GAP_MS);
        signal?.throwIfAborted();
        download(file);
        return true;
      },
    };
  }
  let template: PathTemplate | null = null;
  const request = (file: ExportFile, path: string | null) => ({
    file_name: `${file.stem}.${file.extension}`,
    extension: file.extension,
    filter_name: labels.filterName(file.extension),
    data: Array.from(file.data),
    path,
  });
  return {
    open: async (file) => {
      const result = await fileSave(request(file, null));
      if (!result.saved || !result.path) return false;
      template = splitPath(result.path, file);
      return true;
    },
    write: async (file) => {
      // 第一个文件没落盘就不会走到这里；真没有落点就再问一次，不悄悄丢掉这一页
      const path = template ? siblingPath(template, file.number ?? 0) : null;
      const result = await fileSave(request(file, path));
      return result.saved;
    },
  };
}

// ---------------------------------------------------------------------------
// 三个导出流程
// ---------------------------------------------------------------------------

/** 导出要用的文档信息与文案。 */
export interface ExportContext {
  title: string;
  pageCount: number;
  currentPage?: number;
  labels: ExportLabels;
  /** 当前文档的 id：给了才在单文件导出（SVG、当前页 PNG）里内嵌源数据。 */
  documentId?: string;
}

/** 内嵌的工程（base64 之前）超过 20 MB 就不嵌：导出文件不该因此多出几十 MB。与引擎的上限一致。 */
const EMBED_LIMIT = 20 * 1024 * 1024;

/** 整份文档（.emage）的 base64，给单文件导出内嵌用。没给文档 id、取不到或超过上限都回 `null`，导出照常。 */
async function embeddedSource(context: ExportContext): Promise<string | null> {
  if (!context.documentId) return null;
  try {
    const reply = await project({ kind: "export", id: context.documentId });
    return reply.kind === "file" && reply.data.length <= Math.ceil(EMBED_LIMIT / 3) * 4
      ? reply.data
      : null;
  } catch {
    return null;
  }
}

export function imagePageIndices(
  options: ImageExportOptions,
  count: number,
): (number | undefined)[] {
  if (options.scope === "all")
    return Array.from({ length: Math.max(1, count) }, (_, index) => index);
  if (options.scope === "pages") {
    const pages = Array.from(new Set(options.pages));
    if (pages.some((p) => !Number.isInteger(p) || p < 0 || p >= count))
      throw new ExportError("rasterize");
    return pages.sort((a, b) => a - b);
  }
  return [undefined];
}

export async function imageSource(
  options: ImageExportOptions,
  page?: number,
  currentPage?: number,
) {
  const selection = options.scope === "selection" ? options.selection : undefined;
  if (options.scope === "selection" && !selection?.length) throw new ExportError("rasterize");
  if (options.scope === "pages" && page === undefined) throw new ExportError("rasterize");
  const grid = options.gridFor?.(page ?? currentPage ?? 0) ?? options.grid;
  const svg = await exportSvg({
    transparent:
      (!options.format || options.format === "png" || options.format === "tiff") &&
      options.transparent,
    ...(page === undefined ? {} : { page }),
    ...(selection
      ? { selection }
      : {
          ...(grid ? { grid } : {}),
          ...(options.omit_background ? { omit_background: true } : {}),
          ...(options.crop ? { crop: true } : {}),
          ...(options.paginate ? { paginate: true } : {}),
        }),
  });
  return inlineAssetImages(new TextDecoder().decode(svg), page ?? currentPage);
}

/** 原图只解析一次，每张纸仅套用引擎给出的视框，不在前端重算分页或复制整套画面。 */
export function sheetViews(source: string) {
  if (!source.includes('data-sheet="1"')) return { count: 1, at: () => source };
  const root = parseSvg(source).documentElement;
  const boxes = Array.from(root.querySelectorAll("view[data-sheet]"), (view) => {
    const box = view.getAttribute("viewBox")!;
    view.remove();
    return box;
  });
  if (!boxes.length) throw new ExportError("rasterize");
  return {
    count: boxes.length,
    at: (index: number) => {
      const box = boxes[index];
      const [, , width, height] = box.split(" ");
      root.setAttribute("viewBox", box);
      root.setAttribute("width", width);
      root.setAttribute("height", height);
      return new XMLSerializer().serializeToString(root);
    },
  };
}

/**
 * TIFF 与 PS 合并多页，EPS 只写单页。PNG 与 JPG 逐页取 SVG、栅格化；第一个文件先问用户存到哪（桌面端弹「另存为」），
 * 取消了就不再往下做。完整导出返回文件数，中途取消也返回 0，已完成数由进度回调保留。
 * 进度按已处理的页数报告，合并文件等全部页处理完后一次保存。
 */
export async function exportImages(
  options: ImageExportOptions,
  context: ExportContext,
  onProgress?: (done: number, total: number) => void,
): Promise<number> {
  const pages = imagePageIndices(options, context.pageCount);
  const total = pages.length;
  const numbered = total > 1 || options.scope === "pages";
  const sink = createFileSink(context.labels);
  const format = options.format;
  if (format === "tiff" || format === "ps" || format === "eps") {
    if (!total || (format === "eps" && total !== 1)) throw new ExportError("rasterize");
    if (total > 512) throw new ExportError("packageLimit");
    const { compressPrintPage, tiffBook, postScriptBook } = await import("./printRaster");
    const frames = [];
    let remaining = 12 * 1024 * 1024;
    for (const page of pages) {
      const source = await imageSource(options, page, context.currentPage);
      const canvas = await rasterCanvas(source, options.scale, 16 * 1024 * 1024);
      try {
        const frame = await compressPrintPage(canvas, svgPageSize(source), format === "tiff");
        remaining -= frame.bytes.length * (format === "tiff" ? 1 : 2.1) + 512;
        if (remaining < 0) throw new ExportError("packageLimit");
        frames.push(frame);
      } catch (error) {
        throw error instanceof ExportError ? error : new ExportError("encode");
      } finally {
        canvas.width = canvas.height = 0;
      }
      onProgress?.(frames.length, total);
    }
    const data = format === "tiff" ? tiffBook(frames) : postScriptBook(frames, format === "eps");
    return (await sink.open({
      stem: stemOf(context.title, context.labels, null),
      extension: format,
      number: null,
      data,
    }))
      ? 1
      : 0;
  }
  let written = 0;
  const jpeg = options.format === "jpg";
  const tiling = !!options.tile_oversize && options.scope !== "selection";
  // 只出一个 PNG 文件时才内嵌源数据（打开它就能还原）；多页每份各塞一遍太大。
  // 选区导出只分享局部，不能把整份文档（别的页、便签、附件）顺带塞进去
  const embedded =
    !jpeg && pages.length === 1 && options.scope !== "selection"
      ? await embeddedSource(context)
      : null;
  for (const [index, page] of pages.entries()) {
    const views = sheetViews(await imageSource(options, page, context.currentPage));
    for (let j = 0; j < views.count; j++) {
      const source = views.at(j);
      const number =
        views.count > 1
          ? String((page ?? context.currentPage ?? 0) + 1) + "-" + (j + 1)
          : numbered && page !== undefined
            ? page + 1
            : null;
      const stem = stemOf(context.title, context.labels, number);
      if (tiling && needsTiling(svgPageSize(source), options.scale)) {
        const archive = { stem, extension: "zip", number, data: await tileArchive(source, options.scale, jpeg) };
        if (!(await (written ? sink.write(archive) : sink.open(archive)))) return 0;
        written++;
        continue;
      }
      let data = jpeg
        ? await rasterizeJpeg(source, options.scale)
        : await rasterizePage(source, options.scale);
      if (embedded && views.count === 1) data = withSource(data, embedded);
      const file = { stem, extension: options.format ?? "png", number, data };
      if (!(await (written ? sink.write(file) : sink.open(file)))) return 0;
      written++;
    }
    onProgress?.(index + 1, total);
  }
  return written;
}

/** 导出整份文档为矢量 PDF（每页对应 PDF 的一页）。返回是否保存（false = 用户取消）。 */
export async function exportPdfFile(
  context: ExportContext,
  req?: ExportPdfRequest,
  signal?: AbortSignal,
): Promise<boolean> {
  return pageWriter(context, false, signal)("pdf", (await exportPdf(req)).slice());
}

/** 逐页文件共享同一个落盘位置，保留源页号，不从一重排。 */
export function pageWriter(context: ExportContext, numbered: boolean, signal?: AbortSignal) {
  const sink = createFileSink(context.labels, signal);
  let opened = false;
  return async (extension: string, data: Uint8Array<ArrayBuffer>, page?: number) => {
    signal?.throwIfAborted();
    const number = numbered && page !== undefined ? page + 1 : null;
    const file = { stem: stemOf(context.title, context.labels, number), extension, data, number };
    const saved = await (opened ? sink.write(file) : sink.open(file));
    opened ||= saved;
    return saved;
  };
}

export async function exportSvgFile(
  context: ExportContext,
  signal?: AbortSignal,
  req: ExportSvgRequest = { transparent: false },
  write = pageWriter(context, false, signal),
  /** 单文件导出：把整份文档嵌进 `<metadata>`，打开这个 SVG 就能还原。多页逐个导出时不嵌。 */
  embed = false,
): Promise<boolean> {
  const source = embed && context.documentId ? { ...req, embed_source: true } : req;
  const svg = await inlineAssetImages(
    new TextDecoder().decode(await exportSvg(source)),
    req.page ?? context.currentPage,
  );
  signal?.throwIfAborted();
  // 独立文件的无单位长度会被按 CSS px 读取，回插时缩成原尺寸的 3/4。
  const root = parseSvg(svg).documentElement;
  const { width, height } = rootPageSize(root);
  root.setAttribute("width", width + "pt");
  root.setAttribute("height", height + "pt");
  return write(
    "svg",
    new TextEncoder().encode(new XMLSerializer().serializeToString(root)),
    req.page,
  );
}

export async function exportDxfFile(
  context: ExportContext,
  signal: AbortSignal,
  selection?: string[],
) {
  const data = (await exportDxf(selection ? { selection } : undefined)).slice();
  signal.throwIfAborted();
  return createFileSink(context.labels).open({
    stem: stemOf(context.title, context.labels, null),
    extension: "dxf",
    number: null,
    data,
  });
}

export async function exportEmfFile(
  context: ExportContext,
  signal: AbortSignal,
  req: ExportSvgRequest = { transparent: false },
  write = pageWriter(context, false, signal),
) {
  const svg = await inlineAssetImages(
    new TextDecoder().decode(await exportSvg(req)),
    req.page ?? context.currentPage,
  );
  signal.throwIfAborted();
  const { encodeEmf } = await import("./emf");
  const canvas = await rasterCanvas(svg, 2, Math.floor((128 * 1024 * 1024 - 248) / 4));
  signal.throwIfAborted();
  const image = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height);
  return write("emf", encodeEmf(image, svgPageSize(svg)), req.page);
}

/** 图片模式在每页完成后释放画布，只保留已压缩的数据。 */
export async function rasterPdfPages(
  indices: number[],
  paper: (index: number) => PaperOptions,
  signal: AbortSignal,
  progress: (index: number) => void,
) {
  const { compressPrintPage, imagePdf } = await import("./printRaster");
  const frames = [];
  let size = 0;
  for (const [i, page] of indices.entries()) {
    signal.throwIfAborted();
    progress(i + 1);
    const views = sheetViews(
      await imageSource({ scope: "pages", transparent: false, scale: 2, ...paper(page) }, page),
    );
    for (let j = 0; j < views.count; j++) {
      const svg = views.at(j);
      signal.throwIfAborted();
      const canvas = await rasterCanvas(svg, 2, 16 * 1024 * 1024);
      try {
        const frame = await compressPrintPage(canvas, svgPageSize(svg), false);
        size += frame.bytes.length;
        if (size > 128 * 1024 * 1024) throw new ExportError("packageLimit");
        frames.push(frame);
      } finally {
        canvas.width = canvas.height = 0;
      }
    }
  }
  signal.throwIfAborted();
  return imagePdf(frames);
}
