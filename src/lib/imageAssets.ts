// 图片文件在前端一侧的事：认图片文件、读成 data URL、打开选文件的入口。
//
// 图片内容交给引擎一律是 data URL（`image_insert` / `image_replace`）。浏览器里的文件选择框与拖放由这里
// 读出来；桌面端的系统对话框选完由引擎读（`image_pick_file`），把文件拖进窗口时系统只给得出路径、也由
// 引擎按路径读（`image_read_file`）。格式与像素尺寸都在引擎按文件头认——这里不看内容。

import { isTauri } from "@tauri-apps/api/core";

import { imageReadFile, pickImageFile } from "@/lib/ipc";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";

/** 渲染项 `href` 里图片引用的前缀（与引擎一致）：`asset:<资源 id>`。 */
export const ASSET_HREF_PREFIX = "asset:";

/** 图片引用（`asset:<资源 id>`）里的资源 id；不是图片引用返回 null。 */
export function assetIdOfHref(href: string | null | undefined): string | null {
  if (!href?.startsWith(ASSET_HREF_PREFIX)) return null;
  const id = href.slice(ASSET_HREF_PREFIX.length);
  return id === "" ? null : id;
}

/** 单张图片的大小上限（字节），与引擎一致：浏览器里读文件之前先挡一道，别把几百 MB 读进内存再被拒。 */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

/** 认的图片类型（与引擎一致）：PNG / JPG / GIF / WebP / SVG。 */
const IMAGE_MIME_TYPES = [
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/svg+xml",
] as const;
/** 文件选择框的过滤串。 */
export const IMAGE_ACCEPT = IMAGE_MIME_TYPES.join(",");
const IMAGE_EXTENSIONS = [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"];

/** 是不是图片文件：类型标了是这几种图片，或者名字的扩展名对得上（拖进来的文件不一定带类型）。 */
export function isImageFile(file: Pick<File, "name" | "type">): boolean {
  if ((IMAGE_MIME_TYPES as readonly string[]).includes(file.type)) return true;
  const lower = file.name.toLowerCase();
  return IMAGE_EXTENSIONS.some((extension) => lower.endsWith(extension));
}

/** 一批文件里是图片的那些，保持原顺序。 */
export function imageFilesOf<T extends Pick<File, "name" | "type">>(
  files: ArrayLike<T> | null | undefined,
): T[] {
  return Array.from(files ?? []).filter(isImageFile);
}

/** 这次拖动带的是不是文件（拖经时内容还读不到，只能看类型里有没有「Files」）。 */
export function isFileDrag(types: ArrayLike<string> | null | undefined): boolean {
  return Array.from(types ?? []).includes("Files");
}

/** 图片超过大小上限：界面按这个类型给出提示，不读文件。 */
export class ImageTooLargeError extends Error {
  constructor() {
    super("image too large");
    this.name = "ImageTooLargeError";
  }
}

/** 读一个文件成 data URL（浏览器里的文件选择框与拖放用）；读不了时带着浏览器给的原因拒绝。 */
export function fileToDataUrl(file: File): Promise<string> {
  if (file.size > MAX_IMAGE_BYTES) return Promise.reject(new ImageTooLargeError());
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(reader.error ?? new Error("FileReader failed"));
    reader.readAsDataURL(file);
  });
}

/**
 * 一张待插入 / 替换成的图片：`picked` 是桌面端系统对话框选完的（引擎已经读好）；`file` 是页面里拿到的
 * 文件（浏览器的文件选择框与拖放）；`path` 是本地路径（桌面端把文件拖进窗口）。
 */
export type ImagePick =
  | { kind: "picked"; picked: PickedImage }
  | { kind: "file"; file: File }
  | { kind: "path"; path: string };

/** 一张图片的内容：交给 `image_insert` / `image_replace` 的那两个字段。 */
export interface ImageContent {
  name: string;
  data_url: string;
}

/** 把一张选中的图片读成能交给引擎的内容。 */
export async function readImagePick(pick: ImagePick): Promise<ImageContent> {
  if (pick.kind === "picked") {
    return { name: pick.picked.name, data_url: pick.picked.data_url };
  }
  if (pick.kind === "file") {
    return { name: pick.file.name, data_url: await fileToDataUrl(pick.file) };
  }
  const picked = await imageReadFile({ path: pick.path });
  return { name: picked.name, data_url: picked.data_url };
}

/** 选一张图片：桌面端开系统的文件对话框，浏览器里开页面上的文件选择框；用户取消返回 null。 */
export async function chooseImage(): Promise<ImagePick | null> {
  if (isTauri()) {
    const picked = await pickImageFile();
    return picked ? { kind: "picked", picked } : null;
  }
  const file = await chooseImageFile();
  return file ? { kind: "file", file } : null;
}

/** 浏览器里：弹一个文件选择框（只列图片），选完给出选中的文件；取消给出 null。 */
function chooseImageFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = IMAGE_ACCEPT;
    input.hidden = true;
    const finish = (file: File | null) => {
      input.remove();
      resolve(file);
    };
    input.addEventListener("change", () => finish(imageFilesOf(input.files)[0] ?? null));
    // 新一点的浏览器取消时会发 cancel；不发的话这个 Promise 一直悬着，不影响别的事
    input.addEventListener("cancel", () => finish(null));
    document.body.appendChild(input);
    input.click();
  });
}

/** 48 MiB 原图转成 Base64 后约 64 MiB，联调桥还要容纳每行的 JSON 字段。 */
export function imageBatchFits(images: Iterable<ImageContent>): boolean {
  let bytes = 0;
  for (const { data_url } of images) {
    const padding = data_url.endsWith("==") ? 2 : data_url.endsWith("=") ? 1 : 0;
    bytes += ((data_url.length - data_url.indexOf(",") - 1) * 3) / 4 - padding;
    if (bytes > 48 * 1024 * 1024) return false;
  }
  return true;
}
