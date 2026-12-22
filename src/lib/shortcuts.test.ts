import { describe, expect, it } from "vitest";

import {
  EDITOR_SHORTCUTS,
  SLIDESHOW_SHORTCUTS,
  formatCombo,
  formatKey,
  groupShortcuts,
  isMacPlatform,
} from "./shortcuts";

describe("快捷键清单", () => {
  it("按动作归并：同一动作的几种按法并成一行，顺序按首次出现", () => {
    const rows = groupShortcuts([
      { id: "redo", combo: ["mod", "shift", "z"] },
      { id: "undo", combo: ["mod", "z"] },
      { id: "redo", combo: ["mod", "y"] },
    ]);
    expect(rows).toEqual([
      {
        id: "redo",
        combos: [
          ["mod", "shift", "z"],
          ["mod", "y"],
        ],
      },
      { id: "undo", combos: [["mod", "z"]] },
    ]);
  });

  it("清单里的动作都有对应的词条，按键记号都是认识的", () => {
    const known = new Set([
      "mod",
      "1",
      "2",
      "shift",
      "alt",
      "enter",
      "escape",
      "delete",
      "backspace",
      "space",
      "tab",
      "pageup",
      "pagedown",
      "home",
      "end",
      "arrowup",
      "arrowdown",
      "arrowleft",
      "arrowright",
    ]);
    const isKey = (token: string) =>
      known.has(token) || /^[a-z]$/.test(token) || /^f\d{1,2}$/.test(token);
    for (const { id, combo } of [...EDITOR_SHORTCUTS, ...SLIDESHOW_SHORTCUTS]) {
      expect(id, "动作标识是驼峰小写英文").toMatch(/^[a-z][A-Za-z]*$/);
      expect(combo.length).toBeGreaterThan(0);
      for (const token of combo) expect(isKey(token), `${id}: ${token}`).toBe(true);
      // 修饰键只出现在最前面
      const firstKey = combo.findIndex((token) => token !== "mod" && token !== "shift");
      expect(combo.slice(firstKey).some((token) => token === "mod" || token === "shift")).toBe(
        false,
      );
    }
  });

  it("编辑器与演示的清单里没有同一个动作", () => {
    const editor = new Set(EDITOR_SHORTCUTS.map((item) => item.id));
    for (const item of SLIDESHOW_SHORTCUTS) {
      expect(editor.has(item.id)).toBe(false);
    }
  });
});

describe("按键写法", () => {
  it("macOS 用符号，其余平台用文字", () => {
    expect(formatCombo(["shift", "2"], true)).toBe("⇧ 2");
    expect(formatCombo(["shift", "1"], false)).toBe("Shift 1");
    expect(formatCombo(["mod", "shift", "z"], true)).toBe("⇧ ⌘ Z");
    expect(formatCombo(["mod", "shift", "z"], false)).toBe("Ctrl Shift Z");
    expect(formatCombo(["shift", "mod", "g"], false)).toBe("Ctrl Shift G");
    expect(formatCombo(["mod", "c"], true)).toBe("⌘ C");
    expect(formatCombo(["mod", "c"], false)).toBe("Ctrl C");
    expect(formatCombo(["shift", "arrowleft"], true)).toBe("⇧ ←");
    expect(formatCombo(["shift", "arrowleft"], false)).toBe("Shift Left");
  });

  it("字母大写、功能键保留编号、方向键是箭头", () => {
    expect(formatKey("a", true)).toBe("A");
    expect(formatKey("f2", true)).toBe("F2");
    expect(formatKey("delete", true)).toBe("⌦");
    expect(formatKey("escape", false)).toBe("Esc");
    expect(formatKey("space", false)).toBe("Space");
    expect(formatKey("pageup", false)).toBe("PageUp");
    expect(formatKey("arrowdown", true)).toBe("↓");
  });

  it("识别 macOS：优先看 userAgentData.platform，没有再看 userAgent", () => {
    expect(isMacPlatform({ userAgent: "Mozilla/5.0 (Macintosh) Safari" })).toBe(true);
    expect(isMacPlatform({ userAgent: "Mozilla/5.0 (Windows NT 10.0)" })).toBe(false);
    expect(
      isMacPlatform({
        userAgent: "Mozilla/5.0 (Windows NT 10.0)",
        userAgentData: { platform: "macOS" },
      }),
    ).toBe(true);
    expect(
      isMacPlatform({ userAgent: "Mozilla/5.0 (Macintosh)", userAgentData: { platform: "Win32" } }),
    ).toBe(false);
  });
});
