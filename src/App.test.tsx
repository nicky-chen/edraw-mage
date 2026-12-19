import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks, sceneWithRect, selectionOfRect } = vi.hoisted(() => {
  /** 文档摘要替身：默认已可撤销、不可重做。 */
  const docSummary = (overrides: Record<string, unknown> = {}) => ({
    id: "d1",
    title: "未命名文档",
    page_count: 1,
    active_page: 0,
    can_undo: true,
    can_redo: false,
    dirty: false,
    ...overrides,
  });
  /** 场景替身：一页 A4 横向 + 一个 120×80 的矩形；`overrides` 覆盖顶层字段。 */
  const sceneWithRect = (overrides: Record<string, unknown> = {}) => ({
    doc: docSummary(),
    page: { id: "p1", name: "页面-1", index: 0, width: 842, height: 595 },
    items: [
      {
        id: "e1",
        kind: "shape",
        x: 100,
        y: 100,
        width: 120,
        height: 80,
        rotation: 0,
        flip_h: false,
        flip_v: false,
        path: "M0 0 H120 V80 H0 Z",
        marker_path: null,
        fill: "#ffffff",
        stroke: "#191919",
        stroke_width: 1,
        stroke_dasharray: null,
        dash: "solid",
        text: [],
        ends: [],
      },
    ],
    selection: null,
    marquee: null,
    guides: [],
    pages: [{ id: "p1", name: "页面-1", index: 0, width: 842, height: 595 }],
    glue_points: [],
    waypoints: [],
    ...overrides,
  });
  /** 选择集替身：选中 e1，只画东南角手柄 (220,180) 与旋转手柄。 */
  const selectionOfRect = {
    ids: ["e1"],
    geometry: {
      bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
      corners: [
        { x: 100, y: 100 },
        { x: 220, y: 100 },
        { x: 220, y: 180 },
        { x: 100, y: 180 },
      ],
      rotation: 0,
      center: { x: 160, y: 140 },
      handles: [{ handle: "se", x: 220, y: 180 }],
      rotate_handle: { x: 160, y: 95 },
    },
  };
  const scene = () => Promise.resolve(sceneWithRect());
  return {
    sceneWithRect,
    selectionOfRect,
    mocks: {
      getAppInfo: vi.fn(() => Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" })),
      newDocument: vi.fn(scene),
      getScene: vi.fn(scene),
      insertShape: vi.fn(scene),
      setSelection: vi.fn(scene),
      pickAt: vi.fn(scene),
      marqueeSelect: vi.fn(scene),
      deleteSelection: vi.fn(scene),
      beginGesture: vi.fn(scene),
      updateGesture: vi.fn(scene),
      endGesture: vi.fn(scene),
      undoScene: vi.fn(scene),
      redoScene: vi.fn(scene),
      restoreDocument: vi.fn<typeof RestoreDocument>().mockResolvedValue(null),
      insertText: vi.fn(scene),
      connectorInsert: vi.fn(scene),
      connectedShapeInsert: vi.fn(scene),
      selectAllElements: vi.fn(scene),
      arrangeElements: vi.fn(scene),
      clipboardAction: vi.fn(scene),
      setElementStyle: vi.fn(scene),
      setTextStyleOf: vi.fn(scene),
      commitElementText: vi.fn(scene),
      pageAction: vi.fn(scene),
    },
  };
});

vi.mock("@/lib/ipc", () => ({
  IpcError: class IpcError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  ...mocks,
}));

import { IpcError } from "@/lib/ipc";
import type { restoreDocument as RestoreDocument } from "@/lib/ipc";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import App from "./App";
import { changeLanguage } from "./i18n";

/** 组件级冒烟：在 jsdom 里把外壳渲染出来并走一遍主流程，保证组件树不在运行时崩掉。 */
describe("应用外壳", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
  });

  it("首页：边栏、横幅分类与模板区都渲染", async () => {
    render(<App />);
    expect(screen.getByRole("button", { name: "新建" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "思维导图" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    // 应用标识带后端版本提示（异步取到），证明版本信息这条链路在
    expect(await screen.findByTitle(/v0\.1\.0/)).toBeInTheDocument();
  });

  it("新建 → 编辑器 → 返回首页（文档保留）→ 关闭文档", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    const homeTab = screen.getByRole("tab", { name: "开始" });
    expect(homeTab).toHaveAttribute("aria-selected", "true");
    for (const group of ["字体和段落", "工具", "样式", "排列", "替换"]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.getByRole("complementary", { name: "符号" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回首页" }));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /未命名文档/ }));
    expect(screen.getByRole("tab", { name: "开始" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭文档" }));
    expect(screen.queryByRole("tab", { name: /未命名文档/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
  });

  it("切换功能区选项卡会换内容", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(screen.getByText("字体和段落")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    expect(screen.getByRole("tab", { name: "插入" })).toHaveAttribute("aria-selected", "true");
    for (const group of ["插图", "图部件", "文本", "其他"]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.queryByText("字体和段落")).not.toBeInTheDocument();
  });

  it("「选项」打开设置对话框，切换语言立即生效并记住偏好", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    const dialog = screen.getByRole("dialog", { name: "选项" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "English" }));

    await waitFor(() => expect(screen.getByRole("tab", { name: "Home" })).toBeInTheDocument());
    expect(window.localStorage.getItem("language")).toBe("en");
    expect(document.documentElement.lang).toBe("en");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Insert" })).toBeInTheDocument();
  });

  it("「更多符号」打开符号库目录，Esc 关闭", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const dialog = screen.getByRole("dialog", { name: "符号库" });
    // 「基本形状」在左侧分类与右侧库卡片里各出现一次
    expect(within(dialog).getAllByText("基本形状")).toHaveLength(2);
    expect(within(dialog).getByRole("button", { name: "已添加" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("右侧图标条在「样式」与「操作指南」之间切换，再点一次收起面板", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.getByText("选中画布上的图形后，在这里调整它的样式。")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.queryByText("选中画布上的图形后，在这里调整它的样式。")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开面板" })).toBeInTheDocument();
  });
});

describe("编辑会话接线", () => {
  /** 新建文档并等场景到位（撤销按钮可用）。 */
  async function openEditor() {
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  /** 返回场景的命令（与 beforeEach 的重置范围一致）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "setSelection",
    "pickAt",
    "marqueeSelect",
    "deleteSelection",
    "beginGesture",
    "updateGesture",
    "endGesture",
    "undoScene",
    "redoScene",
    "insertText",
    "connectorInsert",
    "connectedShapeInsert",
    "selectAllElements",
    "arrangeElements",
    "clipboardAction",
    "setElementStyle",
    "setTextStyleOf",
    "commitElementText",
    "pageAction",
  ] as const;

  /** 以给定场景打开编辑器：新建与其后的每条命令都回这份场景（默认替身没有选中元素，
   *  需要选中态的用例传 selection，否则按钮会被禁用）。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(scene);
    }
    return openEditor();
  }

  /** 场景里的矩形节点与页面 SVG。 */
  function canvasNodes(container: HTMLElement) {
    const item = container.querySelector('[data-element-id="e1"]');
    const svg = container.querySelector("svg[data-canvas='page']");
    if (!item || !svg) throw new Error("场景还没有渲染出来");
    return { item, svg };
  }

  /** 撤销后的场景：重做可用。 */
  const sceneAfterUndo = () => {
    const doc = { ...sceneWithRect().doc, can_redo: true };
    return Promise.resolve(sceneWithRect({ doc }));
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  it("新建 → 画布渲染场景元素，撤销 / 重做按钮随 can_undo / can_redo", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const path = item.querySelector("path");
    expect(path).toHaveAttribute("d", "M0 0 H120 V80 H0 Z");
    expect(path).toHaveAttribute("fill", "#ffffff");
    // 状态栏形状数来自场景（文字拆在多个节点里，按 title 定位再读全文）
    expect(screen.getByTitle("形状数").textContent).toContain("形状数: 1");
    expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "重做" })).toBeDisabled();
  });

  it("撤销 / 重做按钮调用命令", async () => {
    // 撤销之后重做才可用：替身按这个事实返回
    mocks.undoScene.mockImplementation(sceneAfterUndo);
    await openEditor();

    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(mocks.undoScene).toHaveBeenCalledTimes(1);
    expect(mocks.undoScene).toHaveBeenCalledWith(1);

    await waitFor(() => expect(screen.getByRole("button", { name: "重做" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "重做" }));
    await waitFor(() => expect(mocks.redoScene).toHaveBeenCalledWith(1));
  });

  it("Cmd+Z / Cmd+Shift+Z 走撤销与重做，输入框里的按键不拦截", async () => {
    mocks.undoScene.mockImplementation(sceneAfterUndo);
    await openEditor();

    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(mocks.undoScene).toHaveBeenCalledWith(1);
    fireEvent.keyDown(window, { key: "z", metaKey: true, shiftKey: true });
    expect(mocks.redoScene).toHaveBeenCalledWith(1);

    // 功能区搜索框里的 Cmd+Z 归输入框
    mocks.undoScene.mockClear();
    fireEvent.keyDown(screen.getByRole("searchbox", { name: "搜索符号" }), {
      key: "z",
      metaKey: true,
    });
    expect(mocks.undoScene).not.toHaveBeenCalled();
  });

  it("Delete 键删除当前选择", async () => {
    await openEditor();

    fireEvent.keyDown(window, { key: "Delete" });
    expect(mocks.deleteSelection).toHaveBeenCalledWith({ zoom: 1 });
  });

  it("命令出错：横幅显示后端消息，可手动关闭", async () => {
    mocks.deleteSelection.mockImplementation(() =>
      Promise.reject(new IpcError("no_selection", "请先选中图形")),
    );
    await openEditor();

    fireEvent.keyDown(window, { key: "Delete" });
    expect(await screen.findByRole("alert")).toHaveTextContent("请先选中图形");

    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("点击符号库条目：按映射插入到页面中心", async () => {
    await openEditor();

    fireEvent.click(screen.getByRole("button", { name: "roundRect" }));
    expect(mocks.insertShape).toHaveBeenCalledWith({
      shape: "rounded_rectangle",
      // (842−160)/2 = 341；(595−100)/2 = 247.5 → 248
      x: 341,
      y: 248,
      width: 160,
      height: 100,
      zoom: 1,
    });
  });

  it("指针手势：点在未选中元素上 → 先拾取再开拖，移动与抬起转成手势命令", async () => {
    const { container } = await openEditor();
    const { item, svg } = canvasNodes(container);

    fireEvent.pointerDown(item, { button: 0, buttons: 1, clientX: 50, clientY: 60, pointerId: 7 });
    await waitFor(() => {
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 50, y: 60, zoom: 1, additive: false });
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 50,
        y: 60,
        zoom: 1,
      });
    });

    fireEvent.pointerMove(svg, { buttons: 1, clientX: 90, clientY: 60, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenCalledWith({ x: 90, y: 60, zoom: 1, shift: false }),
    );

    fireEvent.pointerUp(svg, { clientX: 90, clientY: 60, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 90, y: 60, zoom: 1, shift: false }),
    );
  });

  it("抬起丢失：之后无按键的移动结束手势，不让手势悬空", async () => {
    const { container } = await openEditor();
    const { item, svg } = canvasNodes(container);
    fireEvent.pointerDown(item, { button: 0, buttons: 1, clientX: 50, clientY: 60, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 50,
        y: 60,
        zoom: 1,
      }),
    );

    fireEvent.pointerMove(svg, { buttons: 0, clientX: 90, clientY: 60, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 90, y: 60, zoom: 1, shift: false }),
    );
    expect(mocks.updateGesture).not.toHaveBeenCalled();
  });

  it("空白处按下：先清空选择，再开始框选；页面外的灰色工作区同样能起手势", async () => {
    const { container } = await openEditor();
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");

    fireEvent.pointerDown(viewport, {
      button: 0,
      buttons: 1,
      clientX: 5,
      clientY: 5,
      pointerId: 7,
    });
    await waitFor(() => {
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 5, y: 5, zoom: 1, additive: false });
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "marquee" },
        x: 5,
        y: 5,
        zoom: 1,
      });
    });
  });

  it("已选中时：点元素直接开移动手势，拖手柄直接开缩放 / 旋转手势，都不经过拾取", async () => {
    // 每条命令都回带选区的场景：开拖后选中框不消失，手柄节点一直在
    const selected = () => Promise.resolve(sceneWithRect({ selection: selectionOfRect }));
    mocks.newDocument.mockImplementation(selected);
    mocks.beginGesture.mockImplementation(selected);
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const seHandle = container.querySelector('[data-handle="se"]');
    const rotateHandle = container.querySelector('[data-handle="rotate"]');
    if (!seHandle || !rotateHandle) throw new Error("手柄还没有渲染出来");

    fireEvent.pointerDown(item, {
      button: 0,
      buttons: 1,
      clientX: 130,
      clientY: 130,
      pointerId: 7,
    });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 130,
        y: 130,
        zoom: 1,
      }),
    );

    fireEvent.pointerDown(seHandle, {
      button: 0,
      buttons: 1,
      clientX: 220,
      clientY: 180,
      pointerId: 7,
    });
    await waitFor(() =>
      // 手势种类是 ts-rs 的内部标签枚举：{ kind: { kind: "resize", handle } }
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "resize", handle: "se" },
        x: 220,
        y: 180,
        zoom: 1,
      }),
    );

    fireEvent.pointerDown(rotateHandle, {
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 95,
      pointerId: 7,
    });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "rotate" },
        x: 160,
        y: 95,
        zoom: 1,
      }),
    );

    expect(mocks.pickAt).not.toHaveBeenCalled();
  });

  it("快捷键：全选、Esc 取消选择、方向键微调、剪贴板、组合 / 解组", async () => {
    await openEditor();

    fireEvent.keyDown(window, { key: "a", metaKey: true });
    expect(mocks.selectAllElements).toHaveBeenCalledWith(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.setSelection).toHaveBeenLastCalledWith({ ids: [], zoom: 1 });

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "nudge", dx: 1, dy: 0 },
      zoom: 1,
    });
    fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "nudge", dx: 0, dy: -10 },
      zoom: 1,
    });

    const clipboardKeys = [
      ["c", "copy"],
      ["x", "cut"],
      ["v", "paste"],
      ["d", "duplicate"],
    ] as const;
    for (const [key, action] of clipboardKeys) {
      fireEvent.keyDown(window, { key, metaKey: true });
      expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action, zoom: 1 });
    }

    fireEvent.keyDown(window, { key: "g", metaKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({ action: { kind: "group" }, zoom: 1 });
    fireEvent.keyDown(window, { key: "g", metaKey: true, shiftKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "ungroup" },
      zoom: 1,
    });
  });

  it("功能区：剪切 / 复制 / 粘贴走剪贴板命令，工具按钮切换工具态", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "copy", zoom: 1 });
    fireEvent.click(screen.getByRole("button", { name: "剪切" }));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "cut", zoom: 1 });
    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "paste", zoom: 1 });

    const text = screen.getByRole("button", { name: "文本" });
    expect(text).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(text);
    expect(text).toHaveAttribute("aria-pressed", "true");
    const connector = screen.getByRole("button", { name: "连接线" });
    fireEvent.click(connector);
    expect(connector).toHaveAttribute("aria-pressed", "true");
    expect(text).toHaveAttribute("aria-pressed", "false");
  });

  it("功能区：位置 / 对齐 / 组合 / 旋转菜单调排列命令，选完即收起", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "位置" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "置于顶层" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "reorder", order: "to_front" },
      zoom: 1,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "对齐" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "左对齐" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "align", alignment: "left" },
      zoom: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "组合" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "取消组合" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "ungroup" },
      zoom: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "旋转" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "向右旋转 90°" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "rotate", degrees: 90 },
      zoom: 1,
    });
  });

  it("功能区：菜单打开时按 Esc 只收起菜单，不清空选中", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "对齐" }));
    expect(screen.getByRole("menu", { name: "对齐" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "组合" })).toBeEnabled();
  });

  it("功能区：菜单里取色后收起；线型标出当前值", async () => {
    const dashed = sceneWithRect({
      selection: selectionOfRect,
      items: [{ ...sceneWithRect().items[0], dash: "dash", stroke_dasharray: "4 3" }],
    });
    mocks.newDocument.mockImplementation(() => Promise.resolve(dashed));
    mocks.getScene.mockImplementation(() => Promise.resolve(dashed));
    mocks.setElementStyle.mockImplementation(() => Promise.resolve(dashed));
    await openEditor();

    const fillMenu = screen.getByRole("button", { name: "填充" });
    fireEvent.click(fillMenu);
    fireEvent.click(await screen.findByRole("button", { name: "#d9ecff" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#d9ecff" },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      zoom: 1,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "线条" }));
    const dashedOption = await screen.findByRole("button", { name: "虚线" });
    expect(dashedOption).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "实线" })).toHaveAttribute("aria-pressed", "false");
  });

  it("功能区：填充 / 线条菜单改样式，加粗与字号按钮改文字样式", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "填充" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "无填充" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "none", color: null },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      zoom: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "线条" }));
    fireEvent.click(await screen.findByRole("button", { name: "2pt" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: { color: null, width: 2, dash: null },
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      zoom: 1,
    });
    // 选完即收起：色板 / 线宽 / 线型这类自定义内容也要收，不能只有列表项收
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "加粗" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: {
        font_family: null,
        font_size: null,
        color: null,
        bold: true,
        italic: null,
        underline: null,
        align: null,
        v_align: null,
      },
      zoom: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "增大字号" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: {
        font_family: null,
        font_size: 12,
        color: null,
        bold: null,
        italic: null,
        underline: null,
        align: null,
        v_align: null,
      },
      zoom: 1,
    });
  });

  it("没选中元素时：排列、样式、剪贴板按钮都不可用", async () => {
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect({ selection: null })));
    await openEditor();

    for (const name of [
      "位置",
      "组合",
      "翻转",
      "对齐",
      "锁定",
      "旋转",
      "填充",
      "线条",
      "复制",
      "剪切",
      "加粗",
      "快速样式 1",
    ]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
  });

  it("状态栏页面标签：加页、切换、重命名、删除", async () => {
    const base = sceneWithRect();
    mocks.pageAction.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          doc: { ...base.doc, page_count: 2 },
          pages: [...base.pages, { ...base.pages[0], id: "p2", name: "流程", index: 1 }],
        }),
      ),
    );
    await openEditor();

    fireEvent.click(screen.getByRole("button", { name: "新建页面" }));
    expect(mocks.pageAction).toHaveBeenCalledWith({ action: { kind: "add" }, zoom: 1 });
    const flow = await screen.findByRole("tab", { name: "流程" });
    expect(flow).toHaveAttribute("aria-selected", "false");

    fireEvent.click(flow);
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "switch", index: 1 },
      zoom: 1,
    });

    fireEvent.doubleClick(flow);
    const input = screen.getByRole("textbox", { name: "页面" });
    fireEvent.change(input, { target: { value: "泳道图" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "rename", index: 1, name: "泳道图" },
      zoom: 1,
    });
    expect(screen.queryByRole("textbox", { name: "页面" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "删除页面 流程" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "delete", index: 1 },
      zoom: 1,
    });
  });

  it("双击图形进入文字编辑，Esc 提交内容", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");

    // 真实浏览器：按下时视口捕获指针，随后的 click / dblclick 目标是视口容器而不是图形；
    // 双击必须仍按按下的元素识别，不能当成空白处去放文本框
    fireEvent.pointerDown(item, {
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 140,
      pointerId: 7,
    });
    fireEvent.pointerUp(viewport, { button: 0, clientX: 160, clientY: 140, pointerId: 7 });
    fireEvent.doubleClick(viewport, { clientX: 160, clientY: 140 });
    const editor = screen.getByRole("textbox", { name: "文字编辑" });
    expect(mocks.insertText).not.toHaveBeenCalled();
    // contentEditable 的内容由浏览器维护：替身直接写 textContent
    editor.textContent = "开始节点";
    fireEvent.keyDown(editor, { key: "Escape" });

    expect(mocks.commitElementText).toHaveBeenCalledWith({
      id: "e1",
      content: "开始节点",
      zoom: 1,
    });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("「文本」工具：点一下画布放一个文本框并进入编辑；工具用完回到选择", async () => {
    // 插入后新文本框处于选中态：编辑器靠「唯一选中的元素」挂出输入框
    mocks.insertText.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect })),
    );
    const { container } = await openEditor();
    const { svg } = canvasNodes(container);
    const text = screen.getByRole("button", { name: "文本" });
    fireEvent.click(text);

    fireEvent.pointerDown(svg, { button: 0, buttons: 1, clientX: 100, clientY: 80, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.insertText).toHaveBeenCalledWith({
        x: 20,
        y: 60,
        width: 160,
        height: 40,
        zoom: 1,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument(),
    );
    expect(text).toHaveAttribute("aria-pressed", "false");
  });

  it("悬浮「+」：指针在图形外围的活动带里保持，出了活动带或离开画布才收起", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");
    const plus = () => container.querySelector('[data-quick-add="1"]');

    fireEvent.pointerOver(item);
    await waitFor(() => expect(plus()).not.toBeNull());
    // 图形右边 18px 的间隙里（e1 右边在 x = 220）：「+」与间隙都在活动带内，保持
    fireEvent.pointerMove(viewport, { clientX: 238, clientY: 140, pointerId: 7 });
    expect(plus()).not.toBeNull();
    // 出了活动带（外接框外扩 31px）：收起
    fireEvent.pointerMove(viewport, { clientX: 260, clientY: 140, pointerId: 7 });
    expect(plus()).toBeNull();

    // 再次悬浮后直接离开画布：收起
    fireEvent.pointerOver(item);
    await waitFor(() => expect(plus()).not.toBeNull());
    fireEvent.pointerLeave(viewport);
    expect(plus()).toBeNull();
  });

  it("多选里按住其中一个：没拖动就松开则选择收窄为它，拖动了保持多选", async () => {
    const { container } = await openEditorWith({
      selection: { ...selectionOfRect, ids: ["e1", "e2"] },
      items: [sceneWithRect().items[0], { ...sceneWithRect().items[0], id: "e2", x: 300 }],
    });
    const viewport = container.querySelector("[data-canvas-viewport]");
    const second = container.querySelector('[data-element-id="e2"]');
    if (!viewport || !second) throw new Error("画布视口或第二个元素没有渲染出来");

    // 点一下 e2：按下、原地松开
    fireEvent.pointerDown(second, {
      button: 0,
      buttons: 1,
      clientX: 360,
      clientY: 140,
      pointerId: 7,
    });
    fireEvent.pointerUp(viewport, { button: 0, clientX: 360, clientY: 140, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.setSelection).toHaveBeenLastCalledWith({ ids: ["e2"], zoom: 1 }),
    );

    // 拖动 e2：整体移动，选择不变
    mocks.setSelection.mockClear();
    fireEvent.pointerDown(second, {
      button: 0,
      buttons: 1,
      clientX: 360,
      clientY: 140,
      pointerId: 7,
    });
    fireEvent.pointerMove(viewport, { buttons: 1, clientX: 400, clientY: 140, pointerId: 7 });
    fireEvent.pointerUp(viewport, { button: 0, clientX: 400, clientY: 140, pointerId: 7 });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    expect(mocks.updateGesture).toHaveBeenLastCalledWith({ x: 400, y: 140, zoom: 1, shift: false });
    expect(mocks.setSelection).not.toHaveBeenCalled();
  });

  it("点得快：松开赶在「拾取 + 开拖」完成之前，手势开完立刻按松开点收尾", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");

    fireEvent.pointerDown(item, {
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 140,
      pointerId: 7,
    });
    // 拾取与开拖还没返回，松开就到了
    fireEvent.pointerUp(viewport, { button: 0, clientX: 160, clientY: 140, pointerId: 7 });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    // 先开拖后收尾：手势不会悬在引擎里
    expect(mocks.endGesture).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, shift: false });
    expect(mocks.endGesture.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.beginGesture.mock.invocationCallOrder[0],
    );
  });

  it("空白处点得快：松开赶在「清空选择 + 开框选」完成之前，框选开完立刻收尾", async () => {
    const { container } = await openEditor();
    const { svg } = canvasNodes(container);
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");

    fireEvent.pointerDown(svg, { button: 0, buttons: 1, clientX: 40, clientY: 40, pointerId: 7 });
    fireEvent.pointerUp(viewport, { button: 0, clientX: 40, clientY: 40, pointerId: 7 });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    expect(mocks.beginGesture).toHaveBeenCalledWith({
      kind: { kind: "marquee" },
      x: 40,
      y: 40,
      zoom: 1,
    });
    expect(mocks.endGesture.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.beginGesture.mock.invocationCallOrder[0],
    );
  });

  it("拖动即时预览：场景回来前元素组先按指针领先量位移，回来后校正，收尾后清掉", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");

    fireEvent.pointerDown(group, {
      button: 0,
      buttons: 1,
      clientX: 150,
      clientY: 125,
      pointerId: 7,
    });
    // 开拖的场景还没回来，指针已经走了 +40：先按领先量位移
    fireEvent.pointerMove(viewport, { buttons: 1, clientX: 190, clientY: 125, pointerId: 7 });
    expect(group.style.transform).toBe("translate(40px)");
    // 手势帧的场景回来（已应用点追上指针）：预览校正为无位移
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    await waitFor(() => expect(group.style.transform).toBe("none"));

    fireEvent.pointerUp(viewport, { button: 0, clientX: 190, clientY: 125, pointerId: 7 });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    await waitFor(() => expect(group.style.transform).toBe(""));
  });

  it("悬浮图形出现四向「+」，点一下快速添加相连图形；从胶点按下即拉连接线", async () => {
    mocks.newDocument.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          selection: selectionOfRect,
          glue_points: [
            { x: 160, y: 100 },
            { x: 220, y: 140 },
            { x: 160, y: 180 },
            { x: 100, y: 140 },
          ],
        }),
      ),
    );
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");

    fireEvent.pointerOver(item);
    const plus = await waitFor(() => {
      const node = container.querySelector('[data-quick-add="1"]');
      expect(node).not.toBeNull();
      return node as Element;
    });
    // 真实的指针是从图形穿过间隙移到「+」上的：经过「+」本身与间隙里的空白都不能收起悬浮态
    fireEvent.pointerOver(plus);
    fireEvent.pointerMove(viewport, { clientX: 238, clientY: 140, pointerId: 7 });
    expect(container.querySelector('[data-quick-add="1"]')).not.toBeNull();
    fireEvent.pointerDown(plus, { button: 0, clientX: 240, clientY: 140, pointerId: 7 });
    expect(mocks.connectedShapeInsert).toHaveBeenCalledWith({
      source: "e1",
      port: 1,
      shape: "rounded_rectangle",
      zoom: 1,
    });
    expect(mocks.beginGesture).not.toHaveBeenCalled();

    const glue = container.querySelector('[data-glue="1"]');
    if (!glue) throw new Error("胶点标记没有渲染出来");
    fireEvent.pointerDown(glue, {
      button: 0,
      buttons: 1,
      clientX: 220,
      clientY: 140,
      pointerId: 7,
    });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: {
          kind: "connect",
          start: { kind: "port", element_id: "e1", port: { kind: "index", index: 1 } },
        },
        x: 220,
        y: 140,
        zoom: 1,
      }),
    );
  });

  it("连接线工具：在空白处按下开始拉线，松手后回到选择工具", async () => {
    const { container } = await openEditor();
    const connector = screen.getByRole("button", { name: "连接线" });
    fireEvent.click(connector);
    const { svg } = canvasNodes(container);

    fireEvent.pointerDown(svg, { button: 0, buttons: 1, clientX: 20, clientY: 30, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "connect", start: { kind: "free", point: { x: 20, y: 30 } } },
        x: 20,
        y: 30,
        zoom: 1,
      }),
    );
    fireEvent.pointerUp(svg, { clientX: 20, clientY: 30, pointerId: 7 });
    await waitFor(() => expect(connector).toHaveAttribute("aria-pressed", "false"));
  });

  it("「矢量文本」与「空白页」按钮", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));

    fireEvent.click(screen.getByRole("button", { name: "矢量文本" }));
    expect(mocks.insertText).toHaveBeenCalledWith({
      x: 341,
      y: 277.5,
      width: 160,
      height: 40,
      zoom: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "空白页" }));
    expect(mocks.pageAction).toHaveBeenCalledWith({ action: { kind: "add" }, zoom: 1 });
  });

  it("启动时恢复上次自动保存的文档：文档标签出现，停在首页", async () => {
    mocks.restoreDocument.mockImplementation(() =>
      Promise.resolve(sceneWithRect() as unknown as SceneDto),
    );
    render(<App />);

    expect(await screen.findByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(mocks.newDocument).not.toHaveBeenCalled();
  });

  it("样式面板：选中带文字的图形后可改填充与文字样式", async () => {
    const base = sceneWithRect();
    const textStyle = {
      font_family: "Microsoft YaHei",
      font_size: 10,
      color: "#191919",
      bold: false,
      italic: false,
      underline: false,
      align: "center" as const,
      v_align: "middle" as const,
    };
    mocks.newDocument.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          selection: selectionOfRect,
          items: [
            {
              ...base.items[0],
              text: [{ content: "开始", x: 60, y: 40, width: 20, style: textStyle }],
            },
          ],
        }),
      ),
    );
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "样式" }));

    // 填充色板在前、文字颜色色板在后：第一组就是填充
    fireEvent.click(screen.getAllByRole("button", { name: "#017fff" })[0]);
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#017fff" },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      zoom: 1,
    });
    // 面板里的「加粗」排在功能区的「加粗」之后
    fireEvent.click(screen.getAllByRole("button", { name: "加粗" }).at(-1) as HTMLElement);
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: {
        font_family: null,
        font_size: null,
        color: null,
        bold: true,
        italic: null,
        underline: null,
        align: null,
        v_align: null,
      },
      zoom: 1,
    });
  });
});
