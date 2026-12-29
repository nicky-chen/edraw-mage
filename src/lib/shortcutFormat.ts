/**
 * 快捷键的公共机制：键名写法、按键匹配与组合的显示文字。
 *
 * 编辑器与演示的快捷键（`editor/shortcuts.ts`）、排列类快捷键（`lib/styleOptions.ts`）与
 * 操作指南里的清单（`lib/shortcuts.ts`）共用这一份，三处的判定与写法不会各走各的。
 * 各表只登记「按键 + 修饰键」，显示与匹配都从这里取。
 */

/** 一条快捷键：主键 + 修饰键。`ctrl` 是 macOS 上多按一个 ⌃（其他平台并入 Shift）。 */
export interface ShortcutSpec {
  /** 主键：`KeyboardEvent.key` 的小写形式（功能键按原名，如 `F5`、`Enter`）。 */
  key: string;
  /** 带主修饰键：macOS 上是 ⌘，其他平台是 Ctrl。 */
  mod?: boolean;
  shift?: boolean;
  /** 再多按一个键：macOS 上是 ⌃；其他平台的主修饰键本来就是 Ctrl，改认 Shift。 */
  ctrl?: boolean;
  /** 再多按 Alt（macOS 上是 ⌥）。 */
  alt?: boolean;
}

/** 一次按键里与匹配有关的那几个字段（`KeyboardEvent` 的子集，方便测试）。 */
export interface ShortcutKeyState {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  /** 有没有按 Alt（不给按没按算：老调用方没有这个字段）。 */
  altKey?: boolean;
  /** 物理键位（`event.code`）：按着 ⌥ 时 macOS 把 `key` 报成 ⌥ 变出来的字符（⌥[ 是 “），靠它认回去。 */
  code?: string;
}

/** 物理键位 → 不加 ⌥ 时的字符（US 布局）：字母、数字与标点。 */
const CODE_CHARS: Record<string, string> = {
  bracketleft: "[",
  bracketright: "]",
  semicolon: ";",
  quote: "'",
  comma: ",",
  period: ".",
  slash: "/",
  backslash: "\\",
  minus: "-",
  equal: "=",
};

function keyFromCode(code?: string): string | null {
  if (!code) return null;
  const letter = /^Key([A-Z])$/.exec(code)?.[1] ?? /^Digit([0-9])$/.exec(code)?.[1];
  return letter ? letter.toLowerCase() : (CODE_CHARS[code.toLowerCase()] ?? null);
}

/** macOS 上的符号写法。 */
const MAC_KEYS: Record<string, string> = {
  backspace: "⌫",
  delete: "⌦",
  enter: "↵",
  escape: "Esc",
  space: "Space",
  tab: "Tab",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
};

/** 方向键的符号写法（菜单里的提示一直用箭头；操作指南在非 macOS 上写英文方向）。 */
const ARROWS: Record<string, string> = {
  arrowleft: "←",
  arrowright: "→",
  arrowup: "↑",
  arrowdown: "↓",
};

/** 其余平台的文字写法。 */
const TEXT_KEYS: Record<string, string> = {
  arrowleft: "Left",
  arrowright: "Right",
  arrowup: "Up",
  arrowdown: "Down",
  backspace: "Backspace",
  delete: "Delete",
  enter: "Enter",
  escape: "Esc",
  space: "Space",
  tab: "Tab",
  pageup: "PageUp",
  pagedown: "PageDown",
  home: "Home",
  end: "End",
  insert: "Insert",
};

/** 一个键在给定平台上的写法：已知的用符号 / 习惯写法，字母大写，功能键原样。 */
export function keyLabel(key: string, mac: boolean, symbolArrows = true): string {
  const lower = key.toLowerCase();
  if (symbolArrows && Object.hasOwn(ARROWS, lower)) return ARROWS[lower];
  const table = mac ? MAC_KEYS : TEXT_KEYS;
  if (Object.hasOwn(table, lower)) return table[lower];
  if (/^f\d+$/i.test(key)) return key.toUpperCase();
  return key.length === 1 ? key.toUpperCase() : key;
}

/**
 * 这次按键是不是这个快捷键。主修饰键 ⌘ 与 Ctrl 都认（与编辑器一贯的处理一致）；
 * 修饰键必须正好一致——多按了 Shift 就不算（`ctrl` 在非 macOS 上按 Shift 算）。
 * 带 ⌥ 的快捷键在 macOS 上 `key` 是 ⌥ 变出来的字符（⌥[ 报成 “），按物理键位（`code`）认回去。
 */
export function matchesSpec(event: ShortcutKeyState, spec: ShortcutSpec, mac: boolean): boolean {
  const wanted = spec.key.toLowerCase();
  const pressed = event.key.toLowerCase();
  const byCode = Boolean(spec.alt) && pressed !== wanted && keyFromCode(event.code) === wanted;
  if (pressed !== wanted && !byCode) return false;
  if (Boolean(spec.mod) !== (event.metaKey || event.ctrlKey)) return false;
  // Alt 只在快捷键自己要求时才算数（排列类快捷键多按了 Alt 照旧命中，见 styleOptions 的测试）
  if (spec.alt && !event.altKey) return false;
  const shift = Boolean(spec.shift) || Boolean(spec.ctrl && !mac);
  if (shift !== event.shiftKey) return false;
  // ⌃⌘F：macOS 上 Ctrl 与 ⌘ 要一起按着
  if (spec.ctrl && mac && !(event.ctrlKey && event.metaKey)) return false;
  return true;
}

/**
 * 快捷键的提示文字。macOS 用符号连写（`⇧⌘Z`，修饰键顺序按系统习惯：⌃ ⇧ ⌘），
 * 其余平台用加号（`Ctrl+Shift+Z`）。
 */
export function formatSpec(spec: ShortcutSpec, mac: boolean): string {
  const key = keyLabel(spec.key, mac);
  if (mac) {
    return `${spec.ctrl ? "⌃" : ""}${spec.alt ? "⌥" : ""}${spec.shift ? "⇧" : ""}${spec.mod ? "⌘" : ""}${key}`;
  }
  const parts = [
    spec.mod ? "Ctrl" : null,
    spec.alt ? "Alt" : null,
    spec.shift || spec.ctrl ? "Shift" : null,
  ].filter(Boolean);
  return [...parts, key].join("+");
}