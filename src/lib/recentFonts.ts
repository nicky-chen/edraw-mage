import { createRecentList } from "./recentList";

/** 最近使用字体记在本地的键。 */
export const RECENT_FONTS_KEY = "editor.recentFonts";
/** 最多记这么多。 */
export const RECENT_FONTS_LIMIT = 5;

const list = createRecentList(RECENT_FONTS_KEY, RECENT_FONTS_LIMIT);

/** 最近使用过的字体（新的在前）。 */
export function recentFonts(): string[] {
  return list.read();
}

/** 记下刚用过的字体，返回记录后的最近使用列表。 */
export function pushRecentFont(family: string): string[] {
  return list.push(family);
}

/** 测试或重置时清空最近使用字体。 */
export function clearRecentFonts(): void {
  list.clear();
}
