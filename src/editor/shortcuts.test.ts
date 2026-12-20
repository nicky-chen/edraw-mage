import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getAppInfo } from "@/lib/ipc";

import { matchesShortcut, type ShortcutSpec, shortcutLabel, SHORTCUTS } from "./shortcuts";

vi.mock("@/lib/ipc", () => ({ getAppInfo: vi.fn() }));

const key = (key: string, extra: Partial<Parameters<typeof matchesShortcut>[0]> = {}) => ({
  key,
  metaKey: false,
  ctrlKey: false,
  shiftKey: false,
  ...extra,
});

describe("shortcuts · 提示文案", () => {
  it("macOS 用符号连写，其他平台用加号", () => {
    expect(shortcutLabel("undo", "⌘")).toBe("⌘Z");
    expect(shortcutLabel("redo", "⌘")).toBe("⌘⇧Z");
    expect(shortcutLabel("delete", "⌘")).toBe("⌫");
    expect(shortcutLabel("present", "⌘")).toBe("⇧F5");
    expect(shortcutLabel("focusMode", "⌘")).toBe("⌃⌘F");
    expect(shortcutLabel("editTextAlt", "⌘")).toBe("F2");

    expect(shortcutLabel("undo", "Ctrl")).toBe("Ctrl+Z");
    expect(shortcutLabel("redo", "Ctrl")).toBe("Ctrl+Shift+Z");
    expect(shortcutLabel("delete", "Ctrl")).toBe("Backspace");
    expect(shortcutLabel("present", "Ctrl")).toBe("Shift+F5");
    expect(shortcutLabel("focusMode", "Ctrl")).toBe("Ctrl+Shift+F");
    expect(shortcutLabel("editText", "Ctrl")).toBe("Enter");
  });
});

describe("shortcuts · 按键匹配", () => {
  it("⌘ 与 Ctrl 都算主修饰键，Shift 必须与表里一致", () => {
    expect(matchesShortcut(key("z", { metaKey: true }), "undo", true)).toBe(true);
    expect(matchesShortcut(key("z", { ctrlKey: true }), "undo", true)).toBe(true);
    expect(matchesShortcut(key("Z", { metaKey: true, shiftKey: true }), "redo", true)).toBe(true);
    expect(matchesShortcut(key("z", { metaKey: true, shiftKey: true }), "undo", true)).toBe(false);
    expect(matchesShortcut(key("y", { ctrlKey: true }), "redoAlt", true)).toBe(true);
    expect(matchesShortcut(key("y", { ctrlKey: true, shiftKey: true }), "redoAlt", true)).toBe(
      false,
    );
  });

  it("删除与进入编辑：不带修饰键才认", () => {
    expect(matchesShortcut(key("Backspace"), "delete", true)).toBe(true);
    expect(matchesShortcut(key("Backspace", { metaKey: true }), "delete", true)).toBe(false);
    expect(matchesShortcut(key("Enter"), "editText", true)).toBe(true);
    expect(matchesShortcut(key("F2"), "editTextAlt", true)).toBe(true);
  });

  it("专注模式 ⌃⌘F：Mac 上 Ctrl 与 ⌘ 一起按才算；其他平台 Ctrl+Shift+F（Ctrl+F 留给查找）", () => {
    expect(matchesShortcut(key("f", { ctrlKey: true, metaKey: true }), "focusMode", true)).toBe(
      true,
    );
    expect(matchesShortcut(key("f", { metaKey: true }), "focusMode", true)).toBe(false);
    expect(matchesShortcut(key("f", { ctrlKey: true }), "focusMode", true)).toBe(false);
    expect(matchesShortcut(key("f", { ctrlKey: true, shiftKey: true }), "focusMode", false)).toBe(
      true,
    );
    expect(matchesShortcut(key("f", { ctrlKey: true }), "focusMode", false)).toBe(false);
    expect(matchesShortcut(key("f", { shiftKey: true }), "present", true)).toBe(false);
    expect(matchesShortcut(key("F5", { shiftKey: true }), "present", true)).toBe(true);
  });

  it("表里每一项的主键互不重复到会撞车：同键的组合靠修饰键区分", () => {
    const seen = new Set<string>();
    for (const [id, spec] of Object.entries(SHORTCUTS) as Array<[string, ShortcutSpec]>) {
      const signature = `${spec.key}|${Boolean(spec.mod)}|${Boolean(spec.shift)}|${Boolean(spec.ctrl)}`;
      expect(seen.has(signature), `${id} 与另一项完全相同`).toBe(false);
      seen.add(signature);
    }
  });
});

describe("shortcuts · 平台", () => {
  beforeEach(() => {
    vi.mocked(getAppInfo).mockReset();
  });

  it("app_info 回来之前按浏览器环境显示，回来之后以它为准", async () => {
    vi.mocked(getAppInfo).mockResolvedValue({ version: "0.1.0", os: "macos", arch: "aarch64" });
    // 平台记在模块里：每条用例都从一份新的模块开始
    vi.resetModules();
    const { useModifier } = await import("./shortcuts");
    const view = renderHook(() => useModifier());
    // jsdom 的环境不是 Mac：先显示 Ctrl
    expect(view.result.current).toBe("Ctrl");
    await act(async () => {});
    expect(view.result.current).toBe("⌘");
  });

  it("取不到平台信息时保持按浏览器环境显示", async () => {
    vi.mocked(getAppInfo).mockRejectedValue(new Error("offline"));
    vi.resetModules();
    const { useModifier } = await import("./shortcuts");
    const view = renderHook(() => useModifier());
    await act(async () => {});
    expect(view.result.current).toBe("Ctrl");
  });
});
