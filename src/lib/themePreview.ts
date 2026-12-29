/** 主题画廊 / 配色方案悬停多久之后才出预览（毫秒）：移过按钮不会闪烁出一堆预览。 */
export const THEME_PREVIEW_DELAY_MS = 120;

/** 悬停预览要看的主题与方案下标（方案 0 起）。 */
export interface ThemePreviewSelection {
  theme: string;
  scheme: number;
}
