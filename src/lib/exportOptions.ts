// 导出对话框记住上次的图片选项：格式、清晰度、透明背景、分带。
// 不记的：范围（当前页 / 全部页 / 选区）每次按入口定，页清单更不记；纸面的去底 / 裁边 / 分页 / 网格
// 是跟着具体页面走的结构选择，记住了会让别的文档导出时莫名带上，每次从关开始。
// 存的是 JSON；读的时候逐项校验，存坏了或对不上的那一项按默认算（与「上次使用的样式」同一条路）。

import { preferences } from "@/preferences";

import { DEFAULT_IMAGE_OPTIONS, IMAGE_FORMATS, type ImageExportOptions } from "./export";

const IMAGE_KEY = "editor.export.image";
/** 自定义清晰度的范围（与导出对话框里输入框的一致）。 */
const SCALE_RANGE: [number, number] = [0.25, 8];

const DEFAULTS = {
  format: undefined,
  scale: DEFAULT_IMAGE_OPTIONS.scale,
  transparent: DEFAULT_IMAGE_OPTIONS.transparent,
  tile_oversize: false,
};

export type ImageMemory = Pick<
  ImageExportOptions,
  "format" | "scale" | "transparent" | "tile_oversize"
>;

function read(): Record<string, unknown> {
  const raw = preferences.getItem(IMAGE_KEY);
  if (!raw) return {};
  try {
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

const boolean = (value: unknown, fallback: boolean): boolean =>
  typeof value === "boolean" ? value : fallback;

/** 上次的图片导出选项；没记过、或哪一项存坏了，那一项就是默认值。 */
export function readImageOptions(): ImageMemory {
  const stored = read();
  const formats = IMAGE_FORMATS.map((format) => format.extension);
  return {
    format: formats.includes(stored.format as NonNullable<ImageExportOptions["format"]>)
      ? (stored.format as NonNullable<ImageExportOptions["format"]>)
      : undefined,
    scale:
      typeof stored.scale === "number" &&
      Number.isFinite(stored.scale) &&
      stored.scale >= SCALE_RANGE[0] &&
      stored.scale <= SCALE_RANGE[1]
        ? stored.scale
        : DEFAULTS.scale,
    transparent: boolean(stored.transparent, DEFAULTS.transparent),
    tile_oversize: boolean(stored.tile_oversize, DEFAULTS.tile_oversize),
  };
}

/** 等于默认值的项不存；全都回到默认就把键删掉。 */
export function writeImageOptions(options: ImageMemory): void {
  const defaults: Record<string, unknown> = { ...DEFAULTS };
  const kept = Object.fromEntries(
    Object.entries({ ...options }).filter(([name, item]) => item !== defaults[name]),
  );
  if (!Object.keys(kept).length) preferences.removeItem(IMAGE_KEY);
  else preferences.setItem(IMAGE_KEY, JSON.stringify(kept));
}
