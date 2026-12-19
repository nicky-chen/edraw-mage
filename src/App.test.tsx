import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks, sceneWithRect, selectionOfRect, symbolGroups } = vi.hoisted(() => {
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
    page: {
      id: "p1",
      name: "页面-1",
      index: 0,
      width: 842,
      height: 595,
      background: null,
      auto_expand: false,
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
    pages: [{ id: "p1", name: "页面-1", index: 0, width: 842, height: 595, background: null }],
    text_defaults: {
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
    },
    glue_points: [],
    waypoints: [],
    content_bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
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
    resizable: true,
  };
  const scene = () => Promise.resolve(sceneWithRect());
  /** 符号目录替身：两个分类、三个符号（圆柱带细节线）。 */
  const symbol = (
    id: ShapeKind,
    width: number,
    height: number,
    path: string,
    details = "",
    filled = true,
  ) => ({ id, name: "", width, height, path, details, filled });
  const symbolGroups: SymbolGroup[] = [
    {
      category: "basic",
      name: "",
      symbols: [
        symbol("rectangle", 120, 80, "M0 0 H120 V80 H0 Z"),
        symbol("rounded_rectangle", 160, 100, "M16 0 H144 A16 16 0 0 1 160 16 Z"),
        symbol(
          "cylinder",
          100,
          140,
          "M0 20 V120 A50 20 0 0 0 100 120 Z",
          "M0 20 A50 20 0 0 0 100 20",
        ),
      ],
    },
    {
      category: "flowchart",
      name: "",
      symbols: [symbol("decision", 140, 80, "M70 0 L140 40 L70 80 L0 40 Z")],
    },
  ];
  return {
    sceneWithRect,
    selectionOfRect,
    symbolGroups,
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
      cancelGesture: vi.fn(scene),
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
      gluePointsOf: vi.fn(() => Promise.resolve<{ x: number; y: number }[]>([])),
      pagesRender: vi.fn(() =>
        Promise.resolve([
          {
            index: 0,
            id: "p1",
            name: "页面-1",
            width: 842,
            height: 595,
            background: null,
            items: [],
          },
          {
            index: 1,
            id: "p2",
            name: "页面-2",
            width: 842,
            height: 595,
            background: null,
            items: [],
          },
          {
            index: 2,
            id: "p3",
            name: "页面-3",
            width: 842,
            height: 595,
            background: null,
            items: [],
          },
        ]),
      ),
      copyStyle: vi.fn(scene),
      applyTheme: vi.fn(scene),
      themeCatalog: vi.fn<() => Promise<ThemeSummary[]>>(() => Promise.resolve([])),
      symbolCatalog: vi.fn<() => Promise<SymbolGroup[]>>(() => Promise.resolve(symbolGroups)),
      stencilImport: vi.fn<(req: StencilImportRequest) => Promise<StencilImportReport>>(() =>
        Promise.reject(new Error("这条用例没有配置导入替身")),
      ),
      fontFamilies: vi.fn<() => Promise<string[]>>(() => Promise.resolve([])),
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
import type { beginGesture as BeginGesture } from "@/lib/ipc";
import type { insertShape as InsertShape } from "@/lib/ipc";
import type { updateGesture as UpdateGesture } from "@/lib/ipc";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { StencilImportReport } from "@/lib/types/bindings/StencilImportReport";
import type { StencilImportRequest } from "@/lib/types/bindings/StencilImportRequest";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import { PAGE, PAN_OVERSCROLL, fitZoom, pagePlacement } from "./editor/layout";
import App from "./App";
import { changeLanguage } from "./i18n";

/** 文字样式补丁里各字段都是「不改」。 */
const emptyTextPatch = {
  font_family: null,
  font_size: null,
  color: null,
  bold: null,
  italic: null,
  underline: null,
  align: null,
  v_align: null,
  line_height: null,
  list: null,
  script: null,
  highlight: null,
};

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

  it("「更多符号」打开符号库目录，Esc 关闭", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const dialog = screen.getByRole("dialog", { name: "符号库" });
    // 「基本形状」在左侧分类与右侧库卡片里各出现一次；卡片上是目录里的符号预览
    expect(await within(dialog).findAllByText("基本形状")).toHaveLength(2);
    expect(within(dialog).getAllByRole("button", { name: "已添加" })).toHaveLength(2);
    // 基本形状卡片上画着目录里全部 3 个符号的缩略图
    const card = within(dialog)
      .getByText("基本形状", { selector: "span" })
      .closest("div.rounded-lg");
    expect(card?.querySelectorAll("svg")).toHaveLength(3);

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
    "cancelGesture",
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

  function viewportOf(container: HTMLElement) {
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");
    return viewport;
  }

  /** 返回场景的命令替身给出的场景类型。 */
  type MockScene = Awaited<ReturnType<typeof mocks.beginGesture>>;

  /** 等已发出的命令替身的回调跑完（拾取返回后画布才进入「按下了、还没拖」的状态）。 */
  const settle = () => act(async () => {});

  /** 按下 → 移动 → 抬起（都发在视口上；按下可以指定落在别的节点上）。 */
  function pointer(
    viewport: Element,
    step: "down" | "move" | "up",
    target: Element | undefined,
    clientX: number,
    clientY: number,
    extra: Record<string, unknown> = {},
  ) {
    const base = { clientX, clientY, pointerId: 7, ...extra };
    const node = target ?? viewport;
    if (step === "down") fireEvent.pointerDown(node, { button: 0, buttons: 1, ...base });
    else if (step === "move") fireEvent.pointerMove(node, { buttons: 1, ...base });
    else fireEvent.pointerUp(node, { button: 0, ...base });
  }

  /** 撤销后的场景：重做可用。 */
  const sceneAfterUndo = () => {
    const doc = { ...sceneWithRect().doc, can_redo: true };
    return Promise.resolve(sceneWithRect({ doc }));
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    // 符号库面板显示哪些分类是记在本地的：每条用例都从「没记过」开始，不互相串
    window.localStorage.removeItem("library.categories");
    // 视图选项卡的显示开关同理：默认每条用例都是出厂值（吸附开着等）
    window.localStorage.removeItem("editor.view");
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

  it("符号库面板：符号来自引擎目录，画布尺寸未知时按默认尺寸插到页面中心", async () => {
    await openEditor();
    const pane = screen.getByRole("complementary", { name: "符号" });

    // 分类分组、缩略图照目录里的路径画（圆柱还带一条细节线）
    expect(within(pane).getByText("基本形状")).toBeInTheDocument();
    expect(within(pane).getByText("流程图")).toBeInTheDocument();
    const cylinder = within(pane).getByRole("button", { name: "圆柱" });
    expect(cylinder.querySelectorAll("path")).toHaveLength(2);

    fireEvent.click(within(pane).getByRole("button", { name: "圆角矩形" }));
    expect(mocks.insertShape).toHaveBeenCalledWith({
      shape: "rounded_rectangle",
      // (842−160)/2 = 341；(595−100)/2 = 247.5 → 248
      x: 341,
      y: 248,
      width: 160,
      height: 100,
      zoom: 1,
      // jsdom 没有布局、画布量不出尺寸：不限找空位的范围
      within: null,
      stencil: null,
    });
  });

  it("符号包：装进来的符号进符号库与形状菜单，插入 / 替换带上符号引用", async () => {
    const pack: SymbolGroup[] = [
      {
        category: "basic",
        name: "",
        symbols: [
          {
            id: "rectangle",
            name: "",
            width: 120,
            height: 80,
            path: "M0 0 H120 V80 H0 Z",
            details: "",
            filled: true,
          },
        ],
      },
      {
        // 符号包：分类名是包名，符号标识是 `包/符号`、名字取自包里
        category: "pack/demo",
        name: "演示符号",
        symbols: [
          {
            id: "demo/hex",
            name: "六边形",
            width: 100,
            height: 80,
            path: "M0 40 L25 0 L75 0 L100 40 L75 80 L25 80 Z",
            details: "",
            filled: true,
          },
        ],
      },
    ];
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve(pack));
    await openEditorWith({ selection: selectionOfRect });

    const pane = screen.getByRole("complementary", { name: "符号" });
    expect(within(pane).getByText("演示符号")).toBeInTheDocument();
    fireEvent.click(within(pane).getByRole("button", { name: "六边形" }));
    expect(mocks.insertShape).toHaveBeenLastCalledWith({
      // 符号包里的符号：形状给替身矩形，引用靠 `包/符号`
      shape: "rectangle",
      stencil: "demo/hex",
      x: 371,
      y: 258,
      width: 100,
      height: 80,
      zoom: 1,
      within: null,
    });
    // 搜索按包里写的名字
    fireEvent.change(within(pane).getByRole("searchbox", { name: "搜索符号" }), {
      target: { value: "六边" },
    });
    expect(within(pane).getByRole("button", { name: "六边形" })).toBeInTheDocument();
    expect(within(pane).queryByRole("button", { name: "矩形" })).not.toBeInTheDocument();

    // 功能区「形状」菜单：符号包自成一段，组名是包名
    fireEvent.click(screen.getByRole("button", { name: "形状" }));
    const shapeMenu = await screen.findByRole("menu", { name: "形状" });
    expect(within(shapeMenu).getByRole("group", { name: "演示符号" })).toBeInTheDocument();
    fireEvent.click(within(shapeMenu).getByRole("button", { name: "六边形" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 替换形状换成符号包里的符号
    fireEvent.click(screen.getByRole("button", { name: "替换形状" }));
    const replaceMenu = await screen.findByRole("menu", { name: "替换形状" });
    fireEvent.click(within(replaceMenu).getByRole("button", { name: "六边形" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "replace_shape", shape: "rectangle", stencil: "demo/hex" },
      zoom: 1,
    });
  });

  it("替换形状菜单：选中的是符号包里的符号时，标出它在包里的那一格", async () => {
    const catalog: SymbolGroup[] = [
      {
        category: "pack/demo",
        name: "演示符号",
        symbols: [
          {
            id: "demo/hex",
            name: "六边形",
            width: 100,
            height: 80,
            path: "M0 40 L25 0 L75 0 L100 40 L75 80 L25 80 Z",
            details: "",
            filled: true,
          },
        ],
      },
    ];
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve(catalog));
    // 选中一个符号包里的图形：渲染项带 `stencil`，不带内置形状名
    const [rect] = sceneWithRect().items;
    await openEditorWith({
      selection: selectionOfRect,
      items: [{ ...rect, shape: null, stencil: "demo/hex" }],
    });

    fireEvent.click(screen.getByRole("button", { name: "替换形状" }));
    const menu = await screen.findByRole("menu", { name: "替换形状" });
    expect(within(menu).getByRole("button", { name: "六边形" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("符号库面板：画布量出尺寸后，符号插到可视区正中，并带上可视区范围", async () => {
    // jsdom 没有布局：把画布的尺寸报成 1000×700
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      await openEditor();

      const pane = screen.getByRole("complementary", { name: "符号" });
      fireEvent.click(within(pane).getByRole("button", { name: "矩形" }));
      // 替身按零参函数推断入参，这里按真实命令的入参类型取最近一次调用
      const lastCall = mocks.insertShape.mock.lastCall as
        Parameters<typeof InsertShape> | undefined;
      const request = lastCall?.[0];
      expect(request).toBeDefined();
      const visible = request?.within;
      expect(visible).not.toBeNull();
      // 页面在视口里居中：可视区正中就是页面中心 (421, 297.5)；落点取整，所以允许差半点
      const near = (actual: number | undefined, expected: number) =>
        expect(Math.abs((actual ?? NaN) - expected)).toBeLessThanOrEqual(0.5);
      near(request!.x + request!.width / 2, 421);
      near(request!.y + request!.height / 2, 297.5);
      // 整个图形落在可视区里，四周还留着让开滚动条的边
      expect(visible!.min_x).toBeLessThan(request!.x);
      expect(visible!.min_y).toBeLessThan(request!.y);
      expect(visible!.max_x).toBeGreaterThan(request!.x + request!.width);
      expect(visible!.max_y).toBeGreaterThan(request!.y + request!.height);
      // 缩放跟着视口整页适配
      expect(request!.zoom).toBe(fitZoom(1000, 700, PAGE));
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("视图选项卡：页边距 / 分页符 / 动作按钮 / 极速连接的开关作用到画布", async () => {
    window.localStorage.removeItem("editor.view");
    // 内容伸到了页面的左、上、右三边之外：分页符应画出左、上、右与两个上角共五块邻接「页」
    await openEditorWith({
      content_bounds: { min_x: -120, min_y: -80, max_x: 900, max_y: 180 },
    });
    expect(document.querySelectorAll("[data-canvas='page-break']")).toHaveLength(5);
    expect(document.querySelector("[data-canvas='margins']")).not.toBeNull();

    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("checkbox", { name: "分页符" }));
    expect(document.querySelectorAll("[data-canvas='page-break']")).toHaveLength(0);
    fireEvent.click(screen.getByRole("checkbox", { name: "页边距" }));
    expect(document.querySelector("[data-canvas='margins']")).toBeNull();
    // 记在本地
    expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
      pageBreak: false,
      margins: false,
    });
    window.localStorage.removeItem("editor.view");

    // 极速连接：悬浮到没选中的图形上就显示它的胶点，从胶点按下直接拉线
    mocks.gluePointsOf.mockImplementation(() =>
      Promise.resolve([
        { x: 160, y: 100 },
        { x: 220, y: 140 },
      ]),
    );
    const shape = document.querySelector("g[data-element-id='e1']")?.firstElementChild as Element;
    fireEvent.pointerOver(shape, { clientX: 160, y: 110 });
    await waitFor(() =>
      expect(document.querySelectorAll("[data-canvas='glue'][data-for='e1']")).toHaveLength(2),
    );

    // 动作按钮：关掉后悬浮图形不再出「+」（胶点还在）
    expect(document.querySelector("[data-quick-add]")).not.toBeNull();
    fireEvent.click(screen.getByRole("checkbox", { name: "动作按钮" }));
    expect(document.querySelector("[data-quick-add]")).toBeNull();
    const glues = document.querySelectorAll("[data-canvas='glue'][data-for='e1']");
    expect(glues.length).toBe(2);
    const viewport = viewportOf(document.body);
    fireEvent.pointerDown(glues[1], {
      button: 0,
      buttons: 1,
      clientX: 220,
      clientY: 140,
      pointerId: 9,
    });
    // 按在胶点上还没拖：不开手势
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    fireEvent.pointerMove(viewport, { buttons: 1, clientX: 260, clientY: 140, pointerId: 9 });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
        kind: {
          kind: "connect",
          start: { kind: "port", element_id: "e1", port: { kind: "index", index: 1 } },
        },
        x: 220,
        y: 140,
        zoom: 1,
      }),
    );
    fireEvent.pointerUp(viewport, { button: 0, clientX: 260, clientY: 140, pointerId: 9 });
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenLastCalledWith({ x: 260, y: 140, zoom: 1, shift: false }),
    );
  });

  it("视图选项卡：页面设置——适应到绘图、自动扩展、方向与页面大小；普通 / 背景视图", async () => {
    await openEditorWith();
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));

    fireEvent.click(screen.getByRole("button", { name: "页面适应到绘图" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "fit_to_drawing" },
      zoom: 1,
    });

    fireEvent.click(screen.getByRole("checkbox", { name: "自动扩展" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "set_auto_expand", enabled: true },
      zoom: 1,
    });

    // 方向：A4 横向 → 纵向（宽高对调）
    fireEvent.click(screen.getByRole("button", { name: "方向" }));
    fireEvent.click(await screen.findByRole("button", { name: "纵向" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "resize", width: 595, height: 842 },
      zoom: 1,
    });
    // 页面大小：保持横向，换成 A5
    fireEvent.click(screen.getByRole("button", { name: "页面大小" }));
    fireEvent.click(await screen.findByRole("option", { name: "A5" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "resize", width: 595, height: 420 },
      zoom: 1,
    });

    // 背景视图：页面内容淡化、样式面板打开；普通视图还原
    const normal = screen.getByRole("button", { name: "普通视图" });
    const background = screen.getByRole("button", { name: "背景视图" });
    expect(normal).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(background);
    expect(background).toHaveAttribute("aria-pressed", "true");
    expect(normal).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector("[data-canvas='content']")).toHaveClass("opacity-20");
    expect(screen.getByRole("button", { name: "样式" })).toHaveAttribute("aria-pressed", "true");
    // 背景视图是临时状态，不记到本地
    expect(window.localStorage.getItem("editor.view") ?? "").not.toContain("background");
    fireEvent.click(normal);
    expect(document.querySelector("[data-canvas='content']")).not.toHaveClass("opacity-20");
  });

  it("幻灯片：从首页 / 从当前页 / 自定义选择页面；页面预览只放当前页", async () => {
    const page = (index: number) => ({
      id: `p${index + 1}`,
      name: `页面-${index + 1}`,
      index,
      width: 842,
      height: 595,
      background: null,
      auto_expand: false,
    });
    await openEditorWith({
      pages: [page(0), page(1), page(2)],
      doc: {
        id: "d1",
        title: "未命名文档",
        page_count: 3,
        active_page: 1,
        can_undo: true,
        can_redo: false,
        dirty: false,
      },
    });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));

    // 从首页开始：三页都放，第一页在最前
    fireEvent.click(screen.getByRole("button", { name: "从首页开始" }));
    await screen.findByText("1 / 3");
    expect(
      within(screen.getByRole("dialog", { name: "幻灯片演示" })).getByText("页面-1"),
    ).toBeInTheDocument();
    expect(document.querySelector("[data-canvas='slide']")).not.toBeNull();
    // 方向键翻页；演示期间编辑器的快捷键不响应（方向键原本是微调）
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await screen.findByText("2 / 3");
    expect(mocks.arrangeElements).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "PageUp" });
    await screen.findByText("1 / 3");
    // 退出后编辑器照常
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("1 / 3")).not.toBeInTheDocument());
    expect(mocks.setSelection).not.toHaveBeenCalled();

    // 从当前页开始：当前是第二页，放到最后一页
    fireEvent.click(screen.getByRole("button", { name: "从当前页开始" }));
    await screen.findByText("1 / 2");
    expect(
      within(screen.getByRole("dialog", { name: "幻灯片演示" })).getByText("页面-2"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "退出演示" }));
    await waitFor(() => expect(screen.queryByText("1 / 2")).not.toBeInTheDocument());

    // 页面预览：只放当前页
    fireEvent.click(screen.getByRole("button", { name: "页面预览" }));
    await screen.findByText("1 / 1");
    expect(
      within(screen.getByRole("dialog", { name: "幻灯片演示" })).getByText("页面-2"),
    ).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "退出演示" }));
    await waitFor(() => expect(screen.queryByText("1 / 1")).not.toBeInTheDocument());

    // 自定义幻灯片：去掉第一页，从第二页放起
    fireEvent.click(screen.getByRole("button", { name: "自定义幻灯片" }));
    const dialog = await screen.findByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "页面-1" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "开始演示" }));
    await screen.findByText("1 / 2");
    expect(
      within(screen.getByRole("dialog", { name: "幻灯片演示" })).getByText("页面-2"),
    ).toBeInTheDocument();
  });

  it("视口平移：滚轮平移、空格 / 中键拖拽、拖滚动条；整页适配回到居中", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      await openEditor();
      const viewport = document.querySelector("[data-canvas-viewport]") as HTMLElement;
      const page = document.querySelector("[data-canvas='page']") as SVGSVGElement;
      // 整页适配后缩放 95.8%：页面 806.6×570，横向居中
      const homeX = (1000 - 842 * fitZoom(1000, 700, PAGE)) / 2;
      await waitFor(() => expect(parseFloat(page.style.top)).toBeCloseTo(65, 3));

      // Ctrl + 滚轮围绕指针位置缩放：指针底下的文档点不动（页面不再居中）
      const zoomBefore = parseFloat(page.getAttribute("width") ?? "0") / 842;
      const anchorDoc = (y: number) => (y - 65) / zoomBefore;
      fireEvent.wheel(viewport, { deltaY: -100, ctrlKey: true, clientX: 400, clientY: 200 });
      const zoomAfter = parseFloat(page.getAttribute("width") ?? "0") / 842;
      expect(zoomAfter).toBeGreaterThan(zoomBefore);
      expect(parseFloat(page.style.top) + anchorDoc(200) * zoomAfter).toBeCloseTo(200, 3);
      expect(parseFloat(page.style.left)).toBeLessThan(homeX);
      expect(mocks.beginGesture).not.toHaveBeenCalled();

      // 整页适配：缩放回去、页面回到居中
      fireEvent.click(screen.getByRole("button", { name: "整页" }));
      await waitFor(() => expect(parseFloat(page.style.top)).toBeCloseTo(65, 3));
      expect(parseFloat(page.style.left)).toBeCloseTo(homeX, 3);

      // 滚轮往下滚 120px：页面跟着往上走
      fireEvent.wheel(viewport, { deltaY: 120 });
      expect(parseFloat(page.style.top)).toBeCloseTo(65 + 120, 3);
      expect(mocks.beginGesture).not.toHaveBeenCalled();

      // 空格 + 拖拽：指针往右、往上走，页面跟着走
      fireEvent.keyDown(window, { key: " " });
      fireEvent.pointerDown(viewport, { button: 0, clientX: 100, clientY: 100, pointerId: 3 });
      fireEvent.pointerMove(viewport, {
        button: 0,
        buttons: 1,
        clientX: 150,
        clientY: 40,
        pointerId: 3,
      });
      fireEvent.pointerUp(viewport, { button: 0, clientX: 150, clientY: 40, pointerId: 3 });
      fireEvent.keyUp(window, { key: " " });
      expect(parseFloat(page.style.left)).toBeCloseTo(homeX + 50, 3);
      expect(parseFloat(page.style.top)).toBeCloseTo(65 + 120 - 60, 3);
      expect(mocks.beginGesture).not.toHaveBeenCalled();

      // 中键拖拽同理
      fireEvent.pointerDown(viewport, { button: 1, clientX: 0, clientY: 0, pointerId: 4 });
      fireEvent.pointerMove(viewport, {
        button: 1,
        buttons: 4,
        clientX: 30,
        clientY: 0,
        pointerId: 4,
      });
      fireEvent.pointerUp(viewport, { button: 1, clientX: 30, clientY: 0, pointerId: 4 });
      expect(parseFloat(page.style.left)).toBeCloseTo(homeX + 80, 3);

      // 拖滚动条：把竖向滚动条拖到底，页面滚到最上面（最多再露出一段工作区）
      const bar = screen.getByRole("scrollbar", { name: "垂直滚动条" });
      expect(bar).toHaveAttribute("aria-orientation", "vertical");
      fireEvent.pointerDown(bar, { button: 0, clientY: 600, pointerId: 5 });
      fireEvent.pointerMove(bar, { buttons: 1, clientY: 640, pointerId: 5 });
      fireEvent.pointerUp(bar, { clientY: 640, pointerId: 5 });
      expect(parseFloat(page.style.top)).toBeCloseTo(65 + PAN_OVERSCROLL, 3);
      expect(bar).toHaveAttribute("aria-valuenow", "100");

      // 整页适配：平移也归零
      fireEvent.click(screen.getByRole("button", { name: "整页" }));
      await waitFor(() => expect(parseFloat(page.style.top)).toBeCloseTo(65, 3));
      expect(parseFloat(page.style.left)).toBeCloseTo(homeX, 3);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("符号库面板：搜索按符号名过滤；收起 / 展开全部", async () => {
    await openEditor();
    const pane = screen.getByRole("complementary", { name: "符号" });

    const search = within(pane).getByRole("searchbox", { name: "搜索符号" });
    fireEvent.change(search, { target: { value: "圆柱" } });
    expect(within(pane).getByRole("button", { name: "圆柱" })).toBeInTheDocument();
    expect(within(pane).queryByRole("button", { name: "矩形" })).not.toBeInTheDocument();
    // 没有匹配符号的分类整段不显示；「我的库」搜索时不显示
    expect(within(pane).queryByText("流程图")).not.toBeInTheDocument();
    expect(within(pane).queryByText("我的库")).not.toBeInTheDocument();
    fireEvent.change(search, { target: { value: "不存在的符号" } });
    expect(within(pane).getByText("没有匹配的符号库")).toBeInTheDocument();

    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(within(pane).getByRole("button", { name: "收起全部" }));
    expect(within(pane).queryByRole("button", { name: "矩形" })).not.toBeInTheDocument();
    fireEvent.click(within(pane).getByRole("button", { name: "展开全部" }));
    expect(within(pane).getByRole("button", { name: "矩形" })).toBeInTheDocument();
  });

  it("符号库目录对话框：移出的分类不再出现在面板里，并记在本地", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("button", { name: "矩形" });

    fireEvent.click(screen.getByRole("button", { name: "管理" }));
    const dialog = await screen.findByRole("dialog", { name: "符号库" });
    expect(within(dialog).getByRole("button", { name: "思维导图" })).toBeInTheDocument();
    // 后续版本的四个分类都不能加入
    expect(within(dialog).getAllByRole("button", { name: "添加到符号库" })).toHaveLength(4);
    for (const button of within(dialog).getAllByRole("button", { name: "添加到符号库" })) {
      expect(button).toBeDisabled();
    }

    // 移出「流程图」：对话框里只剩「基本形状」一张「已添加」
    fireEvent.click(within(dialog).getAllByRole("button", { name: "已添加" })[1]);
    fireEvent.keyDown(window, { key: "Escape" });
    const pane = screen.getByRole("complementary", { name: "符号" });
    expect(within(pane).queryByText("流程图")).not.toBeInTheDocument();
    expect(within(pane).getByText("基本形状")).toBeInTheDocument();
    // 记下加入了的分类，和这时目录里的全部分类（之后目录里新出现的分类默认加入）
    expect(JSON.parse(window.localStorage.getItem("library.categories") ?? "null")).toEqual({
      added: ["basic"],
      seen: ["basic", "flowchart"],
    });
  });

  it("新装的符号包默认进面板：记过的分类列表不挡它，移出去过的才一直藏着", async () => {
    const pack = (id: string, name: string): SymbolGroup => ({
      category: `pack/${id}`,
      name,
      symbols: [
        {
          id: `${id}/hex`,
          name: "六边形",
          width: 100,
          height: 80,
          path: "M0 40 L25 0 L75 0 L100 40 L75 80 L25 80 Z",
          details: "",
          filled: true,
        },
      ],
    });
    const catalog = [...symbolGroups, pack("one", "符号包一"), pack("two", "符号包二")];
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve(catalog));
    // 上次记的时候目录里只有内置分类，「流程图」被移出去了
    window.localStorage.setItem(
      "library.categories",
      JSON.stringify({ added: ["basic"], seen: ["basic", "flowchart"] }),
    );

    const first = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    const pane = await screen.findByRole("complementary", { name: "符号" });
    await within(pane).findByText("符号包一");
    expect(within(pane).getByText("基本形状")).toBeInTheDocument();
    expect(within(pane).queryByText("流程图")).not.toBeInTheDocument();
    expect(within(pane).getByText("符号包二")).toBeInTheDocument();

    // 把「符号包一」移出去；对话框里它和「符号包二」都是「已添加」
    fireEvent.click(within(pane).getByRole("button", { name: "管理" }));
    const dialog = await screen.findByRole("dialog", { name: "符号库" });
    const card = within(dialog)
      .getByText("符号包一", { selector: "span" })
      .closest("div.rounded-lg");
    fireEvent.click(within(card as HTMLElement).getByRole("button", { name: "已添加" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(within(pane).queryByText("符号包一")).not.toBeInTheDocument();
    expect(within(pane).getByText("符号包二")).toBeInTheDocument();

    // 下次打开：移出去的藏着，没动过的还在
    first.unmount();
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    const reopened = await screen.findByRole("complementary", { name: "符号" });
    await within(reopened).findByText("符号包二");
    expect(within(reopened).queryByText("符号包一")).not.toBeInTheDocument();
    expect(within(reopened).queryByText("流程图")).not.toBeInTheDocument();
  });

  it("符号库分类的旧记录（只有加入了的分类的数组）照样认：没记过的内置分类算见过", async () => {
    window.localStorage.setItem("library.categories", JSON.stringify(["basic"]));
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve(symbolGroups));

    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    const pane = await screen.findByRole("complementary", { name: "符号" });
    await within(pane).findByRole("button", { name: "矩形" });
    expect(within(pane).queryByText("流程图")).not.toBeInTheDocument();
  });

  it("导入符号：选一个符号包文件后交给引擎，装进来的包立刻进面板并记下", async () => {
    const imported: SymbolGroup = {
      category: "pack/imported",
      name: "导入的包",
      symbols: [
        {
          id: "imported/box",
          name: "方框",
          width: 80,
          height: 60,
          path: "M0 0 H80 V60 H0 Z",
          details: "",
          filled: true,
        },
      ],
    };
    mocks.stencilImport.mockImplementation(async () => {
      // 导入成功后符号目录里多了这一组
      mocks.symbolCatalog.mockImplementation(() => Promise.resolve([...symbolGroups, imported]));
      return { id: "imported", name: "导入的包", stencils: 1, persisted: true };
    });

    const { container } = await openEditor();
    const pane = () => screen.getByRole("complementary", { name: "符号" });
    await within(pane()).findByRole("button", { name: "矩形" });
    expect(within(pane()).queryByText("导入的包")).not.toBeInTheDocument();

    // 标题行与「我的库」里的两个「导入符号」都是打开文件选择框
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("符号库面板应有选文件的输入框");
    const openPicker = vi.spyOn(input, "click").mockImplementation(() => undefined);
    const importButtons = within(pane()).getAllByRole("button", { name: "导入符号" });
    expect(importButtons).toHaveLength(2);
    for (const button of importButtons) fireEvent.click(button);
    expect(openPicker).toHaveBeenCalledTimes(2);

    // 选了一个文件：内容原样交给引擎
    const file = new File(['{"schema":1}'], "pack.json", { type: "application/json" });
    fireEvent.change(input, { target: { files: [file] } });
    expect(await within(pane()).findByText("导入的包")).toBeInTheDocument();
    expect(within(pane()).getByRole("button", { name: "方框" })).toBeInTheDocument();
    expect(mocks.stencilImport).toHaveBeenCalledWith({ json: '{"schema":1}' });
    expect(within(pane()).getByRole("status")).toHaveTextContent("已导入「导入的包」：1 个符号");
    // 记成加入了的分类：下次打开还在
    expect(JSON.parse(window.localStorage.getItem("library.categories") ?? "null")).toMatchObject({
      added: ["basic", "flowchart", "pack/imported"],
    });
  });

  it("导入符号：包有问题时报出原因，面板不变；取消选择什么都不做", async () => {
    mocks.stencilImport.mockRejectedValue(new Error("无效输入: 符号包不是合法的 JSON 或结构不对"));
    const { container } = await openEditor();
    const pane = screen.getByRole("complementary", { name: "符号" });
    await within(pane).findByRole("button", { name: "矩形" });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("符号库面板应有选文件的输入框");

    // 选了文件又取消：浏览器回传空列表
    fireEvent.change(input, { target: { files: [] } });
    expect(mocks.stencilImport).not.toHaveBeenCalled();

    fireEvent.change(input, {
      target: { files: [new File(["not json"], "bad.json", { type: "application/json" })] },
    });
    expect(await within(pane).findByRole("alert")).toHaveTextContent(
      "符号包导入失败：无效输入: 符号包不是合法的 JSON 或结构不对",
    );
    expect(within(pane).getByRole("button", { name: "矩形" })).toBeInTheDocument();
    expect(within(pane).queryByText("导入的包")).not.toBeInTheDocument();
    // 失败的提示留着，可以手动关掉
    fireEvent.click(within(pane).getByRole("button", { name: "关闭" }));
    expect(within(pane).queryByRole("alert")).not.toBeInTheDocument();
  });

  it("功能区「形状」下拉插入所选符号；「替换形状」换掉当前图形", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "形状" }));
    const shapeMenu = await screen.findByRole("menu", { name: "形状" });
    fireEvent.click(within(shapeMenu).getByRole("button", { name: "圆柱" }));
    expect(mocks.insertShape).toHaveBeenCalledWith({
      shape: "cylinder",
      // (842−100)/2 = 371；(595−140)/2 = 227.5 → 228
      x: 371,
      y: 228,
      width: 100,
      height: 140,
      zoom: 1,
      within: null,
      stencil: null,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "替换形状" }));
    const replaceMenu = await screen.findByRole("menu", { name: "替换形状" });
    // 当前是矩形：高亮
    expect(within(replaceMenu).getByRole("button", { name: "矩形" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(within(replaceMenu).getByRole("button", { name: "判断" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "replace_shape", shape: "decision", stencil: null },
      zoom: 1,
    });
  });

  it("视图选项卡：标尺 / 参考线 / 网格线的开关作用到画布，并记在本地", async () => {
    window.localStorage.removeItem("editor.view");
    try {
      const first = await openEditorWith({
        guides: [
          { axis: "x", at: 160 },
          { axis: "y", at: 140 },
        ],
      });
      const canvas = (container: HTMLElement) => ({
        rulers: (["ruler-v", "ruler-h"] as const).map(
          (name) => container.querySelector(`[data-canvas='${name}']`) !== null,
        ),
        guides: container.querySelector("[data-canvas='guides']") !== null,
        grid: container.querySelector("[data-canvas='grid']") !== null,
      });
      // 默认：标尺与参考线开着，网格线关着
      expect(canvas(first.container)).toEqual({
        rulers: [true, true],
        guides: true,
        grid: false,
      });

      fireEvent.click(screen.getByRole("tab", { name: "视图" }));
      const toggle = (name: string) => fireEvent.click(screen.getByRole("checkbox", { name }));
      expect(screen.getByRole("checkbox", { name: "标尺" })).toHaveAttribute(
        "aria-checked",
        "true",
      );
      expect(screen.getByRole("checkbox", { name: "网格线" })).toHaveAttribute(
        "aria-checked",
        "false",
      );
      toggle("标尺");
      toggle("参考线");
      toggle("网格线");
      expect(canvas(first.container)).toEqual({
        rulers: [false, false],
        guides: false,
        grid: true,
      });
      // 开着网格线时，网格铺满整页、间距与标尺细刻度一致
      const grid = first.container.querySelector("[data-canvas='grid']");
      expect(grid).toHaveAttribute("width", "842");
      expect(grid).toHaveAttribute("height", "595");
      expect(first.container.querySelector("pattern")).toHaveAttribute("width", "10");
      expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
        ruler: false,
        guides: false,
        grid: true,
      });

      // 关掉文档再打开：开关还是上次的样子
      first.unmount();
      const again = await openEditor();
      const reopened = canvas(again.container);
      expect(reopened).toEqual({ rulers: [false, false], guides: false, grid: true });
    } finally {
      window.localStorage.removeItem("editor.view");
    }
  });

  it("视图选项卡：缩小按比例走一步；页宽 / 整页按视口适配", async () => {
    // jsdom 没有布局：把画布的尺寸报成 1000×700
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      await openEditor();
      const percent = () => screen.getByRole("button", { name: "缩放" });
      // 打开时整页适配：min((1000−150)/842, (700−130)/595) → 96%
      await waitFor(() => expect(percent()).toHaveTextContent(/^96%/));

      fireEvent.click(screen.getByRole("tab", { name: "视图" }));
      fireEvent.click(screen.getByRole("button", { name: "页宽" }));
      // 只按宽度适配：(1000−150)/842 → 101%
      await waitFor(() => expect(percent()).toHaveTextContent(/^101%/));
      // 功能区与状态栏各有一个「缩小」；这里点功能区那个（在文档顺序里靠前）
      fireEvent.click(screen.getAllByRole("button", { name: "缩小" })[0]);
      // 1.0095 ÷ 1.2 → 84%
      await waitFor(() => expect(percent()).toHaveTextContent(/^84%/));
      // 「整页」也是功能区、状态栏各一个
      fireEvent.click(screen.getAllByRole("button", { name: "整页" })[0]);
      await waitFor(() => expect(percent()).toHaveTextContent(/^96%/));
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("画布照渲染项画细节线（只描边、不填充）", async () => {
    const base = sceneWithRect();
    const { container } = await openEditorWith({
      items: [{ ...base.items[0], shape: "cylinder", detail_path: "M0 20 A50 20 0 0 0 100 20" }],
    });
    const detail = canvasNodes(container).item.querySelector("path[fill='none'][d^='M0 20']");
    expect(detail).toBeInTheDocument();
    expect(detail).toHaveAttribute("stroke", "#191919");
  });

  it("指针手势：点在未选中元素上 → 先拾取；拖过阈值才从按下点开拖，移动与抬起转成手势命令", async () => {
    const { container } = await openEditor();
    const { item, svg } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 50, 60);
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 50, y: 60, zoom: 1, additive: false }),
    );
    await settle();
    // 只按下没拖：不开手势
    expect(mocks.beginGesture).not.toHaveBeenCalled();

    // 挪了 2px：没过拖动阈值，仍不开手势（手抖不算拖）
    pointer(viewport, "move", svg, 52, 60);
    expect(mocks.beginGesture).not.toHaveBeenCalled();

    pointer(viewport, "move", svg, 90, 60);
    // 手势从按下点开始：阈值内的那几像素不算位移
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 50,
        y: 60,
        zoom: 1,
      }),
    );
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenLastCalledWith({ x: 90, y: 60, zoom: 1, shift: false }),
    );

    pointer(viewport, "up", svg, 90, 60);
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 90, y: 60, zoom: 1, shift: false }),
    );
  });

  it("原地按下再松开只是一次点击：不开手势、不发手势帧（双击的第二下不会挪动元素）", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 150, 125);
    pointer(viewport, "move", undefined, 153, 125);
    pointer(viewport, "up", undefined, 153, 125);
    await settle();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    expect(mocks.updateGesture).not.toHaveBeenCalled();
    expect(mocks.endGesture).not.toHaveBeenCalled();
  });
  it("抬起丢失：之后无按键的移动结束手势，不让手势悬空", async () => {
    const { container } = await openEditor();
    const { item, svg } = canvasNodes(container);
    const viewport = viewportOf(container);
    pointer(viewport, "down", item, 50, 60);
    await waitFor(() => expect(mocks.pickAt).toHaveBeenCalled());
    await settle();
    pointer(viewport, "move", svg, 90, 60);
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());

    // 抬起没送到（捕获失败后在画布外松开）：之后一次无按键的移动视同抬起
    fireEvent.pointerMove(svg, { buttons: 0, clientX: 120, clientY: 60, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 120, y: 60, zoom: 1, shift: false }),
    );
  });
  it("空白处按下：先清空选择；拖过阈值才开始框选，页面外的灰色工作区同样能起手势", async () => {
    const { container } = await openEditor();
    const viewport = viewportOf(container);

    pointer(viewport, "down", undefined, 5, 5);
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 5, y: 5, zoom: 1, additive: false }),
    );
    await settle();
    // 只是点了一下空白：选择清空了，不开框选
    expect(mocks.beginGesture).not.toHaveBeenCalled();

    pointer(viewport, "move", undefined, 45, 55);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "marquee" },
        x: 5,
        y: 5,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 45, 55);
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 45, y: 55, zoom: 1, shift: false }),
    );
  });
  it("已选中时：拖元素直接开移动手势，拖手柄直接开缩放 / 旋转手势，都不经过拾取", async () => {
    // 每条命令都回带选区的场景：手势前后选中框都不消失，手柄节点一直在
    const selected = () => Promise.resolve(sceneWithRect({ selection: selectionOfRect }));
    mocks.newDocument.mockImplementation(selected);
    mocks.beginGesture.mockImplementation(selected);
    mocks.updateGesture.mockImplementation(selected);
    mocks.endGesture.mockImplementation(selected);
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);
    const seHandle = container.querySelector('[data-handle="se"]');
    const rotateHandle = container.querySelector('[data-handle="rotate"]');
    if (!seHandle || !rotateHandle) throw new Error("手柄还没有渲染出来");

    // 点元素：按下不开手势，拖过阈值直接从按下点开移动手势
    pointer(viewport, "down", item, 130, 130);
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    pointer(viewport, "move", undefined, 134, 130);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 130,
        y: 130,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 134, 130);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalledTimes(1));

    // 手势种类是 ts-rs 的内部标签枚举：{ kind: { kind: "resize", handle } }
    pointer(viewport, "down", seHandle, 220, 180);
    pointer(viewport, "move", undefined, 230, 190);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
        kind: { kind: "resize", handle: "se" },
        x: 220,
        y: 180,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 230, 190);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalledTimes(2));

    pointer(viewport, "down", rotateHandle, 160, 95);
    pointer(viewport, "move", undefined, 170, 95);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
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
      shadow: null,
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
      shadow: null,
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
      shadow: null,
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
        line_height: null,
        list: null,
        script: null,
        highlight: null,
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
        line_height: null,
        list: null,
        script: null,
        highlight: null,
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

  /** 进入文字编辑：在 (160, 140) 双击 e1，返回输入框。 */
  async function openTextEditor(): Promise<HTMLElement> {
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
    fireEvent.pointerUp(viewport, { button: 0, clientX: 160, clientY: 140, pointerId: 7 });
    fireEvent.doubleClick(viewport, { clientX: 160, clientY: 140 });
    return screen.getByRole("textbox", { name: "文字编辑" });
  }

  it("进入文字编辑时拿的是原始文字：排版折出来的行不会被拼成带换行的内容", async () => {
    const style = { ...sceneWithRect().text_defaults, line_height: 1.5 };
    const base = sceneWithRect();
    const wrapped = {
      ...base.items[0],
      raw_text: "这是一行较长的文字",
      text: [
        {
          content: "这是一行较长",
          x: 104,
          y: 140,
          width: 112,
          baseline_shift: 0,
          highlight: null,
          style,
        },
        { content: "的文字", x: 104, y: 158, width: 50, baseline_shift: 0, highlight: null, style },
      ],
    };
    mocks.newDocument.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ items: [wrapped] })),
    );
    mocks.getScene.mockImplementation(() => Promise.resolve(sceneWithRect({ items: [wrapped] })));
    mocks.pickAt.mockImplementation(() => Promise.resolve(sceneWithRect({ items: [wrapped] })));
    const editor = await openTextEditor();
    // 不改直接退出：提交上去的必须是原文（没有折行换成的 \n）
    expect(editor.textContent).toBe("这是一行较长的文字");
    // 编辑框只把元素高度当最小值、行距按排版的真实行高：10pt × 1.2 × 1.5
    expect(editor).toHaveStyle({ minHeight: "80px", lineHeight: "18px" });
    fireEvent.blur(editor);
    expect(mocks.commitElementText).toHaveBeenCalledWith({
      id: "e1",
      content: "这是一行较长的文字",
      zoom: 1,
    });
  });

  it("没有原始文字的旧场景退回用排版行拼内容", async () => {
    const style = sceneWithRect().text_defaults;
    const base = sceneWithRect();
    const wrapped = {
      ...base.items[0],
      text: [
        { content: "上", x: 104, y: 140, width: 10, baseline_shift: 0, highlight: null, style },
        { content: "下", x: 104, y: 152, width: 10, baseline_shift: 0, highlight: null, style },
      ],
    };
    mocks.newDocument.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ items: [wrapped] })),
    );
    mocks.getScene.mockImplementation(() => Promise.resolve(sceneWithRect({ items: [wrapped] })));
    mocks.pickAt.mockImplementation(() => Promise.resolve(sceneWithRect({ items: [wrapped] })));
    const editor = await openTextEditor();
    expect(editor.textContent).toBe("上\n下");
  });

  it("输入法组字期间失焦、按 Esc 都不提交半截内容", async () => {
    const editor = await openTextEditor();
    editor.textContent = "ni";
    fireEvent.compositionStart(editor);
    fireEvent.blur(editor);
    fireEvent.keyDown(editor, { key: "Escape" });
    fireEvent.keyDown(editor, { key: "Enter", ctrlKey: true });
    expect(mocks.commitElementText).not.toHaveBeenCalled();
    expect(editor).toBeInTheDocument();

    // 组字结束（候选上屏）后失焦照常提交
    editor.textContent = "你好";
    fireEvent.compositionEnd(editor);
    fireEvent.blur(editor);
    expect(mocks.commitElementText).toHaveBeenCalledWith({ id: "e1", content: "你好", zoom: 1 });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("组字期间的按键事件即使没报 isComposing（ keyCode 229）也不提交", async () => {
    const editor = await openTextEditor();
    fireEvent.keyDown(editor, { key: "Enter", keyCode: 229 });
    expect(mocks.commitElementText).not.toHaveBeenCalled();
    // 普通回车交给输入框换行，不提交
    fireEvent.keyDown(editor, { key: "Enter" });
    expect(mocks.commitElementText).not.toHaveBeenCalled();
    expect(editor).toBeInTheDocument();
  });

  it("Tab 键留在编辑器里，不交出去触发失焦提交", async () => {
    const editor = await openTextEditor();
    const notCanceled = fireEvent.keyDown(editor, { key: "Tab" });
    expect(notCanceled).toBe(false);
    expect(mocks.commitElementText).not.toHaveBeenCalled();
    expect(editor).toBeInTheDocument();
  });

  it("粘贴只收纯文本：富文本标记与不换行空格不混进内容", async () => {
    const editor = await openTextEditor();
    const original = document.execCommand;
    const execCommand = vi.fn();
    document.execCommand = execCommand;
    try {
      fireEvent.paste(editor, {
        clipboardData: {
          getData: (type: string) => (type === "text/plain" ? "粘贴的文字" : "<b>粘贴的文字</b>"),
        },
      });
      expect(execCommand).toHaveBeenCalledWith("insertText", false, "粘贴的文字");
    } finally {
      document.execCommand = original;
    }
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
    const viewport = viewportOf(container);
    const second = container.querySelector('[data-element-id="e2"]');
    if (!second) throw new Error("第二个元素没有渲染出来");

    // 点一下 e2：按下、原地松开
    pointer(viewport, "down", second, 360, 140);
    pointer(viewport, "up", undefined, 360, 140);
    await waitFor(() =>
      expect(mocks.setSelection).toHaveBeenLastCalledWith({ ids: ["e2"], zoom: 1 }),
    );

    // 拖动 e2：整体移动，选择不变
    mocks.setSelection.mockClear();
    pointer(viewport, "down", second, 360, 140);
    pointer(viewport, "move", undefined, 400, 140);
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenLastCalledWith({
        x: 400,
        y: 140,
        zoom: 1,
        shift: false,
      }),
    );
    pointer(viewport, "up", undefined, 400, 140);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    expect(mocks.setSelection).not.toHaveBeenCalled();
  });

  it("按住加选键点已选中的元素：把它移出选择集（不收窄、不开拖）", async () => {
    const { container } = await openEditorWith({
      selection: { ...selectionOfRect, ids: ["e1", "e2"] },
      items: [sceneWithRect().items[0], { ...sceneWithRect().items[0], id: "e2", x: 300 }],
    });
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 160, 140, { shiftKey: true });
    pointer(viewport, "up", undefined, 160, 140, { shiftKey: true });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, additive: true }),
    );
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
  });

  it("按住 Cmd / Ctrl 点未选中的元素是加选，不换掉已有的选择集", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 160, 140, { metaKey: true });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, additive: true }),
    );
    pointer(viewport, "up", undefined, 160, 140, { metaKey: true });
    pointer(viewport, "down", item, 160, 140, { ctrlKey: true });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenLastCalledWith({ x: 160, y: 140, zoom: 1, additive: true }),
    );
    pointer(viewport, "up", undefined, 160, 140, { ctrlKey: true });
    pointer(viewport, "down", item, 160, 140, { shiftKey: true });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenLastCalledWith({ x: 160, y: 140, zoom: 1, additive: true }),
    );
  });
  it("点得快：松开赶在拾取完成之前——只是点选，不开手势", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 160, 140);
    // 拾取还没返回，松开就到了
    pointer(viewport, "up", undefined, 160, 140);
    await waitFor(() => expect(mocks.pickAt).toHaveBeenCalled());
    await settle();
    await settle();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    expect(mocks.endGesture).not.toHaveBeenCalled();
  });

  it("拖过阈值后、开拖还没返回就松开：开拖一完成立刻按松开点收尾", async () => {
    let finishBegin!: (scene: MockScene) => void;
    mocks.beginGesture.mockImplementation(
      () => new Promise<MockScene>((resolve) => (finishBegin = resolve)),
    );
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 160, 140);
    await waitFor(() => expect(mocks.pickAt).toHaveBeenCalled());
    await settle();
    pointer(viewport, "move", undefined, 200, 140);
    await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());
    // 开拖还没返回，松开就到了
    pointer(viewport, "up", undefined, 200, 140);
    expect(mocks.endGesture).not.toHaveBeenCalled();

    await act(async () => {
      finishBegin(sceneWithRect());
    });
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 200, y: 140, zoom: 1, shift: false }),
    );
    // 先开拖后收尾：手势不会悬在引擎里
    expect(mocks.endGesture.mock.invocationCallOrder[0]).toBeGreaterThan(
      mocks.beginGesture.mock.invocationCallOrder[0],
    );
  });
  it("空白处点得快：松开赶在清空选择完成之前——只是点了一下空白，不开框选", async () => {
    const { container } = await openEditor();
    const { svg } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", svg, 40, 40);
    pointer(viewport, "up", undefined, 40, 40);
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 40, y: 40, zoom: 1, additive: false }),
    );
    await settle();
    await settle();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    expect(mocks.endGesture).not.toHaveBeenCalled();
  });
  it("拖动即时预览：场景回来前元素组先按指针领先量位移，回来后校正，收尾后清掉", async () => {
    // 吸附开着时引擎会把元素吸到别的位置，预览不敢抢先（见后面「只跟引擎帧」的用例）；
    // 这里关掉吸附，看不受约束的拖动怎样打预览
    disableSnap();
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
    // 从胶点拖出去：手势从胶点所在的位置开始
    pointer(viewport, "down", glue, 220, 140);
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    pointer(viewport, "move", undefined, 260, 140);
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

  it("连接线工具：在空白处拖出去开始拉线，松手后回到选择工具", async () => {
    const { container } = await openEditor();
    const connector = screen.getByRole("button", { name: "连接线" });
    fireEvent.click(connector);
    const { svg } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", svg, 20, 30);
    pointer(viewport, "move", undefined, 80, 30);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "connect", start: { kind: "free", point: { x: 20, y: 30 } } },
        x: 20,
        y: 30,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 80, 30);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    await waitFor(() => expect(connector).toHaveAttribute("aria-pressed", "false"));
  });

  it("连接线工具下只点一下不拖：不放连接线，同样回到选择工具", async () => {
    const { container } = await openEditor();
    const connector = screen.getByRole("button", { name: "连接线" });
    fireEvent.click(connector);
    const { svg } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", svg, 20, 30);
    pointer(viewport, "up", undefined, 20, 30);
    await settle();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    expect(connector).toHaveAttribute("aria-pressed", "false");
  });
  it("双击缩放手柄 / 旋转手柄 / 胶点 / 「+」：不进入文字编辑，也不往空白处放文本框", async () => {
    mocks.gluePointsOf.mockImplementation(() =>
      Promise.resolve([
        { x: 160, y: 100 },
        { x: 220, y: 140 },
      ]),
    );
    const { container } = await openEditorWith({
      selection: selectionOfRect,
      glue_points: [{ x: 220, y: 140 }],
    });
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);
    fireEvent.pointerOver(item, { clientX: 160, clientY: 110 });
    const plus = await waitFor(() => {
      const node = container.querySelector('[data-quick-add="1"]');
      expect(node).not.toBeNull();
      return node as Element;
    });
    // 「+」排第一个：任何一次按下都会收起悬浮态，它就跟着卸载了
    const controls: Array<[Element | null, number, number]> = [
      [plus, 240, 140],
      [container.querySelector('[data-handle="se"]'), 220, 180],
      [container.querySelector('[data-handle="rotate"]'), 160, 95],
      [container.querySelector('[data-glue="0"]'), 220, 140],
    ];
    if (!controls.every(([node]) => node)) throw new Error("手柄 / 胶点 / 「+」 没有全部渲染出来");
    for (const [node, x, y] of controls) {
      pointer(viewport, "down", node as Element, x, y);
      pointer(viewport, "up", undefined, x, y);
      fireEvent.doubleClick(viewport, { clientX: x, clientY: y });
    }
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    expect(mocks.insertText).not.toHaveBeenCalled();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
  });

  it("双击连接线的端点 / 拐点手柄不进入文字编辑；双击线身照旧编辑文字", async () => {
    const rect = sceneWithRect().items[0];
    const connector = {
      ...rect,
      id: "c1",
      kind: "connector",
      x: 100,
      y: 100,
      width: 0,
      height: 100,
      path: "M100 100 V200",
      ends: [
        { x: 100, y: 100 },
        { x: 100, y: 200 },
      ],
    };
    const { container } = await openEditorWith({
      items: [connector],
      selection: { ...selectionOfRect, ids: ["c1"] },
      waypoints: [{ x: 100, y: 150 }],
    });
    const viewport = viewportOf(container);
    const end = container.querySelector('[data-endpoint="1"]') as Element;
    const waypoint = container.querySelector('[data-waypoint="0"]') as Element;
    if (!end || !waypoint) throw new Error("连接线手柄没有渲染出来");

    for (const [node, x, y] of [
      [end, 100, 200],
      [waypoint, 100, 150],
    ] as Array<[Element, number, number]>) {
      pointer(viewport, "down", node, x, y);
      pointer(viewport, "up", undefined, x, y);
      fireEvent.doubleClick(viewport, { clientX: x, clientY: y });
    }
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    expect(mocks.insertText).not.toHaveBeenCalled();

    // 双击线身：编辑这条连接线的文字
    pointer(
      viewport,
      "down",
      container.querySelector('[data-element-id="c1"]') as Element,
      100,
      130,
    );
    pointer(viewport, "up", undefined, 100, 130);
    fireEvent.doubleClick(viewport, { clientX: 100, clientY: 130 });
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument();
  });

  it("拖动中按 Esc：取消手势（文档回到拖动前），选择集保留，迟到的抬起不再收尾", async () => {
    disableSnap();
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);

    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(group.style.transform).toBe("translate(40px)");
    await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(mocks.cancelGesture).toHaveBeenCalledWith(1));
    expect(mocks.endGesture).not.toHaveBeenCalled();
    expect(mocks.setSelection).not.toHaveBeenCalled();
    await waitFor(() => expect(group.style.transform).toBe(""));

    // 按钮还按着、之后再松开：手势已经取消，不再发收尾
    pointer(viewport, "up", undefined, 190, 125);
    await settle();
    expect(mocks.endGesture).not.toHaveBeenCalled();
    // 不在手势中：再按 Esc 才是取消选择
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.cancelGesture).toHaveBeenCalledTimes(1);
    expect(mocks.setSelection).toHaveBeenCalledWith({ ids: [], zoom: 1 });
  });

  it("拖动中窗口失焦：按最后已知的指针位置把手势收掉，不留预览残影", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);

    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());
    pointer(viewport, "move", undefined, 210, 125);
    // 抬起事件再也等不到（Cmd+Tab、切桌面）
    fireEvent.blur(window);
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenCalledWith({ x: 210, y: 125, zoom: 1, shift: false }),
    );
    await waitFor(() => expect(group.style.transform).toBe(""));
  });

  it("手势结束后才回来的手势帧作废：不会把「拖动中」的状态和预览位移带回来", async () => {
    disableSnap();
    const { container } = await openEditorWith({ selection: selectionOfRect });
    // 手势帧的往返一直挂着，直到用例自己放它回来
    let finishFrame!: (scene: MockScene) => void;
    mocks.updateGesture.mockImplementation(
      () => new Promise<MockScene>((resolve) => (finishFrame = resolve)),
    );
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);

    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(group.style.transform).toBe("translate(40px)");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    expect(group.style.transform).toBe("translate(40px)");
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());

    // 迟到的手势帧现在才回来
    await act(async () => {
      finishFrame(sceneWithRect({ selection: selectionOfRect }));
    });
    await settle();
    await waitFor(() => expect(group.style.transform).toBe(""));
    // 也不算「还在手势中」：Esc 走的是取消选择
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.cancelGesture).not.toHaveBeenCalled();
    expect(mocks.setSelection).toHaveBeenCalledWith({ ids: [], zoom: 1 });
  });

  it("右键：不弹网页默认菜单；指针下的元素不在选择集里就先选中它，不开手势", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    expect(fireEvent.contextMenu(viewport, { clientX: 160, clientY: 140 })).toBe(false);
    fireEvent.pointerDown(item, { button: 2, clientX: 160, clientY: 140, pointerId: 7 });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, additive: false }),
    );
    expect(mocks.beginGesture).not.toHaveBeenCalled();
  });

  it("Ctrl+Y 重做", async () => {
    mocks.undoScene.mockImplementation(sceneAfterUndo);
    await openEditor();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(mocks.redoScene).toHaveBeenCalledWith(1);
  });

  it("「矢量文本」与「空白页」按钮", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));

    fireEvent.click(screen.getByRole("button", { name: "矢量文本" }));
    // 画布量不出尺寸：文本框落在页面中心；落点取整
    expect(mocks.insertText).toHaveBeenCalledWith({
      x: 341,
      y: 278,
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
      line_height: 1,
      list: "none" as const,
      script: "none" as const,
      highlight: null,
    };
    mocks.newDocument.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          selection: selectionOfRect,
          items: [
            {
              ...base.items[0],
              text: [
                {
                  content: "开始",
                  x: 60,
                  y: 40,
                  width: 20,
                  baseline_shift: 0,
                  highlight: null,
                  style: textStyle,
                },
              ],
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
      shadow: null,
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
        line_height: null,
        list: null,
        script: null,
        highlight: null,
      },
      zoom: 1,
    });

    // 上标 / 下标：作用于选中元素的整段文字
    fireEvent.click(screen.getAllByRole("button", { name: "下标" }).at(-1) as HTMLElement);
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, script: "subscript" },
      zoom: 1,
    });
    // 高光：点色块取色；没设高光时不显示「取消高光」
    expect(screen.queryByRole("button", { name: "取消高光" })).not.toBeInTheDocument();
    fireEvent.click(screen.getAllByRole("button", { name: "#ffff00" }).at(-1) as HTMLElement);
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, highlight: { color: "#ffff00" } },
      zoom: 1,
    });
  });

  it("格式刷：吸取选中元素的样式，选择一变就套到新选中的元素上，用完即收", async () => {
    const base = sceneWithRect();
    const second = {
      ...base.items[0],
      id: "e2",
      x: 300,
      y: 100,
      path: "M0 0 H120 V80 H0 Z",
    };
    await openEditorWith({
      items: [base.items[0], second],
      selection: { ids: ["e1"], geometry: selectionOfRect.geometry },
    });
    const brush = screen.getByRole("button", { name: "格式刷" });
    expect(brush).toBeEnabled();
    expect(brush).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(brush);
    expect(brush).toHaveAttribute("aria-pressed", "true");
    expect(mocks.copyStyle).not.toHaveBeenCalled();

    // 再选中全部（含源元素自己）：只套到别的元素上
    mocks.selectAllElements.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          items: [base.items[0], second],
          selection: { ids: ["e1", "e2"], geometry: selectionOfRect.geometry },
        }),
      ),
    );
    fireEvent.keyDown(window, { key: "a", metaKey: true });
    await waitFor(() =>
      expect(mocks.copyStyle).toHaveBeenCalledWith({
        source: "e1",
        targets: ["e2"],
        zoom: 1,
      }),
    );
    // 用完即收：按钮不再高亮
    await waitFor(() => expect(brush).toHaveAttribute("aria-pressed", "false"));
  });

  it("没选中元素时格式刷不可用", async () => {
    await openEditor();
    expect(screen.getByRole("button", { name: "格式刷" })).toBeDisabled();
  });

  it("字体下拉：第一次打开才取系统字体，选一个改字体；再开不重复取", async () => {
    mocks.fontFamilies.mockImplementation(() => Promise.resolve(["Arial", "Helvetica"]));
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "字体" }));
    expect(mocks.fontFamilies).toHaveBeenCalledTimes(1);
    const list = await screen.findByRole("listbox");
    expect(within(list).getByRole("option", { name: "Arial" })).toBeInTheDocument();
    fireEvent.click(within(list).getByRole("option", { name: "Helvetica" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: {
        font_family: "Helvetica",
        font_size: null,
        color: null,
        bold: null,
        italic: null,
        underline: null,
        align: null,
        v_align: null,
        line_height: null,
        list: null,
        script: null,
        highlight: null,
      },
      zoom: 1,
    });
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "字体" }));
    await screen.findByRole("listbox");
    expect(mocks.fontFamilies).toHaveBeenCalledTimes(1);
  });

  it("字号下拉：选档位或输入自定义字号", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "字号" }));
    const list = await screen.findByRole("listbox");
    expect(within(list).getByRole("option", { name: "10" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    fireEvent.click(within(list).getByRole("option", { name: "14" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ font_size: 14 }) }),
    );

    fireEvent.click(screen.getByRole("button", { name: "字号" }));
    const custom = await screen.findByRole("textbox", { name: "自定义字号" });
    expect(custom).toHaveValue("10");
    fireEvent.focus(custom);
    fireEvent.change(custom, { target: { value: "17" } });
    fireEvent.keyDown(custom, { key: "Enter" });
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ font_size: 17 }) }),
    );
  });

  it("行间距、项目符号、编号与字体颜色", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "行间距" }));
    fireEvent.click(await screen.findByRole("button", { name: "1.5" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ line_height: 1.5 }) }),
    );

    const bullets = screen.getByRole("button", { name: "项目符号" });
    expect(bullets).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(bullets);
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ list: "bullet" }) }),
    );

    fireEvent.click(screen.getByRole("button", { name: "编号" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ list: "decimal" }) }),
    );

    fireEvent.click(screen.getByRole("button", { name: "字体颜色" }));
    fireEvent.click(await screen.findByRole("button", { name: "#c0392b" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ color: "#c0392b" }) }),
    );
    // 取色后菜单收起
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("上标 / 下标 / 文本高光：作用于选中元素的整段文字，没选中时不可用", async () => {
    const empty = await openEditorWith({ selection: null });
    expect(screen.getByRole("button", { name: "上标" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下标" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "文本高光颜色" })).toBeDisabled();
    empty.unmount();

    await openEditorWith({ selection: selectionOfRect });
    const sup = screen.getByRole("button", { name: "上标" });
    expect(sup).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(sup);
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, script: "superscript" },
      zoom: 1,
    });
    // 命令回的场景里已是上标 + 高光：按钮高亮，画布画出高光色块并把文字抬起来
    const base = sceneWithRect();
    const style = {
      font_family: "Microsoft YaHei",
      font_size: 6,
      color: "#191919",
      bold: false,
      italic: false,
      underline: false,
      align: "center" as const,
      v_align: "middle" as const,
      line_height: 1,
      list: "none" as const,
      script: "superscript" as const,
      highlight: "#ffff00",
    };
    mocks.setTextStyleOf.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          selection: selectionOfRect,
          items: [
            {
              ...base.items[0],
              text: [
                {
                  content: "x2",
                  x: 58,
                  y: 33.7,
                  width: 6,
                  baseline_shift: 3.3,
                  highlight: { min_x: 57, min_y: 27.7, max_x: 65, max_y: 39.7 },
                  style,
                },
              ],
            },
          ],
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "文本高光颜色" }));
    fireEvent.click(await screen.findByRole("button", { name: "#ffff00" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, highlight: { color: "#ffff00" } },
      zoom: 1,
    });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "上标" })).toHaveAttribute("aria-pressed", "true"),
    );
    expect(document.querySelector("[data-text-highlight]")).toHaveAttribute("fill", "#ffff00");
    const raised = document.querySelector("g[data-element-id='e1'] text");
    expect(raised).toHaveAttribute("dy", "-3.3");
    expect(raised).toHaveAttribute("font-size", "6");
    // 再点一下上标取消；「无高光」取消高光
    fireEvent.click(screen.getByRole("button", { name: "上标" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, script: "none" },
      zoom: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "文本高光颜色" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "无高光" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, highlight: { color: null } },
      zoom: 1,
    });
  });

  it("阴影菜单：预置与无阴影；画布按阴影画滤镜", async () => {
    const base = sceneWithRect();
    const shadow = { color: "#000000", opacity: 0.3, blur: 18, offset_x: 6, offset_y: 6 };
    const { container } = await openEditorWith({ selection: selectionOfRect });
    // 选了预置之后，命令回的场景里元素带上这个阴影
    mocks.setElementStyle.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({ items: [{ ...base.items[0], shadow }], selection: selectionOfRect }),
      ),
    );

    fireEvent.click(screen.getByRole("button", { name: "阴影" }));
    fireEvent.click(await screen.findByRole("button", { name: "大阴影" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: { kind: "set", ...shadow },
      zoom: 1,
    });

    // 画布：滤镜定义在 defs 里，图形路径包在挂了滤镜的外层组里（投影方向不随图形旋转）
    const { item, svg } = canvasNodes(container);
    await waitFor(() => expect(svg.querySelector("filter[id='canvas-shadow-e1']")).not.toBeNull());
    expect(svg.querySelector("feDropShadow")).toHaveAttribute("stdDeviation", "9");
    expect(svg.querySelector("feDropShadow")).toHaveAttribute("flood-opacity", "0.3");
    const group = item.querySelector("g[filter]");
    expect(group).toHaveAttribute("filter", "url(#canvas-shadow-e1)");
    expect(group?.querySelector("path")).toBeInTheDocument();
    // 没有阴影的元素不包这一层：路径直接挂在元素组下
    expect(item.querySelector(":scope > path")).toBeNull();

    // 再开菜单：「大阴影」是当前值；去掉阴影后滤镜也没了
    fireEvent.click(screen.getByRole("button", { name: "阴影" }));
    expect(await screen.findByRole("button", { name: "大阴影" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    mocks.setElementStyle.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect })),
    );
    fireEvent.click(screen.getByRole("button", { name: "无阴影" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ shadow: { kind: "none" } }),
    );
    await waitFor(() => expect(svg.querySelector("filter[id='canvas-shadow-e1']")).toBeNull());
  });

  it("「大小」菜单：改宽度或高度走排列命令的 set_size", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "大小" }));
    const width = await screen.findByRole("textbox", { name: "宽度" });
    const height = screen.getByRole("textbox", { name: "高度" });
    expect(width).toHaveValue("120");
    expect(height).toHaveValue("80");

    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "200" } });
    fireEvent.keyDown(width, { key: "Enter" });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "set_size", width: 200, height: 80 },
      zoom: 1,
    });

    fireEvent.focus(height);
    fireEvent.change(height, { target: { value: "0" } });
    fireEvent.blur(height);
    // 收到下限 1
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "set_size", width: 120, height: 1 },
      zoom: 1,
    });
  });

  it("页面标签：纸型、方向、自定义尺寸与背景色（不用选中元素）", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    fireEvent.click(screen.getByRole("tab", { name: "页面" }));
    // 当前是 A4 横向
    expect(screen.getByRole("button", { name: "A4" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "横向" })).toHaveAttribute("aria-pressed", "true");

    // 换纸型保持当前方向：A5 横向 = 595×420
    fireEvent.click(screen.getByRole("button", { name: "A5" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "resize", width: 595, height: 420 },
      zoom: 1,
    });
    // 场景没变（命令替身），所以还是把 A4 转成纵向
    fireEvent.click(screen.getByRole("button", { name: "纵向" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "resize", width: 595, height: 842 },
      zoom: 1,
    });

    const width = screen.getByRole("textbox", { name: "宽度" });
    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "1000" } });
    fireEvent.blur(width);
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "resize", width: 1000, height: 595 },
      zoom: 1,
    });

    fireEvent.click(screen.getByRole("button", { name: "#d9ecff" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "background", color: "#d9ecff" },
      zoom: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "无背景色" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "background", color: null },
      zoom: 1,
    });
  });

  it("主题标签与设计选项卡的主题画廊都套用主题，并标出当前主题", async () => {
    const themes = [
      { id: "default", fills: ["#ffffff"], line: "#191919", text: "#191919", connector: "#191919" },
      {
        id: "business",
        fills: ["#e8f1fd", "#4892ff"],
        line: "#0b5ed7",
        text: "#1f2d3d",
        connector: "#4892ff",
      },
    ];
    mocks.themeCatalog.mockImplementation(() => Promise.resolve(themes));
    mocks.applyTheme.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ page: { ...sceneWithRect().page, background: "#f4f8ff" } })),
    );
    await openEditor();
    await waitFor(() => expect(mocks.themeCatalog).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    fireEvent.click(screen.getByRole("tab", { name: "主题" }));
    const card = await screen.findByRole("button", { name: "商务蓝" });
    expect(card).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(card);
    expect(mocks.applyTheme).toHaveBeenLastCalledWith({ theme: "business", zoom: 1 });
    await waitFor(() => expect(card).toHaveAttribute("aria-pressed", "true"));

    // 设计选项卡的画廊（与右侧面板里的主题卡片同名，限定在功能区里找）
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    const ribbon = within(screen.getByRole("tabpanel"));
    expect(ribbon.getByRole("button", { name: "商务蓝" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(ribbon.getByRole("button", { name: "默认" }));
    expect(mocks.applyTheme).toHaveBeenLastCalledWith({ theme: "default", zoom: 1 });
  });

  it("画布按页面背景色与页面尺寸画页面", async () => {
    await openEditorWith({
      page: { id: "p1", name: "页面-1", index: 0, width: 1000, height: 400, background: "#fff8ef" },
    });
    const svg = document.querySelector("svg[data-canvas='page']") as SVGSVGElement;
    expect(svg).toHaveAttribute("viewBox", "0 0 1000 400");
    expect(svg).toHaveAttribute("width", "1000");
    expect(svg.style.backgroundColor).toBe("rgb(255, 248, 239)");
  });

  // ───────────── 前端交互与快捷键（对照参考软件的审计修复） ─────────────

  /** 最近一次手势帧 / 开拖的入参（替身按零参函数推断入参，按真实命令的入参类型取最近一次调用）。 */
  const lastFrame = () =>
    (mocks.updateGesture.mock.lastCall as Parameters<typeof UpdateGesture> | undefined)?.[0];
  const lastBegin = () =>
    (mocks.beginGesture.mock.lastCall as Parameters<typeof BeginGesture> | undefined)?.[0];
  /** 关掉「参考线」开关（它同时关吸附；显示开关记在本地，打开编辑器时读回）。 */
  const disableSnap = () => {
    window.localStorage.setItem("editor.view", JSON.stringify({ guides: false }));
  };
  /** 选区上的八个缩放手柄（位置都放在原点：用例只看画不画、光标是什么）。 */
  const eightHandles = (["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const).map((handle) => ({
    handle,
    x: 0,
    y: 0,
  }));
  /** 打开编辑器：新建与其后的手势命令都回带选区（可再覆盖）的场景，手势前后选中框不消失。 */
  async function openSelected(overrides: Record<string, unknown> = {}) {
    const scene = () =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect, ...overrides }));
    mocks.newDocument.mockImplementation(scene);
    mocks.beginGesture.mockImplementation(scene);
    mocks.updateGesture.mockImplementation(scene);
    mocks.endGesture.mockImplementation(scene);
    return openEditor();
  }
  /** 连接线替身：一条竖线，两个端点在 (100,100) 与 (100,200)。 */
  const connectorItem = () => {
    const rect = sceneWithRect().items[0];
    return {
      ...rect,
      id: "c1",
      kind: "connector",
      x: 100,
      y: 100,
      width: 0,
      height: 100,
      path: "M100 100 V200",
      ends: [
        { x: 100, y: 100 },
        { x: 100, y: 200 },
      ],
    };
  };
  /**
   * 把画布视口报成 `width`×`height`（jsdom 没有布局）：缩放、页面位置、边缘带都按它算；
   * 页面 SVG 的位置照它的内联 left / top 报，平移之后指针的页面坐标才跟得上。
   * 自动平移的循环靠 `requestAnimationFrame`，这里换成用例自己驱动的队列（`frames`）。
   */
  function mockViewport(width: number, height: number) {
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(width);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(height);
    const rect = (left: number, top: number, w: number, h: number) =>
      ({
        left,
        top,
        x: left,
        y: top,
        width: w,
        height: h,
        right: left + w,
        bottom: top + h,
        toJSON: () => ({}),
      }) as DOMRect;
    const bounds = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const element = this as HTMLElement;
        if (element.hasAttribute("data-canvas-viewport")) return rect(0, 0, width, height);
        if (element.getAttribute("data-canvas") === "page")
          return rect(
            parseFloat(element.style.left) || 0,
            parseFloat(element.style.top) || 0,
            0,
            0,
          );
        return rect(0, 0, 0, 0);
      });
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      frames.push(callback);
      return frames.length;
    });
    const caf = vi.spyOn(window, "cancelAnimationFrame").mockImplementation(() => undefined);
    return {
      frames,
      restore: () => {
        clientWidth.mockRestore();
        clientHeight.mockRestore();
        bounds.mockRestore();
        raf.mockRestore();
        caf.mockRestore();
      },
    };
  }

  it("回车 / F2：唯一选中的图形进入文字编辑；编辑中的回车 / F2 归输入框，不被快捷键拦截", async () => {
    await openEditorWith({ selection: selectionOfRect });

    // 回车：进入编辑（默认动作一并拦下，免得这一下回车被当成输入框里的换行）
    expect(fireEvent.keyDown(window, { key: "Enter" })).toBe(false);
    const editor = screen.getByRole("textbox", { name: "文字编辑" });
    // 编辑中：回车是换行、F2 没有动作，都留在输入框里（不冒泡到全局快捷键）
    expect(fireEvent.keyDown(editor, { key: "Enter" })).toBe(true);
    expect(fireEvent.keyDown(editor, { key: "F2" })).toBe(true);
    expect(editor).toBeInTheDocument();
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();

    // F2 同样进入
    expect(fireEvent.keyDown(window, { key: "F2" })).toBe(false);
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument();
  });

  it("回车 / F2：唯一选中的连接线同样进入文字编辑", async () => {
    await openEditorWith({
      items: [connectorItem()],
      selection: { ...selectionOfRect, ids: ["c1"] },
    });
    fireEvent.keyDown(window, { key: "Enter" });
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument();
  });

  it("没选中、或选中的不止一个：回车 / F2 不进入文字编辑", async () => {
    const none = await openEditorWith();
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    none.unmount();

    const base = sceneWithRect();
    await openEditorWith({
      selection: { ...selectionOfRect, ids: ["e1", "e2"] },
      items: [base.items[0], { ...base.items[0], id: "e2", x: 300 }],
    });
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("回车落在功能区按钮上：是激活按钮，不当成进入文字编辑；F2 照旧进入", async () => {
    await openEditorWith({ selection: selectionOfRect });
    const copy = screen.getByRole("button", { name: "复制" });
    expect(fireEvent.keyDown(copy, { key: "Enter" })).toBe(true);
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    expect(fireEvent.keyDown(copy, { key: "F2" })).toBe(false);
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument();
  });

  it("按住 Ctrl / Cmd 在已选中的元素上拖动：开拖时带 copy（拖的是副本）；原地松开只是加选键的点选", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);
    const endings = () => mocks.endGesture.mock.calls.length;

    for (const key of ["ctrlKey", "metaKey"] as const) {
      const before = endings();
      const begins = mocks.beginGesture.mock.calls.length;
      pointer(viewport, "down", item, 150, 125, { [key]: true });
      // 只按下没拖：不开手势，更不会产生副本
      expect(mocks.beginGesture).toHaveBeenCalledTimes(begins);
      pointer(viewport, "move", undefined, 190, 125, { [key]: true });
      await waitFor(() =>
        expect(mocks.beginGesture).toHaveBeenLastCalledWith({
          kind: { kind: "move" },
          x: 150,
          y: 125,
          zoom: 1,
          copy: true,
        }),
      );
      pointer(viewport, "up", undefined, 190, 125, { [key]: true });
      await waitFor(() => expect(endings()).toBe(before + 1));
      await settle();
    }
    expect(mocks.beginGesture).toHaveBeenCalledTimes(2);

    // 原地按下再松开：按住加选键点已选中的元素 = 把它移出选择集，不开手势、不产生副本
    const picks = mocks.pickAt.mock.calls.length;
    pointer(viewport, "down", item, 150, 125, { ctrlKey: true });
    pointer(viewport, "up", undefined, 150, 125, { ctrlKey: true });
    await waitFor(() => expect(mocks.pickAt).toHaveBeenCalledTimes(picks + 1));
    expect(mocks.pickAt).toHaveBeenLastCalledWith({ x: 150, y: 125, zoom: 1, additive: true });
    expect(mocks.beginGesture).toHaveBeenCalledTimes(2);
  });

  it("按住 Ctrl / Cmd 在未选中的元素上拖动：先加选，开拖时照样带 copy", async () => {
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    pointer(viewport, "down", item, 160, 140, { metaKey: true });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, additive: true }),
    );
    await settle();
    pointer(viewport, "move", undefined, 200, 140, { metaKey: true });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 160,
        y: 140,
        zoom: 1,
        copy: true,
      }),
    );
  });

  it("按住 Ctrl / Cmd 拖手柄、或按着 Shift 拖元素：开拖都不带 copy", async () => {
    const { container } = await openSelected();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);
    const seHandle = container.querySelector('[data-handle="se"]');
    if (!seHandle) throw new Error("手柄还没有渲染出来");
    const beginArgs = () => lastBegin();

    // 手柄：缩放手势，不是拖出副本
    pointer(viewport, "down", seHandle, 220, 180, { ctrlKey: true });
    pointer(viewport, "move", undefined, 230, 190, { ctrlKey: true });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
        kind: { kind: "resize", handle: "se" },
        x: 220,
        y: 180,
        zoom: 1,
      }),
    );
    expect(beginArgs()).not.toHaveProperty("copy");
    pointer(viewport, "up", undefined, 230, 190, { ctrlKey: true });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalledTimes(1));

    // Shift + 拖元素：锁轴移动
    pointer(viewport, "down", item, 150, 125, { shiftKey: true });
    pointer(viewport, "move", undefined, 190, 125, { shiftKey: true });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
        kind: { kind: "move" },
        x: 150,
        y: 125,
        zoom: 1,
      }),
    );
    expect(beginArgs()).not.toHaveProperty("copy");
    pointer(viewport, "up", undefined, 190, 125, { shiftKey: true });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalledTimes(2));
  });

  it("按住 Ctrl / Cmd 从空白处拖动：是框选，不带 copy", async () => {
    const { container } = await openEditor();
    const viewport = viewportOf(container);

    pointer(viewport, "down", undefined, 5, 5, { ctrlKey: true });
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 5, y: 5, zoom: 1, additive: true }),
    );
    await settle();
    pointer(viewport, "move", undefined, 45, 55, { ctrlKey: true });
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "marquee" },
        x: 5,
        y: 5,
        zoom: 1,
      }),
    );
    expect(lastBegin()).not.toHaveProperty("copy");
  });

  it("拖出副本时：预览打在引擎复制出来的副本上，原元素不动", async () => {
    disableSnap();
    const base = sceneWithRect();
    // 开拖之后的场景：副本 c1 被选中（被拖的是它），原元素 e1 留在原地
    const copied = () =>
      Promise.resolve(
        sceneWithRect({
          items: [base.items[0], { ...base.items[0], id: "c1" }],
          selection: { ...selectionOfRect, ids: ["c1"] },
        }),
      );
    const { container } = await openEditorWith({ selection: selectionOfRect });
    mocks.beginGesture.mockImplementation(copied);
    mocks.endGesture.mockImplementation(copied);
    // 手势帧先挂着不回：预览只来自「指针领先已应用位置」
    mocks.updateGesture.mockImplementation(() => new Promise<MockScene>(() => undefined));
    const original = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);

    pointer(viewport, "down", original, 150, 125, { ctrlKey: true });
    pointer(viewport, "move", undefined, 190, 125, { ctrlKey: true });
    // 开拖的场景还没回来：原元素不动（拖的将是副本）
    expect(original.style.transform).toBe("");
    await waitFor(() => expect(container.querySelector('[data-element-id="c1"]')).not.toBeNull());
    const copy = container.querySelector('[data-element-id="c1"]') as SVGGElement;
    expect(copy.style.transform).toBe("translate(40px)");
    expect(original.style.transform).not.toBe("translate(40px)");

    pointer(viewport, "up", undefined, 190, 125, { ctrlKey: true });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    await waitFor(() => expect(copy.style.transform).toBe(""));
  });

  it("拖动即时预览只跟不受约束的帧：吸附开着（默认）或按着 Shift 锁轴时不打预览，免得把元素带到引擎不会给的位置", async () => {
    // 吸附开着：指针领先 40px 也不抢先——引擎可能把元素吸到别处
    const snapped = await openEditorWith({ selection: selectionOfRect });
    let group = canvasNodes(snapped.container).item as SVGGElement;
    let viewport = viewportOf(snapped.container);
    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(group.style.transform).not.toContain("translate");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    await waitFor(() => expect(group.style.transform).not.toContain("translate"));
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    snapped.unmount();

    // 按住 Shift 锁轴：同理
    const locked = await openEditorWith({ selection: selectionOfRect });
    group = canvasNodes(locked.container).item as SVGGElement;
    viewport = viewportOf(locked.container);
    pointer(viewport, "down", group, 150, 125, { shiftKey: true });
    pointer(viewport, "move", undefined, 190, 125, { shiftKey: true });
    expect(group.style.transform).not.toContain("translate");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    await waitFor(() => expect(group.style.transform).not.toContain("translate"));
    locked.unmount();

    // 关掉吸附、不按 Shift：没有约束了，预览照常按指针领先量位移
    disableSnap();
    const free = await openEditorWith({ selection: selectionOfRect });
    group = canvasNodes(free.container).item as SVGGElement;
    viewport = viewportOf(free.container);
    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(group.style.transform).toBe("translate(40px)");
  });

  it("拖动中途按住 Shift：立即撤掉预览；松开后要等不受约束的引擎帧回来才恢复预览", async () => {
    disableSnap();
    const { container } = await openEditorWith({ selection: selectionOfRect });
    // 手势帧逐帧挂起，用例决定它们什么时候回来
    const pending: Array<(scene: MockScene) => void> = [];
    mocks.updateGesture.mockImplementation(
      () => new Promise<MockScene>((resolve) => pending.push(resolve)),
    );
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);
    const releaseFrame = () =>
      act(async () => {
        pending.shift()?.(sceneWithRect({ selection: selectionOfRect }));
      });

    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(group.style.transform).toBe("translate(40px)");
    // 开拖的往返结束后第一帧才发出去：等它挂上再放回来
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalledTimes(1));
    await releaseFrame();
    expect(group.style.transform).toBe("none");

    // 按住 Shift 斜着拖：锁轴后的落点本地推不出来，不打预览
    pointer(viewport, "move", undefined, 230, 165, { shiftKey: true });
    expect(group.style.transform).toBe("none");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalledTimes(2));
    await releaseFrame();
    expect(group.style.transform).toBe("none");

    // 松开 Shift：画面上是锁轴帧的位置，不是「自由拖动」的起点——仍不预览
    pointer(viewport, "move", undefined, 250, 165);
    expect(group.style.transform).toBe("none");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalledTimes(3));
    // 不受约束的帧回来：之后才接着按领先量预览
    await releaseFrame();
    pointer(viewport, "move", undefined, 270, 165);
    expect(group.style.transform).toBe("translate(20px)");
  });

  it("手柄手势期间按着 Alt：手势帧带 alt: true（以中心为锚缩放），松开 Alt 后的帧不带", async () => {
    const { container } = await openSelected();
    const viewport = viewportOf(container);
    const seHandle = container.querySelector('[data-handle="se"]');
    if (!seHandle) throw new Error("手柄还没有渲染出来");

    pointer(viewport, "down", seHandle, 220, 180, { altKey: true });
    pointer(viewport, "move", undefined, 230, 190, { altKey: true });
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenLastCalledWith({
        x: 230,
        y: 190,
        zoom: 1,
        shift: false,
        alt: true,
      }),
    );
    // 松开 Alt：之后的帧不再带 alt
    pointer(viewport, "move", undefined, 240, 190);
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenLastCalledWith({
        x: 240,
        y: 190,
        zoom: 1,
        shift: false,
      }),
    );
    expect(lastFrame()).not.toHaveProperty("alt");
    // 收尾帧带着松开那一刻的修饰键
    pointer(viewport, "up", undefined, 240, 190, { altKey: true });
    await waitFor(() =>
      expect(mocks.endGesture).toHaveBeenLastCalledWith({
        x: 240,
        y: 190,
        zoom: 1,
        shift: false,
        alt: true,
      }),
    );
  });

  it("移动、连接线端点手势期间按着 Alt：帧里同样带 alt: true（临时关闭吸附）", async () => {
    const moving = await openSelected();
    const { item } = canvasNodes(moving.container);
    const moveViewport = viewportOf(moving.container);
    pointer(moveViewport, "down", item, 150, 125, { altKey: true });
    pointer(moveViewport, "move", undefined, 190, 125, { altKey: true });
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenLastCalledWith({
        x: 190,
        y: 125,
        zoom: 1,
        shift: false,
        alt: true,
      }),
    );
    pointer(moveViewport, "up", undefined, 190, 125, { altKey: true });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    moving.unmount();

    const linking = await openEditorWith({
      items: [connectorItem()],
      selection: { ...selectionOfRect, ids: ["c1"] },
    });
    const end = linking.container.querySelector('[data-endpoint="1"]') as Element;
    const linkViewport = viewportOf(linking.container);
    pointer(linkViewport, "down", end, 100, 200, { altKey: true });
    pointer(linkViewport, "move", undefined, 160, 240, { altKey: true });
    await waitFor(() =>
      expect(mocks.updateGesture).toHaveBeenLastCalledWith({
        x: 160,
        y: 240,
        zoom: 1,
        shift: false,
        alt: true,
      }),
    );
  });

  it("视图选项卡：「参考线」开关同时管吸附——默认开着；关掉后手势帧带 snap: false，并记在本地", async () => {
    const first = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(first.container).item as SVGGElement;
    const viewport = viewportOf(first.container);
    const drag = () => {
      pointer(viewport, "down", group, 150, 125);
      pointer(viewport, "move", undefined, 190, 125);
    };
    const endings = () => mocks.endGesture.mock.calls.length;

    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    const toggle = screen.getByRole("checkbox", { name: "参考线" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    // 开着：帧里不带 snap（缺省就是吸附）
    const before = endings();
    drag();
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    expect(lastFrame()).toEqual({ x: 190, y: 125, zoom: 1, shift: false });
    expect(lastFrame()).not.toHaveProperty("snap");
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(endings()).toBe(before + 1));

    // 关掉：帧里带 snap: false
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    drag();
    await waitFor(() =>
      expect(lastFrame()).toEqual({ x: 190, y: 125, zoom: 1, shift: false, snap: false }),
    );
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(endings()).toBe(before + 2));
    // 记在本地
    expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
      guides: false,
    });
    first.unmount();

    // 下次打开还是关着
    await openEditorWith({ selection: selectionOfRect });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    expect(screen.getByRole("checkbox", { name: "参考线" })).toHaveAttribute("aria-checked", "false");
  });

  it("拖到视口边缘自动平移：指针停在边缘带里视口持续平移、越靠边越快，手势帧按新的页面坐标补发", async () => {
    const stage = mockViewport(1000, 700);
    try {
      const { container } = await openEditorWith({ selection: selectionOfRect });
      const { item } = canvasNodes(container);
      const viewport = viewportOf(container);
      const page = container.querySelector("svg[data-canvas='page']") as SVGSVGElement;
      // 打开时整页适配：缩放与居中位置按 1000×700 的视口算
      const zoom = fitZoom(1000, 700, PAGE);
      await waitFor(() =>
        expect(parseFloat(page.getAttribute("width") ?? "0") / PAGE.width).toBeCloseTo(zoom, 6),
      );
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const left = () => parseFloat(page.style.left);

      pointer(viewport, "down", item, home.x + 150, home.y + 40);
      // 拖进右边缘带（离右边缘 13px，带宽 28px）
      pointer(viewport, "move", undefined, 987, 300);
      await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());
      await settle();
      // 手势已在进行：指针再动一下，自动平移开始按帧跑
      expect(stage.frames).toHaveLength(0);
      pointer(viewport, "move", undefined, 987, 300);
      expect(stage.frames).toHaveLength(1);
      const now = performance.now();
      const tick = (at: number) =>
        act(async () => {
          stage.frames.shift()?.(at);
        });
      // 第一帧只记时刻，还不动
      await tick(now);
      expect(left()).toBeCloseTo(home.x, 3);
      // 16ms 一帧：贴边时每秒 600px，进了边缘带 15/28 → 这一帧走 4.29px，页面往左让出右边的内容
      await tick(now + 16);
      const step = 600 * 0.016 * (15 / 28);
      expect(left()).toBeCloseTo(home.x - step, 3);
      // 页面在指针底下挪走了：指针没动，手势帧按新的页面坐标补发（文档坐标往右走了）
      expect(lastFrame()?.x).toBeCloseTo((987 - (home.x - step)) / zoom, 3);
      expect(lastFrame()?.y).toBeCloseTo((300 - home.y) / zoom, 3);
      // 贴到边缘：一帧走满 9.6px
      pointer(viewport, "move", undefined, 1000, 300);
      await tick(now + 32);
      expect(left()).toBeCloseTo(home.x - step - 600 * 0.016, 3);

      // 松手：立刻停——排着的那一帧不再平移
      pointer(viewport, "up", undefined, 1000, 300);
      await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
      const stopped = left();
      await tick(now + 48);
      await tick(now + 64);
      expect(left()).toBeCloseTo(stopped, 3);
    } finally {
      stage.restore();
    }
  });

  it("拖到视口边缘后按 Esc 取消、窗口失焦、指针离开边缘带：自动平移立刻停", async () => {
    const stage = mockViewport(1000, 700);
    try {
      const { container } = await openEditorWith({ selection: selectionOfRect });
      const { item } = canvasNodes(container);
      const viewport = viewportOf(container);
      const page = container.querySelector("svg[data-canvas='page']") as SVGSVGElement;
      const zoom = fitZoom(1000, 700, PAGE);
      await waitFor(() =>
        expect(parseFloat(page.getAttribute("width") ?? "0") / PAGE.width).toBeCloseTo(zoom, 6),
      );
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const left = () => parseFloat(page.style.left);
      const now = performance.now();
      const tick = (at: number) =>
        act(async () => {
          stage.frames.shift()?.(at);
        });
      /** 从元素上按下、拖进右边缘带，走两帧让自动平移起来。 */
      const dragToEdge = async () => {
        pointer(viewport, "down", item, home.x + 150, home.y + 40);
        pointer(viewport, "move", undefined, 987, 300);
        await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());
        await settle();
        pointer(viewport, "move", undefined, 987, 300);
        await tick(now);
        await tick(now + 16);
        await tick(now + 32);
      };

      // Esc 取消手势
      await dragToEdge();
      expect(left()).toBeLessThan(home.x);
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(mocks.cancelGesture).toHaveBeenCalled());
      await settle();
      await settle();
      let stopped = left();
      await tick(now + 48);
      await tick(now + 64);
      expect(left()).toBeCloseTo(stopped, 3);

      // 窗口失焦：手势按最后已知的位置收掉，平移也停
      const blurred = left();
      await dragToEdge();
      expect(left()).toBeLessThan(blurred);
      fireEvent.blur(window);
      await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
      stopped = left();
      await tick(now + 48);
      await tick(now + 64);
      expect(left()).toBeCloseTo(stopped, 3);

      // 指针离开边缘带
      const back = left();
      await dragToEdge();
      expect(left()).toBeLessThan(back);
      stopped = left();
      pointer(viewport, "move", undefined, 900, 300);
      await tick(now + 48);
      await tick(now + 64);
      expect(left()).toBeCloseTo(stopped, 3);
      pointer(viewport, "up", undefined, 900, 300);
    } finally {
      stage.restore();
    }
  });

  it("框选、拉连接线拖到视口边缘：同样自动平移，手势帧按新的页面坐标补发", async () => {
    const stage = mockViewport(1000, 700);
    try {
      const { container } = await openEditor();
      const viewport = viewportOf(container);
      const page = container.querySelector("svg[data-canvas='page']") as SVGSVGElement;
      const zoom = fitZoom(1000, 700, PAGE);
      await waitFor(() =>
        expect(parseFloat(page.getAttribute("width") ?? "0") / PAGE.width).toBeCloseTo(zoom, 6),
      );
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const left = () => parseFloat(page.style.left);
      const now = performance.now();
      const tick = (at: number) =>
        act(async () => {
          stage.frames.shift()?.(at);
        });
      /** 走两帧：页面往左挪了一步，手势帧按指针在页面上的新坐标补发。 */
      const panFrame = async () => {
        await tick(now);
        await tick(now + 16);
        const step = 600 * 0.016 * (15 / 28);
        expect(left()).toBeCloseTo(home.x - step, 3);
        expect(lastFrame()?.x).toBeCloseTo((987 - (home.x - step)) / zoom, 3);
      };

      // 框选：从空白处拖进右边缘带
      pointer(viewport, "down", undefined, home.x + 50, home.y + 50);
      await settle();
      pointer(viewport, "move", undefined, 987, 300);
      await waitFor(() =>
        expect(mocks.beginGesture).toHaveBeenCalledWith(
          expect.objectContaining({ kind: { kind: "marquee" } }),
        ),
      );
      await settle();
      pointer(viewport, "move", undefined, 987, 300);
      await panFrame();
      pointer(viewport, "up", undefined, 987, 300);
      await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
      // 替身的 cancelAnimationFrame 不摘帧：排着没跑的那一帧迟到也不再平移
      const stopped = left();
      await tick(now + 32);
      expect(left()).toBeCloseTo(stopped, 3);

      // 连接线工具：从空白处拉线进右边缘带
      fireEvent.click(screen.getByRole("button", { name: "连接线" }));
      const framesBefore = mocks.updateGesture.mock.calls.length;
      pointer(viewport, "down", undefined, home.x + 50, home.y + 50);
      pointer(viewport, "move", undefined, 987, 300);
      await waitFor(() =>
        expect(mocks.beginGesture).toHaveBeenLastCalledWith(
          expect.objectContaining({ kind: expect.objectContaining({ kind: "connect" }) }),
        ),
      );
      await settle();
      pointer(viewport, "move", undefined, 987, 300);
      const panned = left();
      await tick(now + 64);
      await tick(now + 80);
      expect(left()).toBeLessThan(panned);
      expect(mocks.updateGesture.mock.calls.length).toBeGreaterThan(framesBefore + 1);
      pointer(viewport, "up", undefined, 987, 300);
    } finally {
      stage.restore();
    }
  });

  it("选区不可缩放时不画缩放手柄（锁定元素 / 不可缩放的组合），旋转手柄照旧", async () => {
    const fixed = await openEditorWith({
      selection: {
        ...selectionOfRect,
        resizable: false,
        geometry: { ...selectionOfRect.geometry, handles: eightHandles },
      },
    });
    expect(fixed.container.querySelectorAll("[data-handle]")).toHaveLength(1);
    expect(fixed.container.querySelector('[data-handle="rotate"]')).toBeInTheDocument();
    expect(fixed.container.querySelector('[data-handle="se"]')).toBeNull();
    fixed.unmount();

    // 可缩放：八个缩放手柄都在
    const resizable = await openEditorWith({
      selection: {
        ...selectionOfRect,
        resizable: true,
        geometry: { ...selectionOfRect.geometry, handles: eightHandles },
      },
    });
    expect(resizable.container.querySelectorAll("[data-handle]")).toHaveLength(9);
  });

  it("旋转后的手柄光标按手柄的实际朝向取最近的 45°", async () => {
    const open = (rotation: number) =>
      openEditorWith({
        selection: {
          ...selectionOfRect,
          resizable: true,
          geometry: { ...selectionOfRect.geometry, rotation, handles: eightHandles },
        },
      });
    /** 缩放手柄 → 光标类名（旋转手柄单独画、光标维持现状，不在此列）。 */
    const cursors = (container: HTMLElement) =>
      Object.fromEntries(
        [...container.querySelectorAll<SVGElement>("[data-handle]")]
          .filter((node) => node.getAttribute("data-handle") !== "rotate")
          .map((node) => [
            node.getAttribute("data-handle"),
            node
              .getAttribute("class")
              ?.split(/\s+/)
              .find((cls) => cls.startsWith("cursor-")),
          ]),
      );
    // 没转：按方位取
    const plain = await open(0);
    expect(cursors(plain.container)).toEqual({
      nw: "cursor-nwse-resize",
      n: "cursor-ns-resize",
      ne: "cursor-nesw-resize",
      e: "cursor-ew-resize",
      se: "cursor-nwse-resize",
      s: "cursor-ns-resize",
      sw: "cursor-nesw-resize",
      w: "cursor-ew-resize",
    });
    plain.unmount();

    // 转 90°：右边的手柄到了下边，拖动方向变成竖直
    const quarter = await open(90);
    expect(cursors(quarter.container)).toEqual({
      e: "cursor-ns-resize",
      w: "cursor-ns-resize",
      n: "cursor-ew-resize",
      s: "cursor-ew-resize",
      nw: "cursor-nesw-resize",
      se: "cursor-nesw-resize",
      ne: "cursor-nwse-resize",
      sw: "cursor-nwse-resize",
    });
    quarter.unmount();

    // 转 30°：离 45° 更近 → 斜向；转 −30° → 反斜向
    const tilted = await open(30);
    expect(cursors(tilted.container)).toMatchObject({
      e: "cursor-nwse-resize",
      n: "cursor-nesw-resize",
    });
    tilted.unmount();
    const counter = await open(-30);
    expect(cursors(counter.container)).toMatchObject({
      e: "cursor-nesw-resize",
      n: "cursor-nwse-resize",
    });
  });

  it("悬浮「+」随图形旋转：贴在旋转后各边中点的外侧（胶点序号 0 上、1 右、2 下、3 左）", async () => {
    const base = sceneWithRect();
    const open = (rotation: number) => openEditorWith({ items: [{ ...base.items[0], rotation }] });
    const spot = (container: HTMLElement, port: number) => {
      const circle = container.querySelector(`[data-quick-add="${port}"] circle`);
      return circle ? [Number(circle.getAttribute("cx")), Number(circle.getAttribute("cy"))] : null;
    };
    const near = (actual: number[] | null, x: number, y: number) => {
      expect(actual?.[0]).toBeCloseTo(x, 9);
      expect(actual?.[1]).toBeCloseTo(y, 9);
    };

    // 没转：照旧在四边中点外 18px
    const plain = await open(0);
    fireEvent.pointerOver(canvasNodes(plain.container).item);
    await waitFor(() => expect(spot(plain.container, 0)).not.toBeNull());
    expect(spot(plain.container, 0)).toEqual([160, 82]);
    expect(spot(plain.container, 1)).toEqual([238, 140]);
    plain.unmount();

    // 转 90°：原来的上边转到了右边——「上」的「+」在中心右侧 40 + 18 处，其余依次跟着转
    const quarter = await open(90);
    fireEvent.pointerOver(canvasNodes(quarter.container).item);
    await waitFor(() => expect(spot(quarter.container, 0)).not.toBeNull());
    near(spot(quarter.container, 0), 218, 140);
    near(spot(quarter.container, 1), 160, 218);
    near(spot(quarter.container, 2), 102, 140);
    near(spot(quarter.container, 3), 160, 62);
    quarter.unmount();

    // 转 45°：沿旋转后的法向斜着放在边外
    const tilted = await open(45);
    fireEvent.pointerOver(canvasNodes(tilted.container).item);
    await waitFor(() => expect(spot(tilted.container, 0)).not.toBeNull());
    // 「上」离中心「半高 + 间距」= 58；「右」离中心「半宽 + 间距」= 78
    const across = 58 * Math.SQRT1_2;
    near(spot(tilted.container, 0), 160 + across, 140 - across);
    const sideways = 78 * Math.SQRT1_2;
    near(spot(tilted.container, 1), 160 + sideways, 140 + sideways);
  });

  it("已选中且无填充的图形：内部垫一块透明命中区（外观不变），从图形内部也能拖动", async () => {
    const base = sceneWithRect();
    const hollow = () =>
      Promise.resolve(
        sceneWithRect({ items: [{ ...base.items[0], fill: null }], selection: selectionOfRect }),
      );
    mocks.newDocument.mockImplementation(hollow);
    mocks.beginGesture.mockImplementation(hollow);
    mocks.updateGesture.mockImplementation(hollow);
    mocks.endGesture.mockImplementation(hollow);
    const { container } = await openEditor();
    const { item } = canvasNodes(container);
    const viewport = viewportOf(container);

    const hit = item.querySelector('[data-hit="interior"]');
    expect(hit).toBeInTheDocument();
    // 透明、不描边、可命中：除了能点中，什么都没画出来
    expect(hit).toHaveAttribute("fill", "transparent");
    expect(hit).toHaveAttribute("stroke", "none");
    expect(hit).toHaveAttribute("pointer-events", "all");
    expect(hit).toHaveAttribute("d", "M0 0 H120 V80 H0 Z");

    // 从图形内部按下再拖：已在选择集里，直接开移动手势，不经拾取
    pointer(viewport, "down", hit as Element, 160, 140);
    pointer(viewport, "move", undefined, 200, 140);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "move" },
        x: 160,
        y: 140,
        zoom: 1,
      }),
    );
    expect(mocks.pickAt).not.toHaveBeenCalled();
    pointer(viewport, "up", undefined, 200, 140);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
  });

  it("没选中的空心图形、或选中的是实心图形：不垫命中区", async () => {
    const base = sceneWithRect();
    const unselected = await openEditorWith({ items: [{ ...base.items[0], fill: null }] });
    expect(unselected.container.querySelector("[data-hit]")).toBeNull();
    unselected.unmount();

    const filled = await openEditorWith({ selection: selectionOfRect });
    expect(filled.container.querySelector("[data-hit]")).toBeNull();
  });
});
