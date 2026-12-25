import { renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { changeLanguage } from "@/i18n";
import { makeActions, testScene } from "@/ribbon/testActions";
import { useMacMenu } from "./useMacMenu";

const native = vi.hoisted(() => ({
  items: new Map<string, { action: () => void; enabled: boolean; checked?: boolean }>(),
  installed: false,
  windows: [] as string[][],
  labels: new Map<string, string>(),
}));
vi.mock("./shortcuts", () => ({ isMacPlatform: () => true }));
vi.mock("@tauri-apps/api/menu", () => {
  class MenuItem {
    static async new(opts: {
      text: string;
      action: () => void;
      enabled: boolean;
      checked?: boolean;
    }) {
      native.items.set(opts.text, opts);
      return new this(opts);
    }
    constructor(public opts: { enabled: boolean; checked?: boolean }) {}
    async setText() {}
    async setEnabled(on: boolean) {
      this.opts.enabled = on;
    }
    async setChecked(on: boolean) {
      this.opts.checked = on;
    }
  }
  class CheckMenuItem extends MenuItem {}
  class PredefinedMenuItem {
    constructor(public item: string) {}
    static async new(opts: { item: string; text?: string }) {
      const handle = new PredefinedMenuItem(opts.item);
      if (opts.text) await handle.setText(opts.text);
      return handle;
    }
    async setText(text: string) { native.labels.set(this.item, text); }
  }
  class Submenu {
    static async new(opts: { items?: PredefinedMenuItem[] }) {
      if (opts.items) native.windows.push(opts.items.map(item => item.item));
      return new Submenu();
    }
    async text() { return "Window"; }
    async setText() {}
    async insert() {}
    async append() {}
  }
  class Menu {
    static async default() {
      return new Menu();
    }
    async items() {
      return Array.from({ length: 6 }, () => new Submenu());
    }
    async remove() {}
    async insert() {}
    async close() {}
    constructor(public system = false) {}
    async setAsAppMenu() {
      native.installed = !this.system;
      return new Menu(!this.system);
    }
  }
  return { Menu, MenuItem, CheckMenuItem, Submenu, PredefinedMenuItem };
});

it("原生菜单切换到最新文档，输入框、模态窗、手势和离开编辑器时不向画布发命令", async () => {
  vi.stubGlobal("isTauri", true);
  const input = document.createElement("input");
  const modal = document.createElement("div");
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  document.body.append(input);
  try {
    await changeLanguage("zh");
    const extras = { settings: vi.fn(), table: vi.fn(), help: vi.fn() };
    const first = makeActions();
    const stepDocument = vi.fn();
    const second = makeActions({ scene: testScene({ selection: { ids: ["e1"] } }), zoom: 1.5 });
    const { rerender, unmount } = renderHook(
      (a) =>
        useMacMenu(a, { ...extras, stepDocument: a === second ? stepDocument : undefined }, false),
      {
        initialProps: first,
      },
    );
    await waitFor(() => expect(native.installed).toBe(true));
    await waitFor(() => expect(native.windows).toEqual([["Minimize", "Maximize"], ["Minimize", "Maximize"]]));
    expect(native.labels.get("Minimize")).toBe("最小化");
    expect(native.labels.get("Maximize")).toBe("缩放");
    const undo = native.items.get("撤销")!.action;
    const copy = native.items.get("复制")!;
    expect(copy.enabled).toBe(false);
    const previous = native.items.get("显示上一个文档")!;
    const next = native.items.get("显示下一个文档")!;
    expect(previous.enabled).toBe(false);
    expect(next.enabled).toBe(false);
    next.action();
    expect(stepDocument).not.toHaveBeenCalled();
    undo();
    expect(first.undo).toHaveBeenCalledOnce();
    rerender(second);
    await waitFor(() => expect(copy.enabled).toBe(true));
    expect(native.items.get("150%")?.checked).toBe(true);
    expect(previous.enabled && next.enabled).toBe(true);
    previous.action();
    next.action();
    expect(stepDocument.mock.calls).toEqual([[-1], [1]]);
    undo();
    expect(second.undo).toHaveBeenCalledOnce();
    input.focus();
    next.action();
    expect(stepDocument).toHaveBeenCalledTimes(2);
    undo();
    await waitFor(() => expect(native.installed).toBe(false));
    input.blur();
    await waitFor(() => expect(native.installed).toBe(true));
    await changeLanguage("en");
    rerender(second);
    await waitFor(() => expect(native.labels.get("Maximize")).toBe("Zoom"));
    await changeLanguage("zh");
    rerender(second);
    await waitFor(() => expect(native.labels.get("Maximize")).toBe("缩放"));
    expect(native.windows).toHaveLength(2);
    document.body.append(modal);
    undo();
    modal.remove();
    rerender(makeActions({ scene: testScene({ gesture_token: "drag" }) }));
    undo();
    rerender(second);
    unmount();
    undo();
    await waitFor(() => expect(native.installed).toBe(false));
    expect(first.undo).toHaveBeenCalledOnce();
    expect(second.undo).toHaveBeenCalledOnce();
  } finally {
    input.remove();
    modal.remove();
    vi.unstubAllGlobals();
  }
});
