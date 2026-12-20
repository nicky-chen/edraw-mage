import { useEffect, useSyncExternalStore } from "react";

import { getAppInfo } from "@/lib/ipc";

/**
 * 快捷键表：菜单里的快捷键提示和编辑器的键盘处理共用这一份，两边不会对不上。
 * 每一项是「按键 + 修饰键」的组合；提示文案按平台格式化（macOS 显示 ⌘ / ⇧ / ⌃，其他平台显示 Ctrl / Shift）。
 */
export interface ShortcutSpec {
  /** 主键：`KeyboardEvent.key` 的小写形式（功能键按原名，如 `F5`、`Enter`）。 */
  key: string;
  /** 带主修饰键：macOS 上是 ⌘，其他平台是 Ctrl。 */
  mod?: boolean;
  shift?: boolean;
  /** 再多按一个键：macOS 上是 ⌃（专注模式 ⌃⌘F）；其他平台的主修饰键本来就是 Ctrl，改认 Shift
   *  （Ctrl+Shift+F——Ctrl+F 留给查找）。 */
  ctrl?: boolean;
}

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
  /** 专注模式。 */
  focusMode: { key: "f", mod: true, ctrl: true },
} as const satisfies Record<string, ShortcutSpec>;

export type ShortcutId = keyof typeof SHORTCUTS;

/** 快捷键提示里的主修饰键。 */
export type Modifier = "⌘" | "Ctrl";

type KeyState = Pick<KeyboardEvent, "key" | "metaKey" | "ctrlKey" | "shiftKey">;

/** 按键状态是不是这个快捷键。主修饰键 ⌘ 与 Ctrl 都认（与编辑器一直以来的处理一致）。 */
export function matchesShortcut(event: KeyState, id: ShortcutId, mac: boolean): boolean {
  const spec: ShortcutSpec = SHORTCUTS[id];
  if (event.key.toLowerCase() !== spec.key.toLowerCase()) return false;
  if (Boolean(spec.mod) !== (event.metaKey || event.ctrlKey)) return false;
  // Shift：表里写了 shift 的，或其他平台上的 ctrl（Ctrl+Shift+F）
  if ((Boolean(spec.shift) || Boolean(spec.ctrl && !mac)) !== event.shiftKey) return false;
  // ⌃⌘F：Mac 上 Ctrl 与 ⌘ 要一起按着
  if (spec.ctrl && mac && !(event.ctrlKey && event.metaKey)) return false;
  return true;
}

/** 快捷键的提示文案：macOS 用符号连写（⌘⇧Z），其他平台用加号（Ctrl+Shift+Z）。 */
export function shortcutLabel(id: ShortcutId, mod: Modifier): string {
  const spec: ShortcutSpec = SHORTCUTS[id];
  const mac = mod === "⌘";
  const key = mac && spec.key === "Backspace" ? "⌫" : mac && spec.key === "Delete" ? "⌦" : spec.key;
  // 主键按大写显示；功能键（F5 / Enter / Backspace）保留原名
  const shown =
    /^f\d+$/i.test(key) || key === "Enter" || key === "Backspace" ? key : key.toUpperCase();
  const parts = [
    spec.ctrl && mac ? "⌃" : null,
    spec.mod ? mod : null,
    spec.shift || (spec.ctrl && !mac) ? (mac ? "⇧" : "Shift") : null,
  ].filter(Boolean);
  return parts.join(mac ? "" : "+") + (parts.length > 0 && !mac ? "+" : "") + shown;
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
