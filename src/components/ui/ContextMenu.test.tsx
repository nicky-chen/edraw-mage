import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ContextMenu, menuSeparator, tidyMenuRows, type ContextMenuEntry } from "./ContextMenu";

const entry = (id: string, extra: Partial<Extract<ContextMenuEntry, { kind: "item" }>> = {}) => ({
  kind: "item" as const,
  id,
  label: id.toUpperCase(),
  onPick: vi.fn(),
  ...extra,
});

function renderMenu(items: ContextMenuEntry[], anchor = { x: 100, y: 100 }) {
  const onClose = vi.fn();
  const view = render(
    <ContextMenu label="测试菜单" anchor={anchor} items={items} onClose={onClose} />,
  );
  return { view, onClose, menu: screen.getByRole("menu", { name: "测试菜单" }) };
}

/** 焦点所在的菜单项（没有就报错）。 */
const focused = () => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !active.dataset.menuId)
    throw new Error("焦点不在菜单项上");
  return active;
};

/** 指针从 `from` 挪到 `to` 上：React 的进出事件靠 `pointerout` 的 relatedTarget 推出来。 */
function pointerTo(from: Element | null, to: Element) {
  fireEvent.pointerOut(from ?? document.body, { relatedTarget: to });
}

describe("ContextMenu · 结构", () => {
  it("渲染 menu / menuitem / menuitemcheckbox / separator，勾选项带 aria-checked", () => {
    renderMenu([
      entry("cut"),
      { kind: "checkbox", id: "ruler", label: "标尺", checked: true, onPick: vi.fn() },
      { kind: "checkbox", id: "grid", label: "网格线", checked: false, onPick: vi.fn() },
      menuSeparator,
      entry("quit"),
    ]);
    expect(screen.getAllByRole("menuitem")).toHaveLength(2);
    expect(screen.getByRole("menuitemcheckbox", { name: "标尺" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menuitemcheckbox", { name: "网格线" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(screen.getAllByRole("separator")).toHaveLength(1);
  });

  it("智能分隔线：条件项是 false / null 时不占位，贴头、贴尾、相邻的分隔线只留一条", () => {
    expect(
      tidyMenuRows([
        menuSeparator,
        null,
        false,
        menuSeparator,
        entry("a"),
        undefined,
        menuSeparator,
        menuSeparator,
        entry("b"),
        menuSeparator,
      ]).map((row) => row.kind),
    ).toEqual(["item", "separator", "item"]);
    renderMenu([menuSeparator, menuSeparator, entry("a"), menuSeparator]);
    expect(screen.queryByRole("separator")).not.toBeInTheDocument();
  });

  it("有图标或勾选项时出左列（图标 / 勾选框占位），都没有时不出", () => {
    const plain = renderMenu([entry("a"), entry("b")]);
    expect(plain.menu.querySelectorAll(":scope > button > span")).toHaveLength(2);
    expect(plain.menu.querySelector("svg")).toBeNull();
  });

  it("左列：图标与勾选框各占一格，禁用项的图标跟着变灰", () => {
    const { menu } = renderMenu([
      entry("cut", { icon: "cut" }),
      { kind: "checkbox", id: "ruler", label: "标尺", checked: true, onPick: vi.fn() },
      entry("quit", { icon: "paste", disabled: true }),
    ]);
    const slots = menu.querySelectorAll(":scope > button > span:first-child");
    expect(slots).toHaveLength(3);
    expect(slots[0].querySelector("svg")).not.toBeNull();
    expect(slots[1].firstElementChild).toHaveClass("bg-primary");
    expect(slots[2].querySelector("svg")).toHaveClass("text-disabled");
  });

  it("禁用项带 aria-disabled，点了不执行", () => {
    const onPick = vi.fn();
    const { onClose } = renderMenu([entry("paste", { disabled: true, onPick })]);
    const paste = screen.getByRole("menuitem", { name: "PASTE" });
    expect(paste).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(paste);
    expect(onPick).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("ContextMenu · 选中与关闭", () => {
  it("点一项：先执行再关闭", () => {
    const onPick = vi.fn();
    const { onClose } = renderMenu([entry("copy", { onPick })]);
    fireEvent.click(screen.getByRole("menuitem", { name: "COPY" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("点外面关闭（事件照常往下传）；点里面不关", () => {
    const { onClose } = renderMenu([entry("a")]);
    const outside = document.createElement("button");
    document.body.append(outside);
    fireEvent.pointerDown(screen.getByRole("menuitem", { name: "A" }));
    expect(onClose).not.toHaveBeenCalled();
    // 外面的那一下没被拦：下面的元素照常收到
    const seen = vi.fn();
    outside.addEventListener("pointerdown", seen);
    fireEvent.pointerDown(outside);
    expect(seen).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    outside.remove();
  });

  it("Esc 只关菜单：按键不传到 window 上的其他快捷键", () => {
    const { onClose } = renderMenu([entry("a")]);
    const other = vi.fn();
    window.addEventListener("keydown", other);
    try {
      fireEvent.keyDown(focused(), { key: "Escape" });
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(other).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", other);
    }
  });

  it("窗口失焦关闭", () => {
    const { onClose } = renderMenu([entry("a")]);
    fireEvent(window, new Event("blur"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("菜单关闭时保留已经转入新输入框的焦点", () => {
    const opener = document.createElement("button");
    const input = document.createElement("input");
    document.body.append(opener, input);
    const view = render(
      <ContextMenu label="测试菜单" anchor={{ x: 0, y: 0 }} items={[entry("a")]}
        onClose={vi.fn()} returnFocusTo={{ current: opener }} />,
    );
    input.focus();
    view.unmount();
    expect(document.activeElement).toBe(input);
    opener.remove();
    input.remove();
  });

  it("关闭后焦点还给指定元素", () => {
    const target = document.createElement("div");
    target.tabIndex = -1;
    document.body.append(target);
    const view = render(
      <ContextMenu
        label="测试菜单"
        anchor={{ x: 0, y: 0 }}
        items={[entry("a")]}
        onClose={vi.fn()}
        returnFocusTo={{ current: target }}
      />,
    );
    expect(document.activeElement).not.toBe(target);
    view.unmount();
    expect(document.activeElement).toBe(target);
    target.remove();
  });
});

describe("ContextMenu · 键盘", () => {
  it("打开后焦点在第一个可用项上；↑ ↓ Home End 移动并跳过禁用项，方向键不外传", () => {
    renderMenu([entry("a", { disabled: true }), entry("b"), entry("c")]);
    expect(focused().dataset.menuId).toBe("b");
    const other = vi.fn();
    window.addEventListener("keydown", other);
    try {
      fireEvent.keyDown(document.activeElement ?? document, { key: "ArrowDown" });
      expect(focused().dataset.menuId).toBe("c");
      // 到尾再往下绕回第一个
      fireEvent.keyDown(focused(), { key: "ArrowDown" });
      expect(focused().dataset.menuId).toBe("b");
      fireEvent.keyDown(focused(), { key: "End" });
      expect(focused().dataset.menuId).toBe("c");
      fireEvent.keyDown(focused(), { key: "Home" });
      expect(focused().dataset.menuId).toBe("b");
      expect(other).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", other);
    }
  });

  it("Enter / Space 激活当前项", () => {
    const onPick = vi.fn();
    const { onClose } = renderMenu([entry("a"), entry("b", { onPick })]);
    fireEvent.keyDown(focused(), { key: "ArrowDown" });
    fireEvent.keyDown(focused(), { key: " " });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("Enter 激活：执行一次并关闭", () => {
    const onPick = vi.fn();
    const { onClose } = renderMenu([entry("a", { onPick })]);
    fireEvent.keyDown(focused(), { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("→ 展开子菜单并把焦点移进去，← 收回来；Esc 只关最上面的一层", () => {
    const { onClose } = renderMenu([
      entry("a"),
      {
        kind: "submenu",
        id: "paste",
        label: "粘贴",
        items: [entry("here", { label: "粘贴到此处" })],
      },
    ]);
    fireEvent.keyDown(focused(), { key: "ArrowDown" });
    expect(focused().dataset.menuId).toBe("paste");
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    fireEvent.keyDown(focused(), { key: "ArrowRight" });
    const menus = screen.getAllByRole("menu");
    expect(menus).toHaveLength(2);
    expect(focused().dataset.menuId).toBe("here");
    // 子菜单里按 Esc：只收子菜单，焦点回到父项，整份菜单还开着
    fireEvent.keyDown(focused(), { key: "Escape" });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(focused().dataset.menuId).toBe("paste");
    expect(onClose).not.toHaveBeenCalled();
    // 再展开，按 ← 收回
    fireEvent.keyDown(focused(), { key: "ArrowRight" });
    fireEvent.keyDown(focused(), { key: "ArrowLeft" });
    expect(screen.getAllByRole("menu")).toHaveLength(1);
    expect(focused().dataset.menuId).toBe("paste");
    // 最外层按 Esc 才关整份菜单
    fireEvent.keyDown(focused(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("悬停展开子菜单；挪到同级别的项上一会儿之后收起，挪进子菜单就不收", () => {
    vi.useFakeTimers();
    try {
      renderMenu([
        { kind: "submenu", id: "paste", label: "粘贴", items: [entry("here")] },
        entry("b"),
      ]);
      const paste = screen.getByRole("menuitem", { name: "粘贴" });
      // 指针从外面挪到「粘贴」上：展开子菜单
      pointerTo(document.body, paste);
      const submenu = screen.getAllByRole("menu")[1];
      expect(submenu).toHaveAccessibleName("粘贴");
      // 挪进子菜单：挂着的那次「移开就收」作废
      pointerTo(paste, submenu);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.getAllByRole("menu")).toHaveLength(2);
      // 挪到同级的别的项上：过一会儿收起
      pointerTo(submenu, screen.getByRole("menuitem", { name: "B" }));
      act(() => {
        vi.advanceTimersByTime(100);
      });
      expect(screen.getAllByRole("menu")).toHaveLength(2);
      act(() => {
        vi.advanceTimersByTime(500);
      });
      expect(screen.getAllByRole("menu")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("先移入再点击父项时接管焦点，确认只执行一次", () => {
    const onPick = vi.fn();
    const { onClose } = renderMenu([
      entry("all"),
      { kind: "submenu", id: "remove", label: "从选区移除", items: [
        entry("disabled", { disabled: true }), entry("line", { onPick }),
      ] },
    ]);
    const parent = screen.getByRole("menuitem", { name: "从选区移除" });
    pointerTo(document.body, parent);
    expect(focused().dataset.menuId).toBe("all");
    fireEvent.click(parent);
    expect(parent.getAttribute("aria-expanded")).toBe("true");
    expect(focused().dataset.menuId).toBe("line");
    fireEvent.keyDown(focused(), { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("矮窗页面键跳过禁用项，到底后不绕回", () => {
    const { menu } = renderMenu([entry("a"), entry("b", { disabled: true }), entry("c"), entry("d"), entry("e")]);
    Object.defineProperty(menu, "clientHeight", { value: 96 });
    fireEvent.keyDown(focused(), { key: "PageDown" });
    expect(focused().dataset.menuId).toBe("d");
    fireEvent.keyDown(focused(), { key: "PageDown" });
    expect(focused().dataset.menuId).toBe("e");
    fireEvent.keyDown(focused(), { key: "PageUp" });
    expect(focused().dataset.menuId).toBe("c");
  });

  it("点子菜单项也能展开（触屏没有悬停）；子菜单里的项点了执行并关闭", async () => {
    const onPick = vi.fn();
    const { onClose } = renderMenu([
      { kind: "submenu", id: "more", label: "更多", items: [entry("deep", { onPick })] },
    ]);
    fireEvent.click(screen.getByRole("menuitem", { name: "更多" }));
    const deep = await screen.findByRole("menuitem", { name: "DEEP" });
    expect(deep.closest("[role='menu']")).not.toBe(screen.getAllByRole("menu")[0]);
    // 点开（不是悬停）的子菜单把焦点交给第一项：接着就能用键盘
    expect(focused().dataset.menuId).toBe("deep");
    fireEvent.click(deep);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});

describe("ContextMenu · 贴边", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("浮层伸出窗口右缘 / 下缘时往回收；离边缘够远就贴着触发点的右下方", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(200);
    // jsdom 的窗口是 1024×768：716 = 1024 − 8 − 300，560 = 768 − 8 − 200
    const far = renderMenu([entry("a")], { x: 1000, y: 700 });
    expect(far.menu.style.left).toBe("716px");
    expect(far.menu.style.top).toBe("560px");
    far.view.unmount();
    // 让开 1px：随后的点击落在下面的元素上
    const near = renderMenu([entry("b")], { x: 200, y: 300 });
    expect(near.menu.style.left).toBe("201px");
    expect(near.menu.style.top).toBe("301px");
  });

  it("子菜单右边放不下时翻到父项的左侧", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(300);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(40);
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
      left: 700,
      right: 900,
      top: 100,
      bottom: 132,
      width: 200,
      height: 32,
      x: 700,
      y: 100,
      toJSON: () => ({}),
    } as DOMRect);
    renderMenu([
      {
        kind: "submenu",
        id: "more",
        label: "更多",
        items: [entry("deep")],
      },
    ]);
    fireEvent.keyDown(focused(), { key: "ArrowRight" });
    const submenu = screen.getAllByRole("menu")[1];
    // 900 + 300 > 1024 − 8：翻到左侧 700 − 300
    expect(submenu.style.left).toBe("400px");
    expect(submenu.style.top).toBe("100px");
  });
});
