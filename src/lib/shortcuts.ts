/**
 * 编辑器与幻灯片演示真正响应的快捷键清单：右侧「操作指南」的「快捷键」页签照它画。
 *
 * 这里只负责「说明」——按键的响应在 `editor/EditorView`（编辑器）与 `editor/Slideshow`（演示）
 * 的键盘处理里。应用级测试逐条按下清单里的按键、断言对应的命令确实被调到，所以清单里不会
 * 出现其实没接的按键；反过来新接了快捷键要在这里补一行。
 */

/** 一条快捷键：`id` 对应词条 `panel.shortcut.<id>`，`combo` 是按键组合。 */
export interface Shortcut {
  id: string;
  /**
   * 按键组合。`mod` 在 macOS 上是 ⌘、其余平台是 Ctrl（代码里统一按「Meta 或 Ctrl」响应）；
   * 其余记号是小写的键名（`z`、`arrowright`、`enter`…）。
   */
  combo: readonly string[];
}

/** 编辑器里的快捷键（演示期间不响应）。 */
export const EDITOR_SHORTCUTS: readonly Shortcut[] = [
  { id: "delete", combo: ["delete"] },
  { id: "delete", combo: ["backspace"] },
  { id: "undo", combo: ["mod", "z"] },
  { id: "redo", combo: ["mod", "shift", "z"] },
  { id: "redo", combo: ["mod", "y"] },
  { id: "copy", combo: ["mod", "c"] },
  { id: "cut", combo: ["mod", "x"] },
  { id: "paste", combo: ["mod", "v"] },
  { id: "duplicate", combo: ["mod", "d"] },
  { id: "selectAll", combo: ["mod", "a"] },
  { id: "group", combo: ["mod", "g"] },
  { id: "ungroup", combo: ["mod", "shift", "g"] },
  { id: "nudge", combo: ["arrowleft"] },
  { id: "nudge", combo: ["arrowright"] },
  { id: "nudge", combo: ["arrowup"] },
  { id: "nudge", combo: ["arrowdown"] },
  { id: "nudgeBig", combo: ["shift", "arrowleft"] },
  { id: "nudgeBig", combo: ["shift", "arrowright"] },
  { id: "nudgeBig", combo: ["shift", "arrowup"] },
  { id: "nudgeBig", combo: ["shift", "arrowdown"] },
  { id: "editText", combo: ["enter"] },
  { id: "editText", combo: ["f2"] },
  { id: "deselect", combo: ["escape"] },
];

/** 幻灯片演示里的快捷键。 */
export const SLIDESHOW_SHORTCUTS: readonly Shortcut[] = [
  { id: "slideNext", combo: ["arrowright"] },
  { id: "slideNext", combo: ["arrowdown"] },
  { id: "slideNext", combo: ["pagedown"] },
  { id: "slideNext", combo: ["space"] },
  { id: "slideNext", combo: ["enter"] },
  { id: "slidePrev", combo: ["arrowleft"] },
  { id: "slidePrev", combo: ["arrowup"] },
  { id: "slidePrev", combo: ["pageup"] },
  { id: "slidePrev", combo: ["backspace"] },
  { id: "slideExit", combo: ["escape"] },
];

/** 按功能归并后的一行：一个动作对应几种按法。 */
export interface ShortcutRow {
  id: string;
  /** 每种按法的按键组合。 */
  combos: readonly (readonly string[])[];
}

/** 把清单按动作归并（保持首次出现的顺序）。 */
export function groupShortcuts(shortcuts: readonly Shortcut[]): ShortcutRow[] {
  const rows: Array<{ id: string; combos: Array<readonly string[]> }> = [];
  for (const { id, combo } of shortcuts) {
    const row = rows.find((candidate) => candidate.id === id);
    if (row) row.combos.push(combo);
    else rows.push({ id, combos: [combo] });
  }
  return rows;
}

/** 两个平台写法相同的键名。 */
const COMMON_KEYS: Record<string, string> = {
  escape: "Esc",
  space: "Space",
  tab: "Tab",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  delete: "Delete",
  insert: "Insert",
};
/** macOS 的符号写法。 */
const MAC_KEYS: Record<string, string> = {
  ...COMMON_KEYS,
  mod: "⌘",
  shift: "⇧",
  alt: "⌥",
  arrowup: "↑",
  arrowdown: "↓",
  arrowleft: "←",
  arrowright: "→",
  enter: "↵",
  backspace: "⌫",
};
/** 其余平台的文字写法。 */
const TEXT_KEYS: Record<string, string> = {
  ...COMMON_KEYS,
  mod: "Ctrl",
  shift: "Shift",
  alt: "Alt",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  enter: "Enter",
  backspace: "Backspace",
};
/** 修饰键的书写顺序：Windows / Linux 习惯 Ctrl 在前，macOS 的习惯是 ⇧ ⌥ ⌘（离字母键越近越靠右）。 */
const MODIFIER_ORDER = { mac: ["shift", "alt", "mod"], text: ["mod", "alt", "shift"] };

/** 识别平台要用的那几个浏览器字段（`userAgentData` 只有 Chromium 系的浏览器有）。 */
export interface PlatformInfo {
  userAgent: string;
  userAgentData?: { platform?: string };
}

/** 是不是 macOS：优先看 `userAgentData.platform`（Chrome / Edge），没有再看 `userAgent`。 */
export function isMacPlatform(nav: PlatformInfo = navigator): boolean {
  const platform = nav.userAgentData?.platform;
  if (typeof platform === "string" && platform) return /mac/i.test(platform);
  return /Mac|iPhone|iPad/i.test(nav.userAgent);
}

/** 一个键在给定平台上的写法。 */
export function formatKey(token: string, isMac: boolean): string {
  const table = isMac ? MAC_KEYS : TEXT_KEYS;
  if (Object.hasOwn(table, token)) return table[token];
  return token.length === 1 ? token.toUpperCase() : token.replace(/^f(\d+)$/, "F$1").toUpperCase();
}

/**
 * 一个按键组合的写法：修饰键在前（顺序按平台习惯），键与键之间空一格
 * （macOS 写 `⇧ ⌘ Z`，其余平台写 `Ctrl Shift Z`）。
 */
export function formatCombo(combo: readonly string[], isMac: boolean): string {
  const order = isMac ? MODIFIER_ORDER.mac : MODIFIER_ORDER.text;
  const rank = (token: string) => {
    const index = order.indexOf(token);
    return index === -1 ? order.length : index;
  };
  return combo
    .map((token, index) => ({ token, index }))
    .sort((a, b) => rank(a.token) - rank(b.token) || a.index - b.index)
    .map(({ token }) => formatKey(token, isMac))
    .join(" ");
}
