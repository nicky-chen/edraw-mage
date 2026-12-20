/**
 * 缩放预设（%）：功能区「缩放」下拉与状态栏的缩放菜单共用同一张表。
 * 两端与 `editor/layout.ts` 的缩放范围（10%–400%）对齐。
 */
export const ZOOM_PRESETS = [10, 25, 50, 75, 100, 150, 200, 400] as const;

/** 缩放预设对应的倍率（1 = 100%）。 */
export const zoomOfPreset = (percent: number) => percent / 100;

/**
 * 当前缩放落在哪一档预设上（四舍五入到整数百分比后比较）；对不上任何一档返回 null
 * （比如整页适配出来的 96%）。菜单里用它标出「当前值」。
 */
export function zoomPresetOf(zoom: number): number | null {
  const percent = Math.round(zoom * 100);
  return ZOOM_PRESETS.find((preset) => preset === percent) ?? null;
}
