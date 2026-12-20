import documentColors from "@/lib/documentColors.json";
import type { FrameBorder } from "@/lib/types/bindings/FrameBorder";
import type { FrameTitle } from "@/lib/types/bindings/FrameTitle";
import type { PageFrame } from "@/lib/types/bindings/PageFrame";
import type { Watermark } from "@/lib/types/bindings/Watermark";

/**
 * 页面装饰（边框和标题、水印）的默认值与预置：引擎的默认值在 `engine/decoration.rs`，
 * 这里是界面这一侧（新建对话框的草稿、下拉里的预置）。颜色都取自文档色板，不在 ts/tsx 里写色值。
 */

/** 边框线 / 水印的默认灰（文档色板里的中灰）。 */
const DECORATION_LINE = documentColors.palette[3];
/** 标题的默认文字色（比边框深一档的墨色）。 */
const DECORATION_TEXT = documentColors.palette[2];

/** 新加的边框：四边、1pt 实线、离页边 12pt。 */
export const DEFAULT_BORDER: FrameBorder = {
  sides: "all",
  color: DECORATION_LINE,
  width: 1,
  dash: "solid",
  inset: 12,
};

/** 新加的标题：右下角、12pt。 */
export const DEFAULT_TITLE: FrameTitle = {
  text: "",
  position: "bottom_right",
  font_size: 12,
  color: DECORATION_TEXT,
  date: null,
  author: "",
};

/** 新加的水印：−45°、平铺、不透明度 15%（文字由预置或对话框给）。 */
export const DEFAULT_WATERMARK: Omit<Watermark, "text"> = {
  color: DECORATION_LINE,
  opacity: 15,
  font_size: 48,
  rotation: -45,
  layout: "tile",
};

/** 「边框和标题」下拉里的预置。 */
export type FramePresetId = "bottomRight" | "bottomCenter" | "topCenter" | "dateAuthor";

/** 预置的顺序（下拉里的排列）。 */
export const FRAME_PRESET_IDS: readonly FramePresetId[] = [
  "bottomRight",
  "bottomCenter",
  "topCenter",
  "dateAuthor",
];

/**
 * 一个「边框和标题」预置：标题文字取当前页的名字（页面数据，不走词条）。
 * - `bottomRight`：只有下边一条线，标题在右下角；
 * - `bottomCenter` / `topCenter`：四边框，标题在底部居中 / 顶部居中；
 * - `dateAuthor`：四边框，标题在底部居中，带当天日期（作者留空，到对话框里填）。
 */
export function framePreset(id: FramePresetId, pageName: string): PageFrame {
  const title: FrameTitle = {
    ...DEFAULT_TITLE,
    text: pageName,
    position: "bottom_center",
  };
  switch (id) {
    case "bottomRight":
      return {
        border: { ...DEFAULT_BORDER, sides: "bottom" },
        title: { ...title, position: "bottom_right" },
      };
    case "topCenter":
      return { border: DEFAULT_BORDER, title: { ...title, position: "top_center" } };
    case "dateAuthor":
      return { border: DEFAULT_BORDER, title: { ...title, date: { mode: "today" } } };
    case "bottomCenter":
    default:
      return { border: DEFAULT_BORDER, title };
  }
}

/** 「水印」下拉里的预置文字（措辞是界面词条的 `ribbon.watermarkPresets` 下的标识）。 */
export type WatermarkPresetId = "draft" | "copy" | "internal" | "sample" | "confidential";

/** 预置的顺序（下拉里的排列）。 */
export const WATERMARK_PRESET_IDS: readonly WatermarkPresetId[] = [
  "draft",
  "copy",
  "internal",
  "sample",
  "confidential",
];

/** 一个水印预置：默认样式 + 给定的文字（词条由调用方查好传进来）。 */
export function watermarkPreset(text: string): Watermark {
  return { ...DEFAULT_WATERMARK, text };
}

/** 两个值是不是同一份设定（下拉里给当前预置打勾用）：按 JSON 比，字段顺序固定。 */
export function sameSettings<T>(a: T | null | undefined, b: T | null | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}