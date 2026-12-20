/**
 * 标尺单位：文档坐标始终是 pt，毫米 / 厘米 / 英寸只是显示上的换算（看图的习惯，不是文档状态）。
 * 记在本地，切换入口有标尺左上角的小方格与设计 → 页面设置的「单位」下拉。
 */

export type RulerUnit = "mm" | "cm" | "in" | "pt";

/** 全部单位，顺序即菜单里的顺序。 */
export const RULER_UNITS: readonly RulerUnit[] = ["mm", "cm", "in", "pt"];

/** 标尺单位的本地偏好键。 */
const RULER_UNIT_KEY = "editor.rulerUnit";

export function readRulerUnit(): RulerUnit {
  try {
    const stored = window.localStorage.getItem(RULER_UNIT_KEY);
    return (RULER_UNITS as readonly string[]).includes(stored ?? "")
      ? (stored as RulerUnit)
      : "mm";
  } catch {
    return "mm";
  }
}

export function writeRulerUnit(unit: RulerUnit) {
  try {
    window.localStorage.setItem(RULER_UNIT_KEY, unit);
  } catch {
    // 存不下就只在本次会话生效
  }
}
