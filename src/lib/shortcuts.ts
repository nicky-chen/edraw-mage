/**
 * 编辑器与幻灯片演示真正响应的快捷键清单：右侧「操作指南」的「快捷键」页签照它画。
 *
 * 这里只负责「说明」——按键的响应在 `editor/EditorView`（编辑器）与 `editor/Slideshow`（演示）
 * 的键盘处理里。应用级测试逐条按下清单里的按键、断言对应的命令确实被调到，所以清单里不会
 * 出现其实没接的按键；反过来新接了快捷键要在这里补一行。
 */

import type { BranchAction } from "./types/bindings/BranchAction";
import { keyLabel } from "@/lib/shortcutFormat";

/** 一条快捷键：`id` 对应词条 `panel.shortcut.<id>`，`combo` 是按键组合。 */
export interface Shortcut {
  id: string;
  /**
   * 按键组合。`mod` 在 macOS 上是 ⌘、其余平台是 Ctrl（代码里统一按「Meta 或 Ctrl」响应）；
   * 其余记号是小写的键名（`z`、`arrowright`、`enter`…）。
   */
  combo: readonly string[];
}

/** 画布、文字编辑、功能区提示和操作指南共用同一份按键映射。 */
export const FORMAT_KEYS = { bold: "b", italic: "i", underline: "u" } as const;
export type FormatShortcutField = keyof typeof FORMAT_KEYS;

export function formatKeys(field: string) {
  if (!Object.hasOwn(FORMAT_KEYS, field)) return undefined;
  const id = field as FormatShortcutField;
  const key = FORMAT_KEYS[id];
  return { label: commandKeys(id), aria: `Control+${key} Meta+${key}` };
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
  { id: "neighbor", combo: ["mod", "arrowup"] },
  { id: "neighbor", combo: ["mod", "arrowright"] },
  { id: "neighbor", combo: ["mod", "arrowdown"] },
  { id: "neighbor", combo: ["mod", "arrowleft"] },
  { id: "addNeighbor", combo: ["alt", "arrowup"] },
  { id: "addNeighbor", combo: ["alt", "arrowright"] },
  { id: "addNeighbor", combo: ["alt", "arrowdown"] },
  { id: "addNeighbor", combo: ["alt", "arrowleft"] },
  ...Object.entries(FORMAT_KEYS).map(([id, key]) => ({ id, combo: ["mod", key] })),
  { id: "editText", combo: ["enter"] },
  { id: "editText", combo: ["f2"] },
  { id: "deselect", combo: ["escape"] },
  { id: "print", combo: ["mod", "p"] },
  { id: "quickSearch", combo: ["mod", "k"] },
  { id: "fitContent", combo: ["shift", "1"] },
  { id: "fitSelection", combo: ["shift", "2"] },
  { id: "navBack", combo: ["mod", "alt", "arrowleft"] },
  { id: "navForward", combo: ["mod", "alt", "arrowright"] },
  { id: "cycleShape", combo: ["tab"] },
  { id: "cycleShape", combo: ["shift", "tab"] },
  { id: "wakeAi", combo: ["space", "space"] },
];

export const PASTE_SPECIAL = "mod+alt+v";

export function commandKeys(
  id:
    | FormatShortcutField
    | "print"
    | "copy"
    | "cut"
    | "paste"
    | "pasteSpecial"
    | "group"
    | "ungroup"
    | "selectAll",
  mac = isMacPlatform(),
) {
  const combo =
    id === "pasteSpecial"
      ? PASTE_SPECIAL.split("+")
      : EDITOR_SHORTCUTS.find((s) => s.id === id)?.combo;
  return combo ? formatCombo(combo, mac).replaceAll(" ", mac ? "" : "+") : "";
}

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
  { id: "laser", combo: ["l"] },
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

/** 修饰键在操作指南里的符号 / 文字（普通键交给共用机制 `keyLabel`）。 */
const MODIFIERS: Record<string, [string, string]> = {
  mod: ["⌘", "Ctrl"],
  shift: ["⇧", "Shift"],
  alt: ["⌥", "Alt"],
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

/** 一个键在给定平台上的写法：普通键交给共用机制；操作指南在 macOS 写箭头、其余平台写英文方向。 */
export function formatKey(token: string, isMac: boolean): string {
  const modifier = MODIFIERS[token];
  if (modifier) return isMac ? modifier[0] : modifier[1];
  return keyLabel(token, isMac, isMac);
}

/**
 * 一个按键组合的写法：修饰键在前（顺序按平台习惯），键与键之间空一格
 * （macOS 写 `⇧ ⌘ Z`，其余平台写 `Ctrl Shift Z`）。
 */
export function formatCombo(combo: readonly string[], isMac: boolean): string {
  if (combo.length === 2 && combo.every((key) => key === "space"))
    return formatKey("space", isMac) + " × 2";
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

/** 只在树形文档选中单个节点时接管。工具栏与表单中的 Tab 保持原行为。 */
const branchKeys: ReadonlyArray<Shortcut & { action: BranchAction }> = [
  { id: "treeChild", action: "child", combo: ["tab"] },
  { id: "treeParent", action: "parent", combo: ["shift", "tab"] },
  { id: "treeSibling", action: "sibling", combo: ["enter"] },
  { id: "treeBefore", action: "before", combo: ["shift", "enter"] },
];
function treeDocument(category?: string) {
  return category === "mindmap" || category === "org";
}
export function branchShortcut(category: string | undefined, key: string, shift: boolean) {
  if (!treeDocument(category)) return;
  return branchKeys.find(
    (row) => row.combo.at(-1) === key.toLowerCase() && row.combo.includes("shift") === shift,
  )?.action;
}
export function workspaceShortcuts(category?: string): readonly Shortcut[] {
  return treeDocument(category)
    ? [
        ...branchKeys,
        ...EDITOR_SHORTCUTS.filter((row) => row.id !== "editText" || row.combo[0] !== "enter"),
      ]
    : EDITOR_SHORTCUTS;
}
