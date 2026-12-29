import { useEffect, useSyncExternalStore } from "react";

import { getAppInfo } from "@/lib/ipc";

import {
  formatSpec,
  matchesSpec,
  type ShortcutKeyState,
  type ShortcutSpec,
} from "@/lib/shortcutFormat";

export type { ShortcutSpec } from "@/lib/shortcutFormat";

/**
 * 快捷键表：菜单里的快捷键提示和编辑器的键盘处理共用这一份，两边不会对不上。
 * 每一项是「按键 + 修饰键」的组合；显示与匹配的机制在 `lib/shortcutFormat`（与排列类快捷键同一套）。
 */

export const SHORTCUTS = {
  undo: { key: "z", mod: true },
  redo: { key: "z", mod: true, shift: true },
  redoAlt: { key: "y", mod: true },
  cut: { key: "x", mod: true },
  copy: { key: "c", mod: true },
  paste: { key: "v", mod: true },
  duplicate: { key: "d", mod: true },
  selectAll: { key: "a", mod: true },
  group: { key: "g", mod: true },
  ungroup: { key: "g", mod: true, shift: true },
  delete: { key: "Backspace" },
  deleteAlt: { key: "Delete" },
  editText: { key: "Enter" },
  editTextAlt: { key: "F2" },
  /** 从当前页开始放映。 */
  present: { key: "F5", shift: true },
  print: { key: "p", mod: true },
  quickSearch: { key: "k", mod: true },
  fitContent: { key: "1", shift: true },
  fitSelection: { key: "2", shift: true },
  /** 专注模式。 */
  focusMode: { key: "f", mod: true, ctrl: true },
  /**
   * 页面导航：后退 / 前进一页（跨页跳转）。⌘[ / ⌘] 已归「下移 / 上移一层」，Alt + 方向键是接图形；
   * ⌘⌥← / ⌘⌥→ 在 macOS 的 Chrome 系浏览器里是「切换标签页」（页面拦不住）、KDE 上 Ctrl+Alt+← / →
   * 切虚拟桌面，所以这一对用 ⌘⌥[ / ⌘⌥]：贴近浏览器「⌘[ / ⌘]」的前进后退习惯，全平台没有占用。
   */
  navBack: { key: "[", mod: true, alt: true },
  navForward: { key: "]", mod: true, alt: true },
} as const satisfies Record<string, ShortcutSpec>;

export type ShortcutId = keyof typeof SHORTCUTS;

/** 快捷键提示里的主修饰键。 */
export type Modifier = "⌘" | "Ctrl";

/** 按键状态是不是这个快捷键（机制与排列类快捷键共用）。 */
export function matchesShortcut(
  event: ShortcutKeyState,
  id: ShortcutId,
  mac: boolean,
): boolean {
  return matchesSpec(event, SHORTCUTS[id], mac);
}

/** 快捷键的提示文字：macOS 用符号连写（⇧⌘Z），其他平台用加号（Ctrl+Shift+Z）。 */
export function shortcutLabel(id: ShortcutId, mod: Modifier): string {
  return formatSpec(SHORTCUTS[id], mod === "⌘");
}

// ---- 平台：决定显示 ⌘ 还是 Ctrl ----

/** `app_info` 回来之前不知道平台（null）；之后以它为准。 */
let mac: boolean | null = null;
let asked = false;
const listeners = new Set<() => void>();

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** 浏览器环境里的粗略判断：`app_info` 回来之前先按它显示。 */
function guessMac(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/.test(`${navigator.platform} ${navigator.userAgent}`);
}

function askPlatform() {
  if (asked) return;
  asked = true;
  getAppInfo()
    .then((info) => {
      mac = info.os === "macos";
      listeners.forEach((listener) => listener());
    })
    .catch(() => undefined);
}

/** 当前是不是 macOS（键盘处理用；`app_info` 回来之前按浏览器环境猜）。 */
export function isMacPlatform(): boolean {
  return mac ?? guessMac();
}

/** 快捷键提示里的主修饰键：macOS 显示 ⌘，其他平台显示 Ctrl；`app_info` 回来后跟着更新。 */
export function useModifier(): Modifier {
  useSyncExternalStore(
    subscribe,
    () => mac,
    () => mac,
  );
  useEffect(() => {
    askPlatform();
  }, []);
  return isMacPlatform() ? "⌘" : "Ctrl";
}
