import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    pagesRender: vi.fn(),
    isTauri: vi.fn<() => boolean>(() => false),
    getCurrentWindow: vi.fn(),
  },
}));

vi.mock("@/lib/ipc", () => ({ pagesRender: mocks.pagesRender }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: mocks.isTauri }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: mocks.getCurrentWindow }));

import { changeLanguage } from "@/i18n";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { Slideshow } from "./Slideshow";

/** 三页空的预览页（下标 0–2）。 */
const previews: PagePreview[] = [0, 1, 2].map((index) => ({
  index,
  id: `p${index + 1}`,
  name: `页面-${index + 1}`,
  width: 842,
  height: 595,
  background: null,
  decorations: [],
  steps: [],
  items: [],
}));

/** 桌面窗口替身：进演示前不是全屏。 */
function desktopWindow(isFullscreen = false) {
  const window = {
    isFullscreen: vi.fn().mockResolvedValue(isFullscreen),
    setFullscreen: vi.fn().mockResolvedValue(undefined),
  };
  mocks.isTauri.mockReturnValue(true);
  mocks.getCurrentWindow.mockReturnValue(window);
  return window;
}

/** 等已经发出的异步调用落定（读预览页、进全屏）。 */
const settle = () => act(async () => {});

/** 走完一轮计时（毫秒）。 */
const elapse = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

/** 开始一场演示并等预览页到位。 */
async function show(pages = [0, 1, 2]) {
  const onClose = vi.fn();
  const view = render(<Slideshow pages={pages} onClose={onClose} />);
  await settle();
  await settle();
  return { ...view, onClose };
}

const counter = () => screen.getByText(/^\d+ \/ \d+$/);
const toolbar = () => document.querySelector("[data-slideshow-toolbar]");

/** 工具条静止后会收起（计数在工具条里）：先动一下鼠标把工具条叫出来再读计数。 */
const counterAfterWake = () => {
  fireEvent.pointerMove(screen.getByRole("dialog", { name: "幻灯片演示" }), {
    clientX: 10,
    clientY: 10,
  });
  return counter();
};

describe("幻灯片演示", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    await changeLanguage("zh");
    mocks.pagesRender.mockReset().mockResolvedValue(previews);
    mocks.isTauri.mockReturnValue(false);
    mocks.getCurrentWindow.mockReset();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("盖住整个窗口（fixed 定位，连标题栏一起），工具条是浮在画面上的", async () => {
    const view = await show();
    const deck = screen.getByRole("dialog", { name: "幻灯片演示" });
    expect(deck).toHaveClass("fixed", "inset-0");
    expect(counter()).toHaveTextContent("1 / 3");
    expect(screen.getByText("页面-1")).toBeInTheDocument();
    expect(document.querySelector("[data-canvas='slide']")).not.toBeNull();
    // 工具条在画面里浮动，不占一整行
    expect(toolbar()).toHaveClass("absolute");
    view.unmount();
  });

  it("桌面端：进入时整窗全屏，退出时还原", async () => {
    const window = desktopWindow();
    const view = await show();
    expect(window.isFullscreen).toHaveBeenCalledTimes(1);
    expect(window.setFullscreen).toHaveBeenCalledTimes(1);
    expect(window.setFullscreen).toHaveBeenLastCalledWith(true);

    view.unmount();
    expect(window.setFullscreen).toHaveBeenCalledTimes(2);
    expect(window.setFullscreen).toHaveBeenLastCalledWith(false);
  });

  it("桌面端：进演示前窗口就已经全屏，退出时不替用户退出全屏", async () => {
    const window = desktopWindow(true);
    const view = await show();
    expect(counter()).toHaveTextContent("1 / 3");
    expect(window.setFullscreen).not.toHaveBeenCalled();
    view.unmount();
    expect(window.setFullscreen).not.toHaveBeenCalled();
  });

  it("桌面端：全屏调用失败不影响放映，退出时也不抛错", async () => {
    const window = desktopWindow();
    window.setFullscreen.mockRejectedValue(new Error("permission denied"));
    const view = await show();
    expect(counter()).toHaveTextContent("1 / 3");
    expect(() => view.unmount()).not.toThrow();
  });

  it("普通浏览器：退回让演示层这一块元素全屏，退出时退出元素全屏", async () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const exitFullscreen = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(HTMLElement.prototype, "requestFullscreen", {
      value: requestFullscreen,
      configurable: true,
    });
    Object.defineProperty(document, "exitFullscreen", {
      value: exitFullscreen,
      configurable: true,
    });
    try {
      const view = await show();
      expect(requestFullscreen).toHaveBeenCalledTimes(1);
      expect(requestFullscreen.mock.instances[0]).toHaveAttribute("data-slideshow");
      view.unmount();
      expect(exitFullscreen).toHaveBeenCalledTimes(1);
    } finally {
      delete (HTMLElement.prototype as { requestFullscreen?: unknown }).requestFullscreen;
      delete (document as { exitFullscreen?: unknown }).exitFullscreen;
    }
  });

  it("既不是桌面端、浏览器又不支持全屏：保持覆盖层照常放映", async () => {
    expect(typeof HTMLElement.prototype.requestFullscreen).toBe("undefined");
    const view = await show();
    expect(counter()).toHaveTextContent("1 / 3");
    view.unmount();
  });

  it("进入时工具条与「按 Esc 退出」提示一起显示，静止 3 秒后收起；鼠标一动工具条再出现", async () => {
    const view = await show();
    const deck = screen.getByRole("dialog", { name: "幻灯片演示" });
    expect(toolbar()).not.toBeNull();
    expect(screen.getByText("按 Esc 退出演示")).toBeInTheDocument();
    expect(deck).not.toHaveClass("cursor-none");

    await elapse(2999);
    expect(toolbar()).not.toBeNull();
    await elapse(1);
    expect(toolbar()).toBeNull();
    expect(screen.queryByText("按 Esc 退出演示")).not.toBeInTheDocument();
    // 工具条收起后鼠标指针也一起隐藏
    expect(deck).toHaveClass("cursor-none");

    fireEvent.pointerMove(deck, { clientX: 10, clientY: 10 });
    expect(toolbar()).not.toBeNull();
    expect(deck).not.toHaveClass("cursor-none");
    // 提示只在进入时出现一次，鼠标动了也不回来
    expect(screen.queryByText("按 Esc 退出演示")).not.toBeInTheDocument();

    // 翻页同样算「有动静」：重新计静止时间
    await elapse(2000);
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await elapse(2000);
    expect(toolbar()).not.toBeNull();
    await elapse(1000);
    expect(toolbar()).toBeNull();
    view.unmount();
  });

  it("指针停在工具条上时工具条不隐藏；离开后重新计静止时间", async () => {
    const view = await show();
    const bar = toolbar() as HTMLElement;
    // React 的 onPointerEnter / onPointerLeave 由 pointerover / pointerout 合成
    fireEvent.pointerOver(bar, { relatedTarget: null });
    await elapse(30_000);
    expect(toolbar()).not.toBeNull();

    fireEvent.pointerOut(bar, {
      relatedTarget: screen.getByRole("dialog", { name: "幻灯片演示" }),
    });
    await elapse(2999);
    expect(toolbar()).not.toBeNull();
    await elapse(1);
    expect(toolbar()).toBeNull();
    view.unmount();
  });

  it("焦点在工具条的控件上时，按键归那个控件，不拿来翻页；Esc 照样退出", async () => {
    const view = await show();
    const select = screen.getByRole("combobox", { name: "间隔" });

    // 间隔下拉里按方向键 / 回车：选的是下拉的选项，页面不动
    fireEvent.keyDown(select, { key: "ArrowDown" });
    fireEvent.keyDown(select, { key: "ArrowUp" });
    fireEvent.keyDown(select, { key: "Enter" });
    expect(counter()).toHaveTextContent("1 / 3");

    // 工具条按钮上按回车 / 空格：是「点这个按钮」，不是翻页
    const exit = screen.getByRole("button", { name: "退出演示" });
    fireEvent.keyDown(exit, { key: "Enter" });
    fireEvent.keyDown(exit, { key: " " });
    fireEvent.keyDown(exit, { key: "ArrowRight" });
    expect(counter()).toHaveTextContent("1 / 3");
    expect(view.onClose).not.toHaveBeenCalled();

    // Esc 在哪儿按都退出
    fireEvent.keyDown(exit, { key: "Escape" });
    expect(view.onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("方向键 / PageUp 翻页、Home / End 跳页、Esc 退出", async () => {
    const view = await show();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(counter()).toHaveTextContent("2 / 3");
    fireEvent.keyDown(window, { key: "PageDown" });
    expect(counter()).toHaveTextContent("3 / 3");
    expect(screen.getByText("页面-3")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "PageUp" });
    expect(counter()).toHaveTextContent("2 / 3");
    fireEvent.keyDown(window, { key: "End" });
    expect(counter()).toHaveTextContent("3 / 3");
    fireEvent.keyDown(window, { key: "Home" });
    expect(counter()).toHaveTextContent("1 / 3");
    expect(view.onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(view.onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("最后一页再往后翻显示「结束」提示，再按一次退出；往前翻回到最后一页", async () => {
    const view = await show();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(counter()).toHaveTextContent("3 / 3");
    expect(screen.queryByText("结束")).not.toBeInTheDocument();

    // 最后一页再往后：出现结束提示，页面收起
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("结束")).toBeInTheDocument();
    expect(screen.getByText("再按一次退出演示")).toBeInTheDocument();
    expect(document.querySelector("[data-canvas='slide']")).toBeNull();
    expect(screen.queryByText("3 / 3")).not.toBeInTheDocument();
    expect(view.onClose).not.toHaveBeenCalled();

    // 往前翻：回到最后一页
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(screen.queryByText("结束")).not.toBeInTheDocument();
    expect(counter()).toHaveTextContent("3 / 3");

    // 再往后、再按一次（方向键 / 点击画面 / Esc 都算）：退出
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("结束")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(view.onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("「结束」提示里点画面也是退出", async () => {
    const view = await show([0]);
    // 只有一页：往后翻直接是「结束」
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(screen.getByText("结束")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("dialog", { name: "幻灯片演示" }));
    expect(view.onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("有动画分步的页先逐步显示元素，再翻页；往前先退步", async () => {
    const shape = (id: string) =>
      ({
        id,
        kind: "shape",
        x: 0,
        y: 0,
        width: 20,
        height: 20,
        rotation: 0,
        flip_h: false,
        flip_v: false,
        path: "M0 0 H20 V20 H0 Z",
        marker_path: null,
        detail_path: null,
        fill: "#ffffff",
        fill_opacity: 1,
        gradient: null,
        stroke: "#191919",
        stroke_width: 1,
        stroke_opacity: 1,
        stroke_dasharray: null,
        dash: "solid",
        shadow: null,
        locked: false,
        group_id: null,
        shape: "rectangle",
        stencil: null,
        connector_kind: null,
        begin_arrow: null,
        end_arrow: null,
        text: [],
        text_style: null,
        raw_text: id,
        ends: [],
        text_box: { min_x: 0, min_y: 0, max_x: 20, max_y: 20 },
        avoid: true,
        text_wrap: true,
        auto_fit: "none",
        href: null,
        protection: {},
      }) as unknown as RenderItem;
    const stepped = previews.map((page, i) =>
      i === 0 ? { ...page, items: [shape("a"), shape("b")], steps: [{ ids: ["b"] }] } : page,
    );
    mocks.pagesRender.mockResolvedValue(stepped);
    const view = await show([0, 1]);
    const shown = () =>
      Array.from(document.querySelectorAll('[data-canvas="slide"] [data-element-id]'), (node) =>
        node.getAttribute("data-element-id"),
      );
    expect(shown()).toEqual(["a"]);
    expect(counter()).toHaveTextContent("1 / 2");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(shown()).toEqual(["a", "b"]);
    expect(counter()).toHaveTextContent("1 / 2");
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(counter()).toHaveTextContent("2 / 2");
    fireEvent.keyDown(window, { key: "ArrowLeft" });
    expect(counter()).toHaveTextContent("1 / 2");
    expect(shown()).toEqual(["a"]);
    view.unmount();
  });

  it("自动播放：按间隔往后翻，到最后一页停下（开关自己关掉）", async () => {
    const view = await show();
    const autoplay = screen.getByRole("button", { name: "自动播放" });
    expect(autoplay).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(autoplay);
    expect(autoplay).toHaveAttribute("aria-pressed", "true");
    await elapse(2999);
    expect(counter()).toHaveTextContent("1 / 3");
    await elapse(1);
    expect(counterAfterWake()).toHaveTextContent("2 / 3");
    await elapse(3000);
    // 翻页会把工具条叫出来，但静止 3 秒后它又收起：计数前先叫出来
    expect(counterAfterWake()).toHaveTextContent("3 / 3");
    // 到最后一页：自动播放关掉，不再往后翻（不出现「结束」）
    expect(screen.getByRole("button", { name: "自动播放" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    await elapse(60_000);
    expect(counterAfterWake()).toHaveTextContent("3 / 3");
    expect(screen.queryByText("结束")).not.toBeInTheDocument();
    expect(view.onClose).not.toHaveBeenCalled();
    view.unmount();
  });

  it("自动播放的间隔可以改；关掉自动播放就不再翻页", async () => {
    const view = await show();
    fireEvent.change(screen.getByRole("combobox", { name: "间隔" }), {
      target: { value: "1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "自动播放" }));
    await elapse(1000);
    expect(counter()).toHaveTextContent("2 / 3");

    fireEvent.click(screen.getByRole("button", { name: "自动播放" }));
    await elapse(10_000);
    expect(counterAfterWake()).toHaveTextContent("2 / 3");
    view.unmount();
  });

  it("只有一页时自动播放不可用", async () => {
    const view = await show([0]);
    expect(screen.getByRole("button", { name: "自动播放" })).toBeDisabled();
    view.unmount();
  });

  it("点工具条上的按钮不会当成「点画面翻页」", async () => {
    const view = await show();
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(counter()).toHaveTextContent("2 / 3");
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(counter()).toHaveTextContent("1 / 3");
    fireEvent.click(screen.getByRole("button", { name: "退出演示" }));
    expect(view.onClose).toHaveBeenCalledTimes(1);
    view.unmount();
  });

  it("没有可演示的页面时给出空态", async () => {
    const view = await show([9]);
    expect(screen.getByText("没有可演示的页面")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "下一页" })).toBeDisabled();
    view.unmount();
  });

  it("循环到首页后继续播放，手动回退也能跨过首页", async () => {
    const view = await show([2, 0]);
    fireEvent.click(screen.getByRole("button", { name: "循环播放" }));
    fireEvent.click(screen.getByRole("button", { name: "上一页" }));
    expect(counter()).toHaveTextContent("2 / 2");
    fireEvent.click(screen.getByRole("button", { name: "自动播放" }));
    await elapse(3000);
    expect(counterAfterWake()).toHaveTextContent("1 / 2");
    await elapse(3000);
    expect(counterAfterWake()).toHaveTextContent("2 / 2");
    expect(screen.getByRole("button", { name: "自动播放" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "循环播放" }));
    await elapse(3000);
    expect(counterAfterWake()).toHaveTextContent("2 / 2");
    expect(screen.getByRole("button", { name: "自动播放" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    view.unmount();
  });

  it("预览未到时点击或翻页不提前结束，翻页还原适应比例", async () => {
    let resolve!: (items: PagePreview[]) => void;
    mocks.pagesRender.mockReturnValueOnce(
      new Promise<PagePreview[]>((done) => {
        resolve = done;
      }),
    );
    const view = await show();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.queryByText("结束")).toBeNull();
    await act(async () => resolve(previews));
    const width = () =>
      Number(document.querySelector("[data-canvas=slide]")?.getAttribute("width"));
    const fit = width();
    fireEvent.click(screen.getByRole("button", { name: "放大" }));
    expect(width()).toBeGreaterThan(fit);
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    expect(width()).toBe(fit);
    view.unmount();
  });
});
