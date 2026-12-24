import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks, decoratedScene } = vi.hoisted(() => {
  /** 应用设置的出厂值替身（与引擎的默认值一致）。 */
  const defaultAppSettings = {
    text: {
      font_family: "Microsoft YaHei",
      font_size: 10,
      color: "#191919",
      bold: false,
      italic: false,
      underline: false,
    },
    shape: { fill_color: "#ffffff", stroke_color: "#191919" },
    connector: { kind: "orthogonal", end_arrow: "triangle", width: 1, dash: "solid" },
    page: { size: "A4", orientation: "landscape" },
    history_limit: 60,
  };
  const textStyle = () => ({
    font_family: "Microsoft YaHei",
    font_size: 10,
    color: "#191919",
    bold: false,
    italic: false,
    underline: false,
    align: "center",
    v_align: "middle",
    line_height: 1,
    list: "none",
    script: "none",
    highlight: null,
  });
  /** 场景替身：一页 A4 横向 + 一个 120×80 的矩形（与 App.test 一致）。 */
  const sceneWithRect = (overrides: Record<string, unknown> = {}) => ({
    doc: {
      id: "d1",
      title: "未命名文档",
      page_count: 1,
      active_page: 0,
      can_undo: true,
      can_redo: false,
      dirty: false,
    },
    page: {
      id: "p1",
      name: "页面-1",
      index: 0,
      width: 842,
      height: 595,
      background: null,
      auto_expand: true,
      decorations: [],
    },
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
        shadow: null,
        detail_path: null,
        shape: "rectangle",
        connector_kind: null,
        begin_arrow: null,
        end_arrow: null,
        text: [],
        ends: [],
      },
    ],
    selection: null,
    marquee: null,
    guides: [],
    pages: [
      {
        id: "p1",
        name: "页面-1",
        index: 0,
        width: 842,
        height: 595,
        background: null,
        auto_expand: true,
        decorations: [],
      },
    ],
    text_defaults: textStyle(),
    glue_points: [],
    waypoints: [],
    content_bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
    ...overrides,
  });

  /** 页面装饰替身：边框 + 标题 + 平铺水印（几何照引擎的形状手写）。 */
  const frame = {
    border: {
      sides: "all",
      color: "#8c95a6",
      width: 1,
      dash: "solid",
      inset: 12,
    },
    title: {
      text: "季度复盘",
      position: "bottom_center",
      font_size: 12,
      color: "#515a6e",
      date: null,
      author: "",
    },
  };
  const watermark = {
    text: "草稿",
    color: "#8c95a6",
    opacity: 15,
    font_size: 48,
    rotation: -45,
    layout: "tile",
  };
  const line = (content: string, y: number) => ({
    content,
    x: 421,
    y,
    width: content.length * 12,
    baseline_shift: 0,
    highlight: null,
    style: { ...textStyle(), font_size: 12, color: "#515a6e", align: "center" },
  });
  const decorations = () => [
    {
      kind: "watermark",
      lines: [line("草稿", 0)],
      tiles: [
        { x: 100, y: 100 },
        { x: 300, y: 100 },
        { x: 200, y: 300 },
      ],
      rotation: -45,
      opacity: 0.15,
    },
    {
      kind: "frame",
      path: "M12 12 H830 V583 H12 Z",
      stroke: "#8c95a6",
      stroke_width: 1,
      stroke_opacity: 1,
      stroke_dasharray: null,
    },
    { kind: "title", lines: [line("季度复盘", 560)] },
  ];
  /** 带页面装饰的场景：边框和标题 / 水印的原始值与渲染项都齐。 */
  const decoratedScene = (overrides: Record<string, unknown> = {}) => {
    const base = sceneWithRect();
    return sceneWithRect({
      page: {
        ...base.page,
        frame,
        watermark,
        decorations: decorations(),
      },
      ...overrides,
    });
  };

  const symbolGroups = [{ category: "basic", name: "", symbols: [] }];
  const quickStyles = { shape: [], connector: [], text: [] };
  const templateCatalog = { categories: [] };
  return {
    decoratedScene,
    mocks: {
      getAppInfo: vi.fn(() => Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" })),
      newDocument: vi.fn(() => Promise.resolve(sceneWithRect())),
      newDocFromTemplate: vi.fn(() => Promise.resolve(sceneWithRect())),
      getScene: vi.fn(() => Promise.resolve(sceneWithRect())),
      insertShape: vi.fn(() => Promise.resolve(sceneWithRect())),
      setSelection: vi.fn(() => Promise.resolve(sceneWithRect())),
      pickAt: vi.fn(() => Promise.resolve(sceneWithRect())),
      marqueeSelect: vi.fn(() => Promise.resolve(sceneWithRect())),
      deleteSelection: vi.fn(() => Promise.resolve(sceneWithRect())),
      beginGesture: vi.fn(() => Promise.resolve(sceneWithRect())),
      updateGesture: vi.fn(() => Promise.resolve(sceneWithRect())),
      endGesture: vi.fn(() => Promise.resolve(sceneWithRect())),
      cancelGesture: vi.fn(() => Promise.resolve(sceneWithRect())),
      undoScene: vi.fn(() => Promise.resolve(sceneWithRect())),
      redoScene: vi.fn(() => Promise.resolve(sceneWithRect())),
      restoreDocument: vi.fn().mockResolvedValue(null),
      insertText: vi.fn(() => Promise.resolve(sceneWithRect())),
      mermaidParse: vi.fn(),
      mermaidInsert: vi.fn(),
      connectorInsert: vi.fn(() => Promise.resolve(sceneWithRect())),
      connectedShapeInsert: vi.fn(() => Promise.resolve(sceneWithRect())),
      selectAllElements: vi.fn(() => Promise.resolve(sceneWithRect())),
      selectByKind: vi.fn(() => Promise.resolve(sceneWithRect())),
      arrangeElements: vi.fn(() => Promise.resolve(sceneWithRect())),
      clipboardAction: vi.fn(() => Promise.resolve(sceneWithRect())),
      setElementStyle: vi.fn(() => Promise.resolve(sceneWithRect())),
      setTextStyleOf: vi.fn(() => Promise.resolve(sceneWithRect())),
      commitElementText: vi.fn(() => Promise.resolve(sceneWithRect())),
      pageAction: vi.fn(() => Promise.resolve(sceneWithRect())),
      hoverGuides: vi.fn(() => Promise.resolve([])),
      gluePointsOf: vi.fn(() => Promise.resolve([])),
      pagesRender: vi.fn(() => Promise.resolve([])),
      copyStyle: vi.fn(() => Promise.resolve(sceneWithRect())),
      applyTheme: vi.fn(() => Promise.resolve(sceneWithRect())),
      themeCatalog: vi.fn(() => Promise.resolve([])),
      symbolCatalog: vi.fn(() => Promise.resolve(symbolGroups)),
      stencilImport: vi.fn(() => Promise.reject(new Error("没有导入替身"))),
      fontFamilies: vi.fn(() => Promise.resolve([])),
      textFind: vi.fn(() => Promise.resolve([])),
      textReplace: vi.fn(() => Promise.resolve({})),
      docStats: vi.fn(() => Promise.resolve([])),
      appSettingsGet: vi.fn(() => Promise.resolve(defaultAppSettings)),
      appSettingsSet: vi.fn((settings) => Promise.resolve(settings)),
      templateCatalog: vi.fn(() => Promise.resolve(templateCatalog)),
      quickStyleCatalog: vi.fn(() => Promise.resolve(quickStyles)),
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

import App from "./App";
import { changeLanguage } from "./i18n";
import { FrameTitleDialog } from "./editor/FrameTitleDialog";
import type { PageFrame } from "./lib/types/bindings/PageFrame";

/** 等已发出的命令替身跑完（页面动作 → 场景回来 → 重画）。 */
const settle = () => act(async () => {});

/** 页面命令替身收到的调用（按真实命令的入参类型看）。 */
interface PageCall {
  action: {
    kind: string;
    frame?: PageFrame | null;
    session?: string;
    watermark?: { text: string; opacity: number } | null;
  };
  zoom: number;
}
const pageCalls = () => mocks.pageAction.mock.calls as unknown as [PageCall][];

describe("页面装饰（边框和标题 / 水印）", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const key of ["library.categories", "editor.view", "editor.rulerUnit", "editor.panel"])
      window.localStorage.removeItem(key);
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.restoreDocument.mockResolvedValue(null);
    mocks.themeCatalog.mockResolvedValue([]);
    mocks.symbolCatalog.mockResolvedValue([{ category: "basic", name: "", symbols: [] }]);
    mocks.fontFamilies.mockResolvedValue([]);
    mocks.textFind.mockResolvedValue([]);
    mocks.docStats.mockResolvedValue([]);
    mocks.templateCatalog.mockResolvedValue({ categories: [] });
    mocks.quickStyleCatalog.mockResolvedValue({ shape: [], connector: [], text: [] });
    mocks.pagesRender.mockResolvedValue([]);
  });

  /** 以给定场景打开编辑器。 */
  async function openEditor(scene: Record<string, unknown>) {
    const toScene = () => Promise.resolve(scene as never);
    mocks.newDocument.mockImplementation(toScene);
    mocks.getScene.mockImplementation(toScene);
    for (const name of [
      "insertShape",
      "setSelection",
      "pickAt",
      "marqueeSelect",
      "deleteSelection",
      "beginGesture",
      "updateGesture",
      "endGesture",
      "cancelGesture",
      "undoScene",
      "redoScene",
      "insertText",
      "connectorInsert",
      "connectedShapeInsert",
      "selectAllElements",
      "selectByKind",
      "arrangeElements",
      "clipboardAction",
      "setElementStyle",
      "setTextStyleOf",
      "commitElementText",
      "pageAction",
      "copyStyle",
      "applyTheme",
    ] as const) {
      mocks[name].mockImplementation(toScene);
    }
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    // 测试首轮需等异步编辑器模块加载，再检查文档及装饰层。
    await screen.findByRole("tab", { name: "开始" }, { timeout: 5000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  it("画布上画出页面装饰：水印、边框、标题各在其位，且不是元素（不可点选）", async () => {
    const { container } = await openEditor(decoratedScene());
    const layer = container.querySelector('[data-canvas="decorations"]');
    expect(layer).not.toBeNull();
    expect(layer?.getAttribute("aria-hidden")).toBe("true");
    // 边框是一条只描边的路径
    const frameNode = layer?.querySelector('[data-decoration="frame"]');
    expect(frameNode?.getAttribute("d")).toBe("M12 12 H830 V583 H12 Z");
    expect(frameNode?.getAttribute("fill")).toBe("none");
    // 标题文字
    expect(layer?.querySelector('[data-decoration="title"]')?.textContent).toBe("季度复盘");
    // 平铺水印：一个锚点一组，整体带不透明度
    const watermark = layer?.querySelector('[data-decoration="watermark"]');
    expect(watermark?.getAttribute("opacity")).toBe("0.15");
    expect(watermark?.querySelectorAll("g")).toHaveLength(3);
    // 装饰层在元素层之前（背景与网格之上、元素之下）
    const content = container.querySelector('[data-canvas="content"]');
    if (!layer || !content) throw new Error("两层都要在");
    expect(
      layer.compareDocumentPosition(content) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("设计 → 「边框和标题选项…」：改动即时下发页面命令，同一次打开的调整带同一个会话标识；取消撤销那一步", async () => {
    await openEditor(decoratedScene());
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    fireEvent.click(screen.getByRole("button", { name: "边框和标题更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "边框和标题选项…" }));
    const dialog = await screen.findByRole("dialog", { name: "边框和标题" });

    // 改「位置」：底左（即时生效）
    fireEvent.click(within(dialog).getByRole("button", { name: "底左" }));
    await settle();
    let last = pageCalls().at(-1)?.[0];
    expect(last?.action.kind).toBe("set_frame");
    expect(last?.action.frame?.title?.position).toBe("bottom_left");
    expect(last?.action.session).toBeTruthy();
    const session = last?.action.session;
    // 再改一次：同一个会话标识（引擎把它们并成一步撤销）
    fireEvent.click(within(dialog).getByRole("button", { name: "顶中" }));
    await settle();
    last = pageCalls().at(-1)?.[0];
    expect(last?.action.frame?.title?.position).toBe("top_center");
    expect(last?.action.session).toBe(session);

    // 取消：撤销那一步，页面回到打开前的样子
    const undosBefore = mocks.undoScene.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(mocks.undoScene.mock.calls.length).toBe(undosBefore + 1));
    expect(screen.queryByRole("dialog", { name: "边框和标题" })).not.toBeInTheDocument();
  });

  it("边框和标题对话框：勾掉「显示边框」后下发的是只有标题的那份", async () => {
    await openEditor(decoratedScene());
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    fireEvent.click(screen.getByRole("button", { name: "边框和标题更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "边框和标题选项…" }));
    const dialog = await screen.findByRole("dialog", { name: "边框和标题" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "显示边框" }));
    await settle();
    const last = pageCalls().at(-1)?.[0];
    expect(last?.action.kind).toBe("set_frame");
    expect(last?.action.frame?.border).toBeNull();
    expect(last?.action.frame?.title?.text).toBe("季度复盘");
    // 确定：不再撤销
    const undosBefore = mocks.undoScene.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    expect(mocks.undoScene.mock.calls.length).toBe(undosBefore);
  });

  it("水印对话框：改不透明度走页面命令，取消撤销那一步", async () => {
    await openEditor(decoratedScene());
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    fireEvent.click(screen.getByRole("button", { name: "水印更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "自定义水印…" }));
    const dialog = await screen.findByRole("dialog", { name: "自定义水印" });
    const opacity = within(dialog).getByRole("textbox", { name: "不透明度" });
    fireEvent.change(opacity, { target: { value: "40" } });
    fireEvent.keyDown(opacity, { key: "Enter" });
    await settle();
    const last = pageCalls().at(-1)?.[0];
    expect(last?.action.kind).toBe("set_watermark");
    expect(last?.action.watermark?.text).toBe("草稿");
    expect(last?.action.watermark?.opacity).toBe(40);
    expect(last?.action.session).toBeTruthy();

    const undosBefore = mocks.undoScene.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(mocks.undoScene.mock.calls.length).toBe(undosBefore + 1));
  });

  it("幻灯片演示里也画页面装饰", async () => {
    const preview = {
      index: 0,
      id: "p1",
      name: "页面-1",
      width: 842,
      height: 595,
      background: null,
      decorations: decoratedScene().page.decorations,
      items: [],
    };
    // 演示用的每页预览由引擎只读地渲染（与场景同一份装饰）
    mocks.pagesRender.mockResolvedValue([preview] as unknown as never[]);
    await openEditor(decoratedScene());
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "从首页开始" }));
    const dialog = await screen.findByRole("dialog", { name: "幻灯片演示" });
    await waitFor(() =>
      expect(
        dialog.querySelector('[data-canvas="slide"] [data-decoration="watermark"]'),
      ).not.toBeNull(),
    );
    expect(dialog.querySelectorAll('[data-canvas="slide"] [data-decoration="watermark"] g')).toHaveLength(3);
  });

  it("页面导航器的小窗里也有页面装饰", async () => {
    // jsdom 没有布局：先把视口报成 1000×700（与 App.test 的页面导航用例同一做法）
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      const { container } = await openEditor(decoratedScene());
      fireEvent.click(screen.getByRole("tab", { name: "视图" }));
      fireEvent.click(
        screen.getByRole("button", { name: "页面导航" }),
      );
      const nav = await screen.findByRole("group", { name: "页面导航器" });
      expect(nav.querySelector('[data-canvas="decorations"]')).not.toBeNull();
      expect(container.querySelector('[data-page-navigator]')).not.toBeNull();
    } finally {
      height.mockRestore();
      vi.restoreAllMocks();
    }
  });
});

describe("边框和标题对话框（单元）", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("一打开就带当前页的值；改标题文字即时下发；关掉后再改不再下发", async () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onCancelStep = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(
      <FrameTitleDialog
        frame={(decoratedScene().page as unknown as { frame: PageFrame }).frame}
        pageName="页面-1"
        onApply={onApply}
        onCancelStep={onCancelStep}
        onClose={onClose}
      />,
    );
    const dialog = screen.getByRole("dialog", { name: "边框和标题" });
    expect(within(dialog).getByRole("textbox", { name: "标题文字" })).toHaveValue("季度复盘");
    expect(within(dialog).getByRole("button", { name: "底中" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const title = within(dialog).getByRole("textbox", { name: "标题文字" });
    fireEvent.change(title, { target: { value: "年度总结" } });
    await waitFor(() => expect(onApply).toHaveBeenCalled());
    const [frame] = onApply.mock.calls.at(-1) as unknown as [PageFrame, string];
    expect(frame.title?.text).toBe("年度总结");
    // 会话标识每次打开一个（同一份对话框里多次调整共用）
    const session = (onApply.mock.calls.at(-1) as unknown as [PageFrame, string])[1];
    expect(session).toMatch(/\S/);
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    expect(onClose).toHaveBeenCalled();
    expect(onCancelStep).not.toHaveBeenCalled();
  });

  it("没改就取消：不撤销（不误伤上一步操作）", () => {
    const onApply = vi.fn(() => Promise.resolve());
    const onCancelStep = vi.fn(() => Promise.resolve());
    render(
      <FrameTitleDialog
        frame={null}
        pageName="页面-1"
        onApply={onApply}
        onCancelStep={onCancelStep}
        onClose={() => undefined}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onApply).not.toHaveBeenCalled();
    expect(onCancelStep).not.toHaveBeenCalled();
  });
});