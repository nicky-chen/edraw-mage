import { createRecentList } from "./recentList";

/** 最近使用颜色记在本地的键：字体颜色、文字高光、填充等所有取色处共用一份。 */
export const RECENT_COLORS_KEY = "editor.recentColors";
/** 最多记这么多。 */
export const RECENT_COLORS_LIMIT = 10;

/** 文档色的规范写法：去掉首尾空白、字母小写。引擎原样保存色值，界面上比较时都先过这一道。 */
export function normalizeColor(color: string): string {
  return color.trim().toLowerCase();
}

const list = createRecentList(RECENT_COLORS_KEY, RECENT_COLORS_LIMIT, normalizeColor);

/** 最近使用过的颜色（新的在前）。 */
export function recentColors(): string[] {
  return list.read();
}

/** 同一窗口内的色板可同时固定，更新后同步到所有打开的色板。 */
const listeners = new Set<(colors: string[]) => void>();
export function subscribeRecentColors(onChange: (colors: string[]) => void) {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

/** 记下刚用过的颜色，返回记录后的最近使用列表。 */
export function pushRecentColor(color: string): string[] {
  const colors = list.push(normalizeColor(color));
  listeners.forEach((update) => update(colors));
  return colors;
}

/** 测试或重置时清空最近使用颜色。 */
export function clearRecentColors(): void {
  list.clear();
  listeners.forEach((update) => update([]));
}
