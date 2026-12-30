import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const defaultFrame = { page_margins_mm: { left: 10, right: 10, top: 10, bottom: 10 } };

const { mocks, sceneWithRect, selectionOfRect, symbolGroups, quickStyles } = vi.hoisted(() => {
  /** 应用设置的出厂值替身（与引擎的默认值一致）。 */
  const defaultAppSettings: AppSettings = {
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
    freehand_smoothing: true,
    mcp_enabled: false,
  };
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
      // 新页面默认开着自动扩展
      auto_expand: true,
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
  /** 模板目录替身：精选推荐（5 张）与流程图（「全部」2 张、其余子分类空）有内容，组织结构图是空分类。 */
  const summary = (id: string) => ({
    id,
    width: 200,
    height: 100,
    thumbnail: `<rect width="200" height="100" />`,
  });
  const templateCatalog: TemplateCatalog = {
    categories: [
      { id: "org", subcategories: [{ id: "all", templates: [] }] },
      {
        id: "flowchart",
        subcategories: [
          { id: "all", templates: [summary("fx_basic"), summary("fx_swim")] },
          { id: "basic", templates: [summary("fx_basic")] },
          { id: "swimlane", templates: [] },
        ],
      },
      {
        id: "featured",
        subcategories: [
          { id: "all", templates: ["weekly", "order", "release", "leave", "support"].map(summary) },
        ],
      },
    ],
  };
  /** 快速样式目录替身：图形 / 连接线 / 文本框各两套（按真实色值画缩略图）。 */
  const quickStyles = {
    shape: [
      {
        id: "outline",
        fill: { kind: "none", color: null, opacity: 1, gradient: null },
        stroke: { color: "#191919", width: 1, dash: "solid", opacity: 1 },
        text: "#191919",
        begin_arrow: null,
        end_arrow: null,
      },
      {
        id: "solid",
        fill: { kind: "solid", color: "#4892ff", opacity: 1, gradient: null },
        stroke: { color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 },
        text: "#ffffff",
        begin_arrow: null,
        end_arrow: null,
      },
    ],
    connector: [
      {
        id: "standard",
        fill: { kind: "none", color: null, opacity: 1, gradient: null },
        stroke: { color: "#191919", width: 1, dash: "solid", opacity: 1 },
        text: "#191919",
        begin_arrow: "none",
        end_arrow: "triangle",
      },
    ],
    text: [
      {
        id: "plain",
        fill: { kind: "none", color: null, opacity: 1, gradient: null },
        stroke: { color: "#191919", width: 0, dash: "solid", opacity: 1 },
        text: "#191919",
        begin_arrow: null,
        end_arrow: null,
      },
    ],
  };
  return {
    sceneWithRect,
    selectionOfRect,
    symbolGroups,
    defaultAppSettings,
    quickStyles,
    mocks: {
      getAppInfo: vi.fn(() => Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" })),
      newDocument: vi.fn(scene),
      newDocFromTemplate: vi.fn(scene),
      getScene: vi.fn(scene),
      insertShape: vi.fn(scene),
      selectionNeighbor: vi.fn(scene),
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
      // 历史下拉的多步跳转（撤销 / 重做到某一步）
      undoToScene: vi.fn(scene),
      redoToScene: vi.fn(scene),
      // 页面导航后退 / 前进与只读查看开关
      navBack: vi.fn(scene),
      navForward: vi.fn(scene),
      setReadOnly: vi.fn(scene),
      restoreDocument: vi.fn<typeof RestoreDocument>().mockResolvedValue(null),
      // 多文档：文档列表 / 切到一份 / 收起一份。默认替身是「库里只有当前这一份」的最简情形，
      // 多文档的用例（文件末尾那一块）会换成按引擎语义记账的替身
      docList: vi.fn<typeof DocListFn>(() => Promise.resolve([])),
      docSetTags: vi.fn(async () => []),
      docThumbnail: vi.fn(async () => {
        throw new Error("unused");
      }),
      scratchList: vi.fn(async () => []),
      scratchAdd: vi.fn(async () => []),
      scratchRemove: vi.fn(async () => []),
      scratchPut: vi.fn(),
      docOpen: vi
        .fn<typeof DocOpenFn>()
        .mockImplementation(() =>
          Promise.resolve({ scene: sceneWithRect() as unknown as SceneDto, docs: [] }),
        ),
      docClose: vi
        .fn<typeof DocCloseFn>()
        .mockImplementation(() => Promise.resolve({ docs: [], scene: null })),
      insertText: vi.fn(scene),
      connectorInsert: vi.fn(scene),
      connectedShapeInsert: vi.fn(scene),
      structurePreview: vi.fn(
        (_req: {
          kind: string;
          request?: Record<string, unknown>;
        }): Promise<Record<string, unknown> | null> => Promise.resolve(null),
      ),
      selectAllElements: vi.fn(scene),
      selectByKind: vi.fn(scene),
      arrangeElements: vi.fn(scene),
      clipboardAction: vi.fn(scene),
      setElementStyle: vi.fn(scene),
      setTextStyleOf: vi.fn(scene),
      commitElementText: vi.fn(scene),
      pageAction: vi.fn(scene),
      hoverGuides: vi.fn(() => Promise.resolve([])),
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
      // 查找和替换 / 形状统计：对话框打开、统计浮层点开时才会调到
      textFind: vi.fn(() => Promise.resolve([])),
      textReplace: vi.fn(() => Promise.resolve({})),
      docStats: vi.fn(() => Promise.resolve([])),
      appSettingsGet: vi.fn<() => Promise<AppSettings>>(() => Promise.resolve(defaultAppSettings)),
      appSettingsSet: vi.fn<(settings: AppSettings) => Promise<AppSettings>>((settings) =>
        Promise.resolve(settings),
      ),
      templateCatalog: vi.fn<typeof TemplateCatalogFn>(() => Promise.resolve(templateCatalog)),
      quickStyleCatalog: vi.fn(() => Promise.resolve(quickStyles)),
      // 图片：插入 / 替换返回场景，取资源按用例配置；桌面端专用的两条（系统对话框选文件、按路径读）
      // 在浏览器里不会被调到
      insertImage: vi.fn(scene),
      replaceImage: vi.fn(scene),
      // 图片的非破坏裁剪收尾（Enter 应用 / Esc 还原）
      imageCrop: vi.fn(scene),
      // 工程文件（拖进来的 .emage 等）打开时经 Projects 发的命令；默认回「没打开」
      project: vi.fn(() => Promise.resolve({ kind: "cancelled" })),
      assetGet: vi
        .fn<() => Promise<ImageAsset>>()
        .mockRejectedValue(new Error("这条用例没有配置图片资源替身")),
      pickImageFile: vi.fn(() => Promise.resolve(null)),
      imageReadFile: vi.fn(() => Promise.reject(new Error("浏览器里读不了本地文件"))),
      // 二维码：打开「插入二维码」对话框并输入内容后才会调到
      qrcodeEncode: vi.fn(() =>
        Promise.resolve({
          size: 21,
          modules: Array.from({ length: 21 * 21 }, (_, index) => index % 2 === 0),
        }),
      ),
      // 元素超链接 / 注释：设置返回场景；打开链接不返回内容（失败时才抛）
      elementLinkSet: vi.fn(scene),
      elementNoteSet: vi.fn(scene),
      linkOpen: vi.fn(() => Promise.resolve()),
      // 图层：打开图层浮窗并点了里面的控件才会调到
      layerAdd: vi.fn(scene),
      layerRemove: vi.fn(scene),
      layerRename: vi.fn(scene),
      layerReorder: vi.fn(scene),
      layerSet: vi.fn(scene),
      layerMoveElements: vi.fn(scene),
      slideshowList: vi.fn(() => Promise.resolve([])),
      slideshowSave: vi.fn(scene),
      slideshowRemove: vi.fn(scene),
      // 连接点工具（ports_edit）：加 / 移 / 删 / 重置自定义连接点
      portsEdit: vi.fn(scene),
      // Mermaid 绘图：解析与插入（各自的用例在自己的 beforeEach 里配替身）
      mermaidParse: vi.fn(),
      mermaidInsert: vi.fn(),
      tableInsert: vi.fn(scene),
      // 图案 / 纹理的样式目录：十六种样式各给一个占位单元（图案八种、纹理八种）
      fillTileCatalog: vi.fn(() =>
        Promise.resolve([
          ...[
            "diagonal",
            "reverse_diagonal",
            "cross_hatch",
            "horizontal",
            "vertical",
            "grid",
            "dots",
            "brick",
          ].map((style) => ({
            kind: "pattern",
            style,
            width: 8,
            height: 8,
            shapes: [{ d: "M0 0L8 8", stroke: 1 }],
          })),
          ...["weave", "basket", "linen", "grain", "wave", "honeycomb", "scales", "zigzag"].map(
            (style) => ({
              kind: "texture",
              style,
              width: 16,
              height: 16,
              shapes: [{ d: "M0 8H16", stroke: 1 }],
            }),
          ),
        ]),
      ),
    },
  };
});

vi.mock("@/lib/ipc", () => ({
  localAi: vi.fn(async () => ({ kind: "preferences", config: {} })),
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
import type { docClose as DocCloseFn } from "@/lib/ipc";
import type { docList as DocListFn } from "@/lib/ipc";
import type { docOpen as DocOpenFn } from "@/lib/ipc";
import type { beginGesture as BeginGesture } from "@/lib/ipc";
import type { insertShape as InsertShape } from "@/lib/ipc";
import type { templateCatalog as TemplateCatalogFn } from "@/lib/ipc";
import type { updateGesture as UpdateGesture } from "@/lib/ipc";
import type { AppSettings } from "@/lib/types/bindings/AppSettings";
import type { pageAction as PageActionRequest } from "@/lib/ipc";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import type { NewDocRequest } from "@/lib/types/bindings/NewDocRequest";
import type { MermaidInsertRequest } from "@/lib/types/bindings/MermaidInsertRequest";
import type { MermaidParseResult } from "@/lib/types/bindings/MermaidParseResult";
import type { ImageAsset } from "@/lib/types/bindings/ImageAsset";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { StencilImportReport } from "@/lib/types/bindings/StencilImportReport";
import type { StencilImportRequest } from "@/lib/types/bindings/StencilImportRequest";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import {
  ACTUAL_SIZE,
  PAGE,
  PAN_OVERSCROLL,
  fitBounds,
  fitZoom,
  navigatorWorld,
  pagePlacement,
  panCenteredAt,
  viewportRect,
  zoomIn as zoomInStep,
} from "./editor/layout";
import { COLOR_BAND } from "@/lib/colorBand";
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

/** jsdom 没有布局引擎，按纸面实际的 CSS 平移值模拟外接框。 */
function paperOrigin(page: ElementCSSInlineStyle) {
  const move = /^translate\(([^,]+)px,\s*([^)]+)px\)$/.exec(page.style.transform);
  if (!move) throw Error(`无效的纸面平移 ${page.style.transform}`);
  return { x: Number(move[1]), y: Number(move[2]) };
}

/** 用同一时钟驱动真实的滚轮插补，避免重负载下读到半途的页面坐标。 */
function scrollOneStep(viewport: Element, page: SVGSVGElement, top: number) {
  vi.useFakeTimers({ toFake: ["performance", "requestAnimationFrame", "cancelAnimationFrame"] });
  try {
    fireEvent.wheel(viewport, { deltaY: 120 });
    expect(paperOrigin(page).y).toBeCloseTo(top, 3);
    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(paperOrigin(page).y).toBeCloseTo(top - 90, 3);
    act(() => {
      vi.advanceTimersByTime(64);
    });
    expect(paperOrigin(page).y).toBeCloseTo(top - 120, 3);
  } finally {
    vi.useRealTimers();
  }
}

/** 组件级冒烟：在 jsdom 里把外壳渲染出来并走一遍主流程，保证组件树不在运行时崩掉。 */
describe("应用外壳", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    // 右侧面板记得上次打开的是哪一个：每条用例都从默认（操作指南）开始
    window.localStorage.removeItem("editor.panel");
  });

  it("严格模式重挂时不重复请求符号目录，卸载后也不发出待处理的首次请求", async () => {
    mocks.symbolCatalog.mockClear();
    const first = render(<App />, { reactStrictMode: true });
    first.unmount();
    await act(async () => {});
    expect(mocks.symbolCatalog).not.toHaveBeenCalled();
    render(<App />, { reactStrictMode: true });
    await waitFor(() => expect(mocks.symbolCatalog).toHaveBeenCalledTimes(1));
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

  it("新建 → 编辑器 → 返回首页（文档保留）→ 关闭文档", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    const homeTab = await screen.findByRole("tab", { name: "开始" }, { timeout: 5000 });
    expect(homeTab).toHaveAttribute("aria-selected", "true");
    for (const group of ["字体和段落", "工具", "样式", "排列"]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.getByRole("complementary", { name: "符号" })).toBeInTheDocument();
    // 文档标签随场景到位才出现（引擎建好文档才有它）
    expect(await screen.findByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回首页" }));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /未命名文档/ }));
    expect(screen.getByRole("tab", { name: "开始" })).toBeInTheDocument();

    // 关文档要等引擎收掉：关完最后一个回首页
    fireEvent.click(screen.getByRole("button", { name: "关闭「未命名文档」" }));
    await waitFor(() =>
      expect(screen.queryByRole("tab", { name: /未命名文档/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
  });

  it("切换功能区选项卡会换内容", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("tab", { name: "开始" }, { timeout: 5000 });
    expect(screen.getByText("字体和段落")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    expect(screen.getByRole("tab", { name: "插入" })).toHaveAttribute("aria-selected", "true");
    for (const group of ["插图", "图部件", "文本", "其他"]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.queryByText("字体和段落")).not.toBeInTheDocument();
  });

  it("首页左栏的「检查更新」直接打开「关于」；标题栏标识的提示带得上「关于」两个字", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    const dialog = await screen.findByRole("dialog", { name: "关于句芒图示" });
    // 浏览器里没有更新器：对话框只给发布页入口，不放检查按钮
    expect(within(dialog).getByRole("button", { name: "发布页与发行说明" })).toBeInTheDocument();
    expect(within(dialog).queryByRole("button", { name: "检查更新" })).not.toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 标题栏左上角的标识也打开「关于」；提示里带得上「关于」，光有版本号看不出这里点得动
    const brand = screen.getByRole("button", { name: "关于句芒图示" });
    expect(brand).toHaveAttribute("title", expect.stringContaining("关于句芒图示"));
    fireEvent.click(brand);
    expect(await screen.findByRole("dialog", { name: "关于句芒图示" })).toBeInTheDocument();
  });

  it("右上「设置」打开选项对话框，切换语言立即生效并记住偏好", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("tab", { name: "开始" }, { timeout: 5000 });

    // 入口型选项卡已从选项卡行拿掉：设置从右上齿轮进（左栏底部也有一个同名的，取功能区那个）
    fireEvent.click(screen.getAllByRole("button", { name: "设置" })[0]);
    const dialog = screen.getByRole("dialog", { name: "选项" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "English" }));

    // 标题栏的首页标签在英文里也叫 Home：这里只看功能区选项卡行
    await waitFor(() =>
      expect(
        within(screen.getByRole("tablist", { name: "Ribbon tabs" })).getByRole("tab", {
          name: "Home",
        }),
      ).toBeInTheDocument(),
    );
    expect(window.localStorage.getItem("language")).toBe("en");
    expect(document.documentElement.lang).toBe("en");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Insert" })).toBeInTheDocument();
  });

  it("「更多符号」打开符号库目录，Esc 关闭", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("tab", { name: "开始" }, { timeout: 5000 });

    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const dialog = screen.getByRole("dialog", { name: "添加符号库" });
    // 「基本形状」在左侧树里一行，右侧预览的标题又一个；默认预览第一个库
    expect(await within(dialog).findAllByText("基本形状")).toHaveLength(2);
    // 预览画着这个库全部 3 个符号的缩略图
    const preview = within(dialog).getByRole("region", { name: "基本形状" });
    expect(preview.querySelectorAll("svg")).toHaveLength(3);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it.each([false, true])("样式与操作指南切换后可收起，选中图形 %s", async (selected) => {
    if (selected)
      mocks.newDocument.mockResolvedValueOnce(sceneWithRect({ selection: selectionOfRect }));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("tab", { name: "开始" }, { timeout: 5000 });
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.getByRole("tab", { name: "填充" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "线条" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "阴影" })).toBeInTheDocument();
    const fill = screen.getByRole("button", { name: "单色填充" });
    if (selected) {
      expect(fill).toBeEnabled();
      expect(screen.queryByRole("heading", { name: "页面和画布" })).toBeNull();
    } else {
      expect(screen.getByRole("heading", { name: "页面和画布" })).toBeInTheDocument();
      expect(fill).toBeDisabled();
    }
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.queryByRole("tab", { name: "填充" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开面板" })).toBeInTheDocument();
  });
});

describe("首页模板接线", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("editor.panel");
    // mockReset 回到各替身最初的实现：目录与场景都是默认替身
    for (const fn of Object.values(mocks)) fn.mockReset();
  });

  it("点模板卡片：从该模板新建文档并进入编辑器，文档标签显示引擎给的标题", async () => {
    const base = sceneWithRect();
    mocks.newDocFromTemplate.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ doc: { ...base.doc, title: "基本流程图" } })),
    );
    render(<App />);
    // 目录到位前是静态占位；fx_basic 只存在于目录里
    const card = await screen.findByRole("button", { name: "fx_basic" });
    expect(card.querySelector("svg")).toHaveAttribute("viewBox", "0 0 200 100");

    fireEvent.click(card);
    await waitFor(() => expect(screen.getByRole("tab", { name: "开始" })).toBeInTheDocument());
    // 调的是从模板新建，带上点的那一个模板；不走空白新建
    expect(mocks.newDocFromTemplate).toHaveBeenCalledTimes(1);
    // 标题按当前界面语言取模板名一起交给引擎（这个替身模板没有词条，回落成标识）
    expect(mocks.newDocFromTemplate).toHaveBeenCalledWith({
      template: "fx_basic",
      zoom: 1,
      title: "fx_basic",
    });
    expect(mocks.newDocument).not.toHaveBeenCalled();
    // 场景交给了会话：文档标签的标题取自引擎返回的场景
    expect(screen.getByRole("tab", { name: /基本流程图/ })).toBeInTheDocument();
    // 视口尚无尺寸时先保持 100%，实际适配由工作区浏览器测试覆盖。
    expect(screen.getByRole("button", { name: "缩放" })).toHaveTextContent("100%");
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
  });

  it("模板打不开：留在首页并就地提示原因，不进编辑器", async () => {
    mocks.newDocFromTemplate.mockImplementation(() =>
      Promise.reject(new IpcError("not_found", "未找到: 模板")),
    );
    render(<App />);
    fireEvent.click(await screen.findByRole("button", { name: "fx_basic" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("模板打开失败：未找到: 模板");
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(screen.queryByRole("tab", { name: "开始" })).not.toBeInTheDocument();
  });

  it("横幅只摆出目录里有模板的分类", async () => {
    render(<App />);
    // 目录到位前是全部一级分类
    expect(screen.getByRole("button", { name: "思维导图" })).toBeInTheDocument();
    await screen.findByRole("button", { name: "fx_basic" });
    expect(screen.getByRole("button", { name: "精选推荐" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "流程图" })).toBeInTheDocument();
    // 目录里没有的思维导图、只有空分类的组织结构图都不摆
    expect(screen.queryByRole("button", { name: "思维导图" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "组织结构图" })).not.toBeInTheDocument();
  });

  it("「帮助中心」进入编辑器里的操作指南：没有打开的文档先新建一份，已有文档直接切回去", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "帮助中心" }));
    expect(await screen.findByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
    expect(mocks.newDocument).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole("button", { name: "返回首页" }));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "帮助中心" }));
    expect(await screen.findByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
    expect(mocks.newDocument).toHaveBeenCalledTimes(1);
  });

  it("上次停在样式面板：点「帮助中心」切回操作指南，回首页再点一次也还切得回去", async () => {
    window.localStorage.setItem("editor.panel", "style");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "帮助中心" }));
    expect(await screen.findByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();

    // 在编辑器里切到样式面板、回首页、再点帮助中心：请求带着新的 nonce，照样切回指南
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "返回首页" }));
    fireEvent.click(screen.getByRole("button", { name: "帮助中心" }));
    expect(await screen.findByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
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
    "selectionNeighbor",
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
    // 右侧面板记得上次打开的是哪一个：每条用例都从默认（操作指南）开始
    window.localStorage.removeItem("editor.panel");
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

  it("删除之后的提示条：点「撤销」带着提示条记下的栈顶核对后再撤，交出去的是提示条对应的那一步", async () => {
    // 删除之后回的场景：元素没了，撤销栈顶是这一步删除
    const deleted = sceneWithRect({
      items: [],
      selection: null,
      history: { undo: [{ kind: "delete", count: 1 }], redo: [], limit: 60 },
    });
    const { container } = await openEditorWith({ selection: selectionOfRect });
    mocks.deleteSelection.mockResolvedValue(deleted);

    fireEvent.keyDown(window, { key: "Delete" });
    await waitFor(() => expect(container.querySelector("[data-undo-hint]")).not.toBeNull());
    expect(container.querySelector("[data-undo-hint]")).toHaveTextContent("已删除 1 个元素");
    fireEvent.click(within(container.querySelector("[data-undo-hint]")!).getByRole("button"));
    // 走 undo_to 并把栈顶（深度 1、种类 delete、数量 1）交给引擎核对：慢命令在途、栈顶换了就不撤
    expect(mocks.undoScene).not.toHaveBeenCalled();
    expect(mocks.undoToScene).toHaveBeenCalledTimes(1);
    expect(mocks.undoToScene).toHaveBeenCalledWith({
      steps: 1,
      zoom: 1,
      expect_top: { depth: 1, kind: "delete", count: 1 },
    });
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

  it("符号包：装进来的符号进符号库面板，插入 / 替换带上符号引用", async () => {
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
      // 空白页按实际大小插入
      expect(request!.zoom).toBe(ACTUAL_SIZE);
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

    // 新页面默认开着自动扩展（与参考软件一致）：点一下是关掉
    fireEvent.click(screen.getByRole("checkbox", { name: "自动扩展" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "set_auto_expand", enabled: false },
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

    // 背景视图：页面内容淡化，并把功能区带到「设计」（背景颜色与页面设置都在那里）
    const normal = screen.getByRole("button", { name: "普通视图" });
    const background = screen.getByRole("button", { name: "背景视图" });
    expect(normal).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(background);
    expect(screen.getByRole("tab", { name: "设计" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "视图" })).toHaveAttribute("aria-selected", "false");
    expect(document.querySelector("[data-canvas='content']")).toHaveClass("opacity-20");
    // 背景视图是临时状态，不记到本地
    expect(window.localStorage.getItem("editor.view") ?? "").not.toContain("background");
    // 回到视图选项卡：普通 / 背景视图的按下态跟着现状，普通视图还原
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    const activeBackground = screen.getByRole("button", { name: "背景视图" });
    const activeNormal = screen.getByRole("button", { name: "普通视图" });
    expect(activeBackground).toHaveAttribute("aria-pressed", "true");
    expect(activeNormal).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(activeNormal);
    expect(document.querySelector("[data-canvas='content']")).not.toHaveClass("opacity-20");
    expect(activeNormal).toHaveAttribute("aria-pressed", "true");
  });

  it("幻灯片：从首页 / 从当前页 / 自定义选择页面", async () => {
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

    // 预览全部三页，不自动开始播放或切换页面。
    const preview = screen.getByRole("button", { name: "页面预览" });
    fireEvent.click(preview);
    const strip = await screen.findByRole("region", { name: "页面预览" });
    expect(strip.querySelectorAll("[data-preview-page]")).toHaveLength(3);
    expect(screen.queryByRole("dialog", { name: "幻灯片演示" })).toBeNull();
    fireEvent.click(preview);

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
      // 主动适配整页后页面高度 636，横向居中
      fireEvent.click(screen.getByRole("button", { name: "整页" }));
      const homeX = (1000 - 842 * fitZoom(1000, 700, PAGE)) / 2;
      await waitFor(() => expect(paperOrigin(page).y).toBeCloseTo(32, 3));

      // Ctrl + 滚轮围绕指针位置缩放：指针底下的文档点不动（页面不再居中）
      const zoomBefore = parseFloat(page.getAttribute("width") ?? "0") / 842;
      const anchorDoc = (y: number) => (y - 32) / zoomBefore;
      fireEvent.wheel(viewport, { deltaY: -100, ctrlKey: true, clientX: 400, clientY: 200 });
      const zoomAfter = parseFloat(page.getAttribute("width") ?? "0") / 842;
      expect(zoomAfter).toBeGreaterThan(zoomBefore);
      expect(paperOrigin(page).y + anchorDoc(200) * zoomAfter).toBeCloseTo(200, 3);
      expect(paperOrigin(page).x).toBeLessThan(homeX);
      expect(mocks.beginGesture).not.toHaveBeenCalled();

      // 整页适配：缩放回去、页面回到居中
      fireEvent.click(screen.getByRole("button", { name: "整页" }));
      await waitFor(() => expect(paperOrigin(page).y).toBeCloseTo(32, 3));
      expect(paperOrigin(page).x).toBeCloseTo(homeX, 3);

      // 滚轮往下滚 120px：页面跟着往上走
      scrollOneStep(viewport, page, 32);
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
      expect(paperOrigin(page).x).toBeCloseTo(homeX + 50, 3);
      expect(paperOrigin(page).y).toBeCloseTo(32 - 120 - 60, 3);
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
      expect(paperOrigin(page).x).toBeCloseTo(homeX + 80, 3);

      // 拖滚动条：把竖向滚动条拖到底，页面滚到最上面（最多再露出一段工作区）
      const bar = screen.getByRole("scrollbar", { name: "垂直滚动条" });
      expect(bar).toHaveAttribute("aria-orientation", "vertical");
      fireEvent.pointerDown(bar, { button: 0, clientY: 600, pointerId: 5 });
      fireEvent.pointerMove(bar, { buttons: 1, clientY: 640, pointerId: 5 });
      fireEvent.pointerUp(bar, { clientY: 640, pointerId: 5 });
      expect(paperOrigin(page).y).toBeCloseTo(32 - PAN_OVERSCROLL, 3);
      expect(bar).toHaveAttribute("aria-valuenow", "100");

      // 整页适配：平移也归零
      fireEvent.click(screen.getByRole("button", { name: "整页" }));
      await waitFor(() => expect(paperOrigin(page).y).toBeCloseTo(32, 3));
      expect(paperOrigin(page).x).toBeCloseTo(homeX, 3);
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
    expect(within(pane).getByText("没有匹配的符号")).toBeInTheDocument();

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
    // 「管理」是下拉菜单：「添加符号库…」才打开目录对话框
    fireEvent.click(await screen.findByRole("menuitem", { name: "添加符号库…" }));
    const dialog = await screen.findByRole("dialog", { name: "添加符号库" });
    // 树里只有目录里真实存在的库：没有「后续版本提供」的占位项
    expect(within(dialog).queryByText("思维导图")).not.toBeInTheDocument();

    // 移出「流程图」：取消勾选，点「确定」才生效
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "流程图" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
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

    // 把「符号包一」移出去：取消勾选，点「确定」才生效
    fireEvent.click(within(pane).getByRole("button", { name: "管理" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "添加符号库…" }));
    const dialog = await screen.findByRole("dialog", { name: "添加符号库" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "符号包一" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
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

    // 「我的库」和「管理」菜单都允许导入，标题行提供本地生成入口。
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("符号库面板应有选文件的输入框");
    const openPicker = vi.spyOn(input, "click").mockImplementation(() => undefined);
    expect(within(pane()).getByRole("button", { name: "AI 生成符号" })).toBeEnabled();
    fireEvent.click(within(pane()).getByRole("button", { name: "导入符号" }));
    fireEvent.click(within(pane()).getByRole("button", { name: "管理" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "导入符号…" }));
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

  it("功能区「形状」下拉切换绘图工具；「替换形状」换掉当前图形", async () => {
    await openEditorWith({ selection: selectionOfRect });

    // 「形状」是分体按钮：主体用当前绘图工具，箭头点开下拉换工具（不再放符号面板）
    fireEvent.click(screen.getByRole("button", { name: "形状更多选项" }));
    const shapeMenu = await screen.findByRole("menu", { name: "形状" });
    expect(within(shapeMenu).queryByRole("group")).not.toBeInTheDocument();
    fireEvent.click(within(shapeMenu).getByRole("menuitem", { name: "椭圆工具" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(mocks.insertShape).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "形状" })).toHaveAttribute("aria-pressed", "true");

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
      const pitch = Number(first.container.querySelector("pattern")?.getAttribute("width"));
      expect(pitch).toBeGreaterThan(0);
      expect(first.container.querySelector("pattern")).toHaveAttribute("height", String(pitch));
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
      // 空白页以 96 CSS px 为一英寸
      await waitFor(() => expect(percent()).toHaveTextContent(/^100%/));

      fireEvent.click(screen.getByRole("tab", { name: "视图" }));
      fireEvent.click(screen.getByRole("button", { name: "页宽" }));
      // 只按宽度适配：(1000−52)/842 × 72/96 → 84%
      await waitFor(() => expect(percent()).toHaveTextContent(/^84%/));
      // 状态栏仍有单步缩小，功能区打开预设菜单
      fireEvent.click(screen.getAllByRole("button", { name: "缩小" })[0]);
      // 84% 减五个百分点 → 79%
      await waitFor(() => expect(percent()).toHaveTextContent(/^79%/));
      // 「整页」也是功能区、状态栏各一个
      fireEvent.click(screen.getAllByRole("button", { name: "整页" })[0]);
      await waitFor(() => expect(percent()).toHaveTextContent(/^80%/));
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
        kind: { kind: "move", target: defaultFrame },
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
        kind: { kind: "move", target: defaultFrame },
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
        kind: { kind: "resize", handle: "se", target: defaultFrame },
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
        kind: { kind: "rotate", target: defaultFrame },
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
      action: { kind: "nudge", target: defaultFrame, dx: 1, dy: 0 },
      zoom: 1,
    });
    fireEvent.keyDown(window, { key: "ArrowUp", shiftKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "nudge", target: defaultFrame, dx: 0, dy: -10 },
      zoom: 1,
    });

    // Esc 后画布没有选区。剪切和复制不能把上一次的数据写回系统。
    for (const key of ["c", "x"]) fireEvent.keyDown(window, { key, metaKey: true });
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
    const clipboardKeys = [
      ["v", "paste"],
      ["d", "duplicate"],
    ] as const;
    for (const [key, action] of clipboardKeys) {
      fireEvent.keyDown(window, { key, metaKey: true });
      // 粘贴先探一遍系统剪贴板（异步），走完才轮到应用内剪贴板
      await waitFor(() =>
        expect(mocks.clipboardAction).toHaveBeenLastCalledWith({
          action,
          zoom: 1,
          ...(action === "paste" ? { target: ["d1", "p1"] } : {}),
        }),
      );
    }

    mocks.arrangeElements.mockClear();
    fireEvent.keyDown(window, { key: "g", metaKey: true });
    fireEvent.keyDown(window, { key: "g", metaKey: true, shiftKey: true });
    expect(mocks.arrangeElements).not.toHaveBeenCalled();
  });

  it.each([
    { all_locked: true, can_remove: false, copy: false },
    { all_locked: false, can_remove: false, copy: true },
    { all_locked: false, can_remove: true, copy: true },
  ])("剪贴板按钮与快捷键共用引擎权限 %o", async ({ all_locked, can_remove, copy }) => {
    await openEditorWith({ selection: { ...selectionOfRect, all_locked, can_remove } });
    for (const [key, name, allowed] of [
      ["c", "复制", copy],
      ["x", "剪切", can_remove],
    ] as const) {
      expect(screen.getByRole("button", { name })).toHaveProperty("disabled", !allowed);
      mocks.clipboardAction.mockClear();
      fireEvent.keyDown(window, { key, metaKey: true });
      expect(mocks.clipboardAction).toHaveBeenCalledTimes(allowed ? 1 : 0);
      if (allowed)
        expect(mocks.clipboardAction).toHaveBeenCalledWith({
          action: key === "c" ? "copy" : "cut",
          zoom: 1,
        });
    }
  });

  it("功能区：剪切 / 复制 / 粘贴走剪贴板命令，工具按钮切换工具态", async () => {
    await openEditorWith({
      selection: selectionOfRect,
      doc: { ...sceneWithRect().doc, can_paste: true },
    });

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "copy", zoom: 1 });
    fireEvent.click(screen.getByRole("button", { name: "剪切" }));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "cut", zoom: 1 });
    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    // 粘贴先探一遍系统剪贴板（异步），读不到再走应用内剪贴板
    await waitFor(() =>
      expect(mocks.clipboardAction).toHaveBeenLastCalledWith({
        action: "paste",
        zoom: 1,
        target: ["d1", "p1"],
      }),
    );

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
    fireEvent.click(await screen.findByRole("menuitem", { name: /^置于顶层/ }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "reorder", order: "to_front" },
      zoom: 1,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 只选了一个元素：对齐到选区不可用，相对页面的对齐可用
    fireEvent.click(screen.getByRole("button", { name: "对齐" }));
    const alignMenu = await screen.findByRole("menu", { name: "对齐" });
    expect(within(alignMenu).getByRole("checkbox", { name: "相对页面" })).toBeChecked();
    expect(within(alignMenu).getByRole("menuitem", { name: "左对齐" })).toBeEnabled();
    fireEvent.click(within(alignMenu).getByRole("menuitem", { name: "左对齐" }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: {
        kind: "align",
        alignment: "left",
        target: { page_margins_mm: { left: 10, right: 10, top: 10, bottom: 10 } },
      },
      zoom: 1,
    });

    // 组合是分离按钮：主体直接组合；只选了一个元素时主体与箭头都置灰，弹层打不开
    const groupArrow = screen.getByRole("button", { name: "组合：更多选项" });
    expect(screen.getByRole("button", { name: "组合" })).toBeDisabled();
    expect(groupArrow).toBeDisabled();
    fireEvent.click(groupArrow);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "旋转" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^顺时针旋转 90°/ }));
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "rotate", degrees: 90 },
      zoom: 1,
      transform_target: defaultFrame,
    });
  });

  it("功能区：菜单打开时按 Esc 只收起菜单，不清空选中", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "对齐" }));
    expect(screen.getByRole("menu", { name: "对齐" })).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "位置" })).toBeEnabled();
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

    // 箭头才开弹层（主体是套用上次使用的值）；色板里取一个标准色
    fireEvent.click(screen.getByRole("button", { name: "填充：更多选项" }));
    fireEvent.click(
      within(await screen.findByRole("group", { name: "标准颜色" })).getByRole("button", {
        name: "#0070c0",
      }),
    );
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#0070c0", opacity: 1, gradient: null },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      zoom: 1,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "线条：更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "虚线" }));
    const dashedOption = await screen.findByRole("button", { name: "虚线" });
    expect(dashedOption).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "实线" })).toHaveAttribute("aria-pressed", "false");
  });

  it("功能区：填充 / 线条菜单改样式，加粗与字号按钮改文字样式", async () => {
    await openEditorWith({ selection: selectionOfRect });

    fireEvent.click(screen.getByRole("button", { name: "填充：更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "无填充" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "none", color: null, opacity: 1, gradient: null },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      zoom: 1,
    });
    // 选「无填充」是完整的选择：弹层收起
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "线条：更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "粗细" }));
    fireEvent.click(await screen.findByRole("button", { name: "2 pt" }));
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

  it("空选区允许预设文字，排列、图形样式、复制和剪切仍禁用", async () => {
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect({ selection: null })));
    await openEditor();

    expect(screen.getByRole("button", { name: "加粗" })).toBeEnabled();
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
      "快速样式 1",
    ]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
  });

  it("输入法候选按键不删除、不微调、不进入文字编辑，也不关闭画布菜单", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const viewport = viewportOf(container);
    for (const flag of [{ isComposing: true }, { keyCode: 229 }]) {
      for (const key of ["Backspace", "Delete", "ArrowRight", "Enter", "Escape", " "]) {
        expect(fireEvent.keyDown(viewport, { key, ...flag }), key).toBe(true);
      }
      fireEvent.keyDown(viewport, { key: "z", metaKey: true, ...flag });
      expect(mocks.deleteSelection).not.toHaveBeenCalled();
      expect(mocks.arrangeElements).not.toHaveBeenCalled();
      expect(mocks.undoScene).not.toHaveBeenCalled();
      expect(screen.queryByRole("textbox", { name: "文字编辑" })).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = await screen.findByRole("menu", { name: "文件" });
    fireEvent.keyDown(menu, { key: "Escape", isComposing: true });
    expect(menu).toBeInTheDocument();
    fireEvent.keyDown(menu, { key: "Escape" });
    expect(menu).not.toBeInTheDocument();
  });

  it("页面名称等选词结束，未确认的拼音失焦不保存", async () => {
    const { container } = await openEditor();
    const rename = () => {
      fireEvent.doubleClick(container.querySelector('[data-page-tab="0"]')!);
      return screen.getByRole("textbox", { name: "页面" });
    };
    const input = rename();
    fireEvent.compositionStart(input);
    fireEvent.change(input, { target: { value: "liu" } });
    fireEvent.keyDown(input, { key: "Enter" });
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input).toBeInTheDocument();
    fireEvent.blur(input);
    expect(mocks.pageAction).not.toHaveBeenCalled();
    const again = rename();
    fireEvent.compositionStart(again);
    fireEvent.change(again, { target: { value: "流程" } });
    fireEvent.compositionEnd(again);
    fireEvent.keyDown(again, { key: "Enter", keyCode: 229 });
    expect(mocks.pageAction).not.toHaveBeenCalled();
    fireEvent.keyDown(again, { key: "Enter" });
    expect(mocks.pageAction).toHaveBeenCalledTimes(1);
    expect(mocks.pageAction).toHaveBeenCalledWith({
      action: { kind: "rename", index: 0, name: "流程" },
      zoom: 1,
    });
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
    const confirmDelete = await screen.findByRole("dialog", { name: "删除页面" });
    expect(confirmDelete).toHaveTextContent("流程");
    fireEvent.click(within(confirmDelete).getByRole("button", { name: "删除" }));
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
    // 文本框在松手时落下（原地按下再松开 = 按默认大小放一个）
    fireEvent.pointerUp(svg, { button: 0, clientX: 100, clientY: 80, pointerId: 7 });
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
    // 图形右边 40px 的间隙里（e1 右边在 x = 220）：「+」与间隙都在活动带内，保持
    fireEvent.pointerMove(viewport, { clientX: 238, clientY: 140, pointerId: 7 });
    expect(plus()).not.toBeNull();
    // 出了活动带（外接框外扩 52px）：收起
    fireEvent.pointerMove(viewport, { clientX: 280, clientY: 140, pointerId: 7 });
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
  // 即时位移只施加在落点预览层，原件和原连线保留起手位置。
  function previewTransform(group: SVGGElement) {
    expect(group.style.transform).toBe("");
    return (
      group.ownerSVGElement?.querySelector<SVGGElement>("[data-move-preview]")?.style.transform ??
      ""
    );
  }

  it("启用边距时首帧不抢跑，越界后回拉只预览边界以内的位移", async () => {
    window.localStorage.setItem("editor.view", JSON.stringify({ snap: false }));
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);
    const selection = {
      ...selectionOfRect,
      move_pointer: { min_x: 100, max_x: 160, min_y: 100, max_y: 140 },
    };
    mocks.beginGesture.mockResolvedValue(sceneWithRect({ selection }));
    const pending: Array<(scene: MockScene) => void> = [];
    mocks.updateGesture.mockImplementation(
      () => new Promise<MockScene>((resolve) => pending.push(resolve)),
    );
    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 200, 125);
    expect(previewTransform(group)).not.toContain("translate");
    await waitFor(() => expect(pending).toHaveLength(1));
    expect(previewTransform(group)).toBe("translate(10px)");
    await act(async () => pending.shift()?.(sceneWithRect({ selection })));
    pointer(viewport, "move", undefined, 175, 125);
    expect(previewTransform(group)).toBe("none");
    pointer(viewport, "move", undefined, 152, 125);
    expect(previewTransform(group)).toBe("translate(-8px)");
    pointer(viewport, "up", undefined, 152, 125);
    await waitFor(() => expect(previewTransform(group)).toBe(""));
  });

  it("拖动即时预览：场景回来前落点先按指针领先量位移，回来后校正，收尾后清掉", async () => {
    // 吸附开着时引擎会把元素吸到别的位置，预览不敢抢先（见后面「只跟引擎帧」的用例）；
    // 这里关掉吸附，看不受约束的拖动怎样打预览
    enableFreeMove();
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
    expect(previewTransform(group)).toBe("translate(40px)");
    // 手势帧的场景回来（已应用点追上指针）：预览校正为无位移
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    await waitFor(() => expect(previewTransform(group)).toBe("none"));

    fireEvent.pointerUp(viewport, { button: 0, clientX: 190, clientY: 125, pointerId: 7 });
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    await waitFor(() => expect(previewTransform(group)).toBe(""));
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
    const press = { button: 0, clientX: 240, clientY: 140, pointerId: 7 };
    fireEvent.pointerDown(plus, press);
    fireEvent.pointerCancel(plus, press);
    fireEvent.pointerUp(plus, press);
    fireEvent.pointerDown(plus, press);
    fireEvent.keyDown(window, { key: "Escape" });
    fireEvent.pointerUp(plus, press);
    fireEvent.pointerDown(plus, press);
    fireEvent.pointerUp(viewport, { ...press, clientX: 300 });
    fireEvent.pointerDown(plus, press);
    expect(mocks.connectedShapeInsert).not.toHaveBeenCalled();
    fireEvent.pointerUp(plus, press);
    expect(mocks.connectedShapeInsert).toHaveBeenCalledTimes(1);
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
    // 先点方向按钮，再点其他控件，以免悬浮态提前收起。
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

  it("双击悬空的线头：在线头上接一个新图形并直接开始输入；钉在图形上的线头不接", async () => {
    // 终点悬空（bound_ends [起点, 终点]）
    const dangling = await openEditorWith({
      items: [connectorItem()],
      selection: { ...selectionOfRect, ids: ["c1"], bound_ends: [true, false] },
    });
    const viewport = viewportOf(dangling.container);
    const end = dangling.container.querySelector('[data-endpoint="1"]') as Element;
    expect(end).toHaveAttribute("data-bound", "false");
    // 引擎接上以后选中的是新图形：场景换成选中「矩形」的那份
    mocks.connectedShapeInsert.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect })),
    );
    pointer(viewport, "down", end, 100, 200);
    pointer(viewport, "up", undefined, 100, 200);
    fireEvent.doubleClick(viewport, { clientX: 100, clientY: 200 });
    await waitFor(() =>
      expect(mocks.connectedShapeInsert).toHaveBeenCalledWith(
        expect.objectContaining({ source: "c1", port: 1, free_end: true }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument(),
    );
    expect(mocks.insertText).not.toHaveBeenCalled();
    dangling.unmount();

    // 线头钉在图形上：双击只是手快，什么都不发生
    mocks.connectedShapeInsert.mockClear();
    const bound = await openEditorWith({
      items: [connectorItem()],
      selection: { ...selectionOfRect, ids: ["c1"], bound_ends: [false, true] },
    });
    const boundEnd = bound.container.querySelector('[data-endpoint="1"]') as Element;
    expect(boundEnd).toHaveAttribute("data-bound", "true");
    pointer(viewportOf(bound.container), "down", boundEnd, 100, 200);
    pointer(viewportOf(bound.container), "up", undefined, 100, 200);
    fireEvent.doubleClick(viewportOf(bound.container), { clientX: 100, clientY: 200 });
    expect(mocks.connectedShapeInsert).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("拖动中按 Esc：取消手势（文档回到拖动前），选择集保留，迟到的抬起不再收尾", async () => {
    enableFreeMove();
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);

    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(previewTransform(group)).toBe("translate(40px)");
    await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(mocks.cancelGesture).toHaveBeenCalledWith(1));
    expect(mocks.endGesture).not.toHaveBeenCalled();
    expect(mocks.setSelection).not.toHaveBeenCalled();
    await waitFor(() => expect(previewTransform(group)).toBe(""));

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
    await waitFor(() => expect(previewTransform(group)).toBe(""));
  });

  it("手势结束后才回来的手势帧作废：不会把「拖动中」的状态和预览位移带回来", async () => {
    enableFreeMove();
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
    expect(previewTransform(group)).toBe("translate(40px)");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    expect(previewTransform(group)).toBe("translate(40px)");
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());

    // 迟到的手势帧现在才回来
    await act(async () => {
      finishFrame(sceneWithRect({ selection: selectionOfRect }));
    });
    await settle();
    await waitFor(() => expect(previewTransform(group)).toBe(""));
    // 也不算「还在手势中」：Esc 走的是取消选择
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.cancelGesture).not.toHaveBeenCalled();
    expect(mocks.setSelection).toHaveBeenCalledWith({ ids: [], zoom: 1 });
  });

  it("手势进行中按 Tab 不轮换形状：拖动结束后再按才换（拖动中换形会拿旧快照盖掉手势）", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(container).item as SVGGElement;
    const viewport = viewportOf(container);
    const replaceShapeCalls = () =>
      mocks.arrangeElements.mock.calls.map(
        (call: unknown[]) => (call[0] as { action: { kind: string } }).action,
      ).filter((action) => action.kind === "replace_shape");

    // 拖起来了：手势在引擎里开着（已 begin、还没 end）
    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    await waitFor(() => expect(mocks.beginGesture).toHaveBeenCalled());
    expect(mocks.endGesture).not.toHaveBeenCalled();
    fireEvent.keyDown(window, { key: "Tab" });
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    await settle();
    expect(replaceShapeCalls()).toHaveLength(0);
    expect(mocks.endGesture).not.toHaveBeenCalled();

    // 松开、手势结束：Tab 照常在自己的符号分类里轮换（矩形 → 圆角矩形；Shift + Tab 反向绕到圆柱）
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    await settle();
    fireEvent.keyDown(window, { key: "Tab" });
    fireEvent.keyDown(window, { key: "Tab", shiftKey: true });
    expect(replaceShapeCalls()).toEqual([
      { kind: "replace_shape", shape: "rounded_rectangle", stencil: null },
      { kind: "replace_shape", shape: "cylinder", stencil: null },
    ]);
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
    const vector = await screen.findByRole("dialog", { name: "添加矢量文本" });
    expect(within(vector).getByRole("textbox", { name: "添加文本" })).toHaveFocus();
    expect(mocks.insertText).not.toHaveBeenCalled();
    fireEvent.click(within(vector).getByRole("button", { name: "取消" }));
    expect(vector).not.toBeInTheDocument();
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

  it("样式面板：填充 / 线条 / 阴影三个页签，各自改选中元素的样式（取值后不收起）", async () => {
    await openEditorWith({ selection: selectionOfRect });
    fireEvent.click(screen.getByRole("button", { name: "样式" }));

    // 填充页签：标准颜色里取色
    fireEvent.click(await screen.findByRole("button", { name: "颜色" }));
    fireEvent.click(
      within(screen.getByRole("group", { name: "标准颜色" })).getByRole("button", {
        name: "#0070c0",
      }),
    );
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#0070c0", opacity: 1, gradient: null },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      zoom: 1,
    });
    expect(screen.getByRole("tab", { name: "填充" })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(screen.getByRole("tab", { name: "线条" }));
    expect(screen.getByRole("tab", { name: "线条" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "2 pt" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ stroke: { color: null, width: 2, dash: null } }),
    );

    fireEvent.click(screen.getByRole("tab", { name: "阴影" }));
    fireEvent.click(screen.getByRole("button", { name: "右下阴影" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: {
        kind: "set",
        color: "#000000",
        opacity: 0.3,
        blur: 6,
        offset_x: 3,
        offset_y: 3,
      },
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

  it("首次加载字体时可输入，关掉再开复用请求，加载完继续过滤", async () => {
    let finish!: (names: string[]) => void;
    mocks.fontFamilies.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    await openEditorWith({ selection: selectionOfRect });
    const trigger = screen.getByRole("button", { name: "字体" });
    fireEvent.click(trigger);
    expect(screen.getByRole("listbox")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("正在读取本机字体…")).toBeVisible();
    const input = () => screen.getByRole("textbox", { name: "搜索字体" });
    fireEvent.change(input(), { target: { value: "HEL" } });
    expect(screen.queryByText(/没有找到与/)).toBeNull();
    fireEvent.keyDown(input(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    fireEvent.click(trigger);
    fireEvent.change(input(), { target: { value: "HEL" } });
    expect(mocks.fontFamilies).toHaveBeenCalledTimes(1);
    await act(async () => finish(["Arial", "Helvetica"]));
    expect(screen.getByRole("listbox")).toHaveAttribute("aria-busy", "false");
    expect(screen.getByRole("option", { name: "Helvetica" })).toBeVisible();
    expect(screen.queryByRole("option", { name: "Arial" })).toBeNull();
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

    // 项目符号或编号是一个分体按钮：主体在「默认项目符号」与「不成列表」之间切换
    const bullets = screen.getByRole("button", { name: "项目符号或编号" });
    expect(bullets).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(bullets);
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        style: expect.objectContaining({ list: "bullet", list_format: "dot" }),
      }),
    );

    // 箭头点开样式下拉：选一种编号样式
    fireEvent.click(screen.getByRole("button", { name: "项目符号或编号选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: /^1\) 2\) 3/ }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({
        style: expect.objectContaining({ list: "decimal", list_format: "decimal_paren" }),
      }),
    );

    fireEvent.click(screen.getByRole("button", { name: "字体颜色：更多选项" }));
    fireEvent.click(await screen.findByRole("button", { name: "#c0392b" }));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ style: expect.objectContaining({ color: "#c0392b" }) }),
    );
    // 取色后菜单收起
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("上下标需要选区，高光还可预设给新文本", async () => {
    const empty = await openEditorWith({ selection: null });
    expect(screen.getByRole("button", { name: "上标" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "下标" })).toBeDisabled();
    const highlight = screen.getByRole("button", { name: "文本高光颜色" });
    expect(highlight).toBeEnabled();
    fireEvent.click(highlight);
    expect(mocks.setTextStyleOf).not.toHaveBeenCalled();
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
    fireEvent.click(screen.getByRole("button", { name: "文本高光颜色：更多选项" }));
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
    fireEvent.click(screen.getByRole("button", { name: "文本高光颜色：更多选项" }));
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

    fireEvent.click(screen.getByRole("button", { name: "阴影：更多选项" }));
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

    // 画布：滤镜定义在 defs 里，图形副本包在挂了滤镜的外层组里（投影方向不随图形旋转）
    const { item, svg } = canvasNodes(container);
    await waitFor(() => expect(svg.querySelector("filter[id='canvas-shadow-e1']")).not.toBeNull());
    expect(svg.querySelector("#canvas-shadow-e1 feGaussianBlur")).toHaveAttribute(
      "stdDeviation",
      "9",
    );
    expect(item.querySelector("g[filter] path")).toHaveAttribute("fill-opacity", "0.3");
    const group = item.querySelector("g[filter]");
    expect(group).toHaveAttribute("filter", "url(#canvas-shadow-e1)");
    expect(group?.querySelector("path")).toBeInTheDocument();
    // 投影不截获手势，原图保持独立，避免重复乘入填充透明度。
    expect(group).toHaveAttribute("pointer-events", "none");
    expect(item.querySelector(":scope > path")).toBeInTheDocument();

    // 再开菜单：「大阴影」是当前值；去掉阴影后滤镜也没了
    fireEvent.click(screen.getByRole("button", { name: "阴影：更多选项" }));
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
    expect(width).toHaveValue("42.33");
    fireEvent.change(screen.getByRole("combobox", { name: "单位" }), { target: { value: "pt" } });
    expect(width).toHaveValue("120");
    expect(height).toHaveValue("80");

    fireEvent.focus(width);
    fireEvent.change(width, { target: { value: "200" } });
    fireEvent.keyDown(width, { key: "Enter" });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      // 只改了宽：只下发宽度（不锁定纵横比时高度不动）
      action: { kind: "set_size", keep_ratio: false, width: 200 },
      zoom: 1,
      transform_target: defaultFrame,
    });

    fireEvent.focus(height);
    fireEvent.change(height, { target: { value: "0" } });
    fireEvent.blur(height);
    // 收到下限 1
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "set_size", keep_ratio: false, height: 1 },
      zoom: 1,
      transform_target: defaultFrame,
    });
  });

  it("设计选项卡的主题画廊套用主题，并标出当前主题", async () => {
    const themes = [
      {
        id: "default",
        fills: ["#ffffff"],
        line: "#191919",
        text: "#191919",
        connector: "#191919",
        colors: [],
        schemes: [],
      },
      {
        id: "business",
        fills: ["#e8f1fd", "#4892ff"],
        line: "#0b5ed7",
        text: "#1f2d3d",
        connector: "#4892ff",
        colors: [],
        schemes: [],
      },
    ];
    mocks.themeCatalog.mockImplementation(() => Promise.resolve(themes));
    // 套用哪套主题，场景摘要里就记哪套（高亮读文档摘要；替身按零参函数推断入参，按真实入参改写）
    const echo = ((req: { theme: string }) =>
      Promise.resolve(
        sceneWithRect({
          doc: { ...sceneWithRect().doc, theme: { id: req.theme, scheme: 0 } },
          page: { ...sceneWithRect().page, background: "#f4f8ff" },
        }),
      )) as unknown as Parameters<typeof mocks.applyTheme.mockImplementation>[0];
    mocks.applyTheme.mockImplementation(echo);
    await openEditor();
    await waitFor(() => expect(mocks.themeCatalog).toHaveBeenCalled());

    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    const ribbon = within(screen.getByRole("tabpanel"));
    const card = ribbon.getByRole("button", { name: "商务蓝" });
    expect(card).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(card);
    expect(mocks.applyTheme).toHaveBeenLastCalledWith({ theme: "business", zoom: 1 });
    await waitFor(() => expect(card).toHaveAttribute("aria-pressed", "true"));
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
  /** 自动扩展页隐藏边距并关掉粘附，测试无需等待边界的自由移动。 */
  const enableFreeMove = () => {
    window.localStorage.setItem("editor.view", JSON.stringify({ snap: false, margins: false }));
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
        if (element.getAttribute("data-canvas") === "page") {
          const { x, y } = paperOrigin(element);
          return rect(x, y, 0, 0);
        }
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

  it("打字即编辑：唯一选中时直接敲字进入编辑、敲的那一下替换原文；空格不进编辑", async () => {
    await openEditorWith({ selection: selectionOfRect });
    // 空格是平移，不进编辑
    expect(fireEvent.keyDown(window, { key: " " })).toBe(true);
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    // 敲一个字母：进入编辑，内容就是那个字母（不是全选原文）
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(false);
    const editor = screen.getByRole("textbox", { name: "文字编辑" });
    expect(editor).toHaveTextContent("a");
    fireEvent.keyDown(editor, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    // 带修饰键的不算（⌘A 是全选）
    fireEvent.keyDown(window, { key: "a", metaKey: true });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("打字即编辑：Esc 退出后按回车再进入，编辑框是原文——上次敲的字不残留", async () => {
    await openEditorWith({
      items: [{ ...sceneWithRect().items[0], raw_text: "矩形原文" }],
      selection: selectionOfRect,
    });
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(false);
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toHaveTextContent("a");
    fireEvent.keyDown(screen.getByRole("textbox", { name: "文字编辑" }), { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    // 回车进入是「全选原文」那种：内容是原文，不是上次敲的 a
    expect(fireEvent.keyDown(window, { key: "Enter" })).toBe(false);
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toHaveTextContent("矩形原文");
  });

  it("打字即编辑：被编辑的元素从场景里没了（外部改图的回包），编辑态连预填的那个字一起收掉", async () => {
    const base = sceneWithRect();
    const first = { ...base.items[0], raw_text: "第一个的原文" };
    const second = { ...base.items[0], id: "e2", x: 300, raw_text: "第二个的原文" };
    await openEditorWith({ items: [first, second], selection: selectionOfRect });
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(false);
    const editor = screen.getByRole("textbox", { name: "文字编辑" });
    expect(editor).toHaveTextContent("a");
    // 聚焦的元素被卸掉时浏览器不触发 blur（jsdom 会）：拦下这一次，编辑框消失就只是消失——
    // 不然失焦提交会顺手结束编辑态，把要钉的这个缺口盖住
    editor.addEventListener("blur", (event) => event.stopPropagation());
    // 外部改图（这里借撤销的回包）：新场景里已经没有 e1，选中的换成了 e2——画布不再画编辑框
    mocks.undoScene.mockResolvedValue(
      sceneWithRect({ items: [second], selection: { ...selectionOfRect, ids: ["e2"] } }),
    );
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument(),
    );
    expect(mocks.commitElementText).not.toHaveBeenCalled();
    // 对 e2 按回车进入编辑：内容是 e2 的原文，不是上次敲给 e1 的 a（那样一失焦提交就把原文盖掉了）
    expect(fireEvent.keyDown(window, { key: "Enter" })).toBe(false);
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toHaveTextContent("第二个的原文");
  });

  it("打字即编辑：被编辑的元素从场景里没了又回来（外部改图的中途），编辑态已经结束——不带着敲的字重新冒出来", async () => {
    const base = sceneWithRect();
    const items = [{ ...base.items[0], raw_text: "矩形原文" }];
    await openEditorWith({ items, selection: selectionOfRect });
    expect(fireEvent.keyDown(window, { key: "a" })).toBe(false);
    const editor = screen.getByRole("textbox", { name: "文字编辑" });
    expect(editor).toHaveTextContent("a");
    // 聚焦的元素被卸掉时浏览器不触发 blur（jsdom 会）：拦下这一次，编辑框消失就只是消失
    editor.addEventListener("blur", (event) => event.stopPropagation());
    // 外部改图（这里借两次撤销的回包）：这一帧的图里还没有 e1，画布不再画编辑框
    mocks.undoScene.mockResolvedValue(sceneWithRect({ items: [], selection: null }));
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() =>
      expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument(),
    );
    // 下一帧 e1 回来了（还是选中的）：编辑态已经结束，编辑框不自己复活
    mocks.undoScene.mockResolvedValue(sceneWithRect({ items, selection: selectionOfRect }));
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    await waitFor(() => expect(mocks.undoScene).toHaveBeenCalledTimes(2));
    await settle();
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
    // 再按回车才进编辑，内容是原文
    expect(fireEvent.keyDown(window, { key: "Enter" })).toBe(false);
    expect(screen.getByRole("textbox", { name: "文字编辑" })).toHaveTextContent("矩形原文");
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
          kind: { kind: "move", target: defaultFrame },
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
        kind: { kind: "move", target: defaultFrame },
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
        kind: { kind: "resize", handle: "se", target: defaultFrame },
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
        kind: { kind: "move", target: defaultFrame },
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
    enableFreeMove();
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
    expect(previewTransform(group)).not.toContain("translate");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    await waitFor(() => expect(previewTransform(group)).not.toContain("translate"));
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    snapped.unmount();

    // 按住 Shift 锁轴：同理
    const locked = await openEditorWith({ selection: selectionOfRect });
    group = canvasNodes(locked.container).item as SVGGElement;
    viewport = viewportOf(locked.container);
    pointer(viewport, "down", group, 150, 125, { shiftKey: true });
    pointer(viewport, "move", undefined, 190, 125, { shiftKey: true });
    expect(previewTransform(group)).not.toContain("translate");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalled());
    await waitFor(() => expect(previewTransform(group)).not.toContain("translate"));
    locked.unmount();

    // 关掉吸附、不按 Shift：没有约束了，预览照常按指针领先量位移
    enableFreeMove();
    const free = await openEditorWith({ selection: selectionOfRect });
    group = canvasNodes(free.container).item as SVGGElement;
    viewport = viewportOf(free.container);
    pointer(viewport, "down", group, 150, 125);
    pointer(viewport, "move", undefined, 190, 125);
    expect(previewTransform(group)).toBe("translate(40px)");
  });

  it("拖动中途按住 Shift：立即撤掉预览；松开后要等不受约束的引擎帧回来才恢复预览", async () => {
    enableFreeMove();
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
    expect(previewTransform(group)).toBe("translate(40px)");
    // 开拖的往返结束后第一帧才发出去：等它挂上再放回来
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalledTimes(1));
    await releaseFrame();
    expect(previewTransform(group)).toBe("none");

    // 按住 Shift 斜着拖：锁轴后的落点本地推不出来，不打预览
    pointer(viewport, "move", undefined, 230, 165, { shiftKey: true });
    expect(previewTransform(group)).toBe("none");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalledTimes(2));
    await releaseFrame();
    expect(previewTransform(group)).toBe("none");

    // 松开 Shift：画面上是锁轴帧的位置，不是「自由拖动」的起点——仍不预览
    pointer(viewport, "move", undefined, 250, 165);
    expect(previewTransform(group)).toBe("none");
    await waitFor(() => expect(mocks.updateGesture).toHaveBeenCalledTimes(3));
    // 不受约束的帧回来：之后才接着按领先量预览
    await releaseFrame();
    pointer(viewport, "move", undefined, 270, 165);
    expect(previewTransform(group)).toBe("translate(20px)");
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

  it("「参考线」只管画不画对齐线、「粘附」（画布右键菜单里）只管吸不吸附——默认都开着，各记在本地", async () => {
    const first = await openEditorWith({ selection: selectionOfRect });
    const group = canvasNodes(first.container).item as SVGGElement;
    const viewport = viewportOf(first.container);
    const drag = () => {
      pointer(viewport, "down", group, 150, 125);
      pointer(viewport, "move", undefined, 190, 125);
    };
    const endings = () => mocks.endGesture.mock.calls.length;
    const frames = () => mocks.updateGesture.mock.calls.length;

    // 开着：帧里不带 snap（缺省就是吸附）
    const before = endings();
    drag();
    await waitFor(() => expect(frames()).toBeGreaterThan(0));
    expect(lastFrame()).toEqual({ x: 190, y: 125, zoom: 1, shift: false });
    expect(lastFrame()).not.toHaveProperty("snap");
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(endings()).toBe(before + 1));

    // 关掉「参考线」：只是不再画对齐线，手势帧照旧吸附（不再带 snap: false）
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    const toggle = screen.getByRole("checkbox", { name: "参考线" });
    expect(toggle).toHaveAttribute("aria-checked", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-checked", "false");
    const drawn = frames();
    drag();
    await waitFor(() => expect(frames()).toBeGreaterThan(drawn));
    expect(lastFrame()).toEqual({ x: 190, y: 125, zoom: 1, shift: false });
    expect(lastFrame()).not.toHaveProperty("snap");
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(endings()).toBe(before + 2));
    expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
      guides: false,
    });

    // 关掉「粘附」（画布空白处的右键菜单里）：帧里带 snap: false
    const selected = () => Promise.resolve(sceneWithRect({ selection: selectionOfRect }));
    // 空白处右键先拾取：什么也没点中，选择集清空
    mocks.pickAt.mockImplementation(() => Promise.resolve(sceneWithRect()));
    pointer(viewport, "down", canvasNodes(first.container).svg, 60, 60, {
      button: 2,
      buttons: 2,
    });
    fireEvent.contextMenu(viewport, { clientX: 60, clientY: 60 });
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "粘附" }));
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
      snap: false,
    });
    // 空白处右键已经清空了选择：先重新选中，再拖
    mocks.pickAt.mockImplementation(selected);
    pointer(viewport, "down", group, 160, 140);
    await settle();
    pointer(viewport, "up", undefined, 160, 140);
    await settle();
    drag();
    await waitFor(() =>
      expect(lastFrame()).toEqual({ x: 190, y: 125, zoom: 1, shift: false, snap: false }),
    );
    pointer(viewport, "up", undefined, 190, 125);
    await waitFor(() => expect(endings()).toBe(before + 3));
    // 记在本地
    expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
      guides: false,
      snap: false,
    });
    first.unmount();

    // 下次打开还是关着：参考线的开关是关的，手势帧仍带 snap: false
    const again = await openEditorWith({ selection: selectionOfRect });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    expect(screen.getByRole("checkbox", { name: "参考线" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    const againViewport = viewportOf(again.container);
    pointer(againViewport, "down", canvasNodes(again.container).item, 150, 125);
    pointer(againViewport, "move", undefined, 190, 125);
    await waitFor(() =>
      expect(lastFrame()).toEqual({ x: 190, y: 125, zoom: 1, shift: false, snap: false }),
    );
    pointer(againViewport, "up", undefined, 190, 125);
  });

  it("拖到视口边缘自动平移：指针停在边缘带里视口持续平移、越靠边越快，手势帧按新的页面坐标补发", async () => {
    const stage = mockViewport(1000, 700);
    try {
      const { container } = await openEditorWith({ selection: selectionOfRect });
      const { item } = canvasNodes(container);
      const viewport = viewportOf(container);
      const page = container.querySelector("svg[data-canvas='page']") as SVGSVGElement;
      // 打开时按实际大小居中
      const zoom = ACTUAL_SIZE;
      await waitFor(() =>
        expect(parseFloat(page.getAttribute("width") ?? "0") / PAGE.width).toBeCloseTo(zoom, 6),
      );
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const left = () => paperOrigin(page).x;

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
      const zoom = ACTUAL_SIZE;
      await waitFor(() =>
        expect(parseFloat(page.getAttribute("width") ?? "0") / PAGE.width).toBeCloseTo(zoom, 6),
      );
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const left = () => paperOrigin(page).x;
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
      const zoom = ACTUAL_SIZE;
      await waitFor(() =>
        expect(parseFloat(page.getAttribute("width") ?? "0") / PAGE.width).toBeCloseTo(zoom, 6),
      );
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const left = () => paperOrigin(page).x;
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

  it.each([0, 45, 90])("悬浮箭头复用形状的局部坐标变换（%i°）", async (rotation) => {
    const base = sceneWithRect();
    const { container } = await openEditorWith({ items: [{ ...base.items[0], rotation }] });
    fireEvent.pointerOver(canvasNodes(container).item);
    await waitFor(() => expect(container.querySelectorAll("[data-quick-add]")).toHaveLength(4));
    expect(container.querySelector("[data-quick-ring]")).toHaveAttribute(
      "transform",
      "translate(100 100)" + (rotation ? ` rotate(${rotation} 60 40)` : ""),
    );
    const positions = Array.from(container.querySelectorAll("[data-quick-add] circle"), (c) => [
      Number(c.getAttribute("cx")),
      Number(c.getAttribute("cy")),
    ]);
    // 本例每文档点 1px，对应 75% 视图，方向按钮距边缘 30px。
    expect(positions).toEqual([
      [60, -30],
      [150, 40],
      [60, 110],
      [-30, 40],
    ]);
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
        kind: { kind: "move", target: defaultFrame },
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

// ---- left rail & library ----

describe("左栏与符号库", () => {
  /** 返回场景的命令（重置替身时逐个补上默认实现）。 */
  const SCENE_MOCKS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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

  /** 新建文档并等场景到位（撤销按钮可用）。 */
  async function openEditor() {
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  /** 以给定场景打开编辑器：新建与其后的每条命令都回这份场景。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_MOCKS) {
      mocks[name].mockImplementation(scene);
    }
    return openEditor();
  }

  /** 符号库面板（左栏停在「符号」时才有）。 */
  const pane = () => screen.getByRole("complementary", { name: "符号" });

  /** 拖放用的 dataTransfer 替身：jsdom 没有实现，按真实接口给最小的一份。 */
  function fakeTransfer(payload?: { symbol: string; stencil: string | null }) {
    const store = new Map<string, string>();
    if (payload) store.set("application/x-edraw-symbol", JSON.stringify(payload));
    return {
      types: [...store.keys()],
      effectAllowed: "none",
      dropEffect: "none",
      setData: vi.fn((type: string, data: string) => void store.set(type, data)),
      getData: vi.fn((type: string) => store.get(type) ?? ""),
    };
  }

  /** 发一个带 dataTransfer 的拖放事件（jsdom 没有 DragEvent，手工挂上这几个属性）。 */
  function drag(
    type: "dragstart" | "dragover" | "drop",
    node: Element,
    init: { dataTransfer: ReturnType<typeof fakeTransfer>; clientX: number; clientY: number },
    mods: { altKey?: boolean; shiftKey?: boolean } = {},
  ) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", { value: init.dataTransfer });
    Object.defineProperty(event, "clientX", { value: init.clientX });
    Object.defineProperty(event, "clientY", { value: init.clientY });
    for (const [key, value] of Object.entries(mods)) Object.defineProperty(event, key, { value });
    return fireEvent(node, event);
  }

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("library.categories");
    window.localStorage.removeItem("editor.view");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_MOCKS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve(symbolGroups));
  });

  it("左栏：切换素材分栏并回到符号；底部齿轮打开「选项」", async () => {
    await openEditor();
    const rail = screen.getByRole("navigation", { name: "左侧工具栏" });
    for (const name of ["模板", "图片", "图标", "贴纸", "图表", "组件"]) {
      const item = within(rail).getByRole("button", { name });
      expect(item).toBeEnabled();
      fireEvent.click(item);
      expect(item).toHaveAttribute("aria-pressed", "true");
      expect(screen.getByRole("complementary", { name })).toBeInTheDocument();
    }
    fireEvent.click(within(rail).getByRole("button", { name: "符号" }));
    expect(within(rail).getByRole("button", { name: "符号" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(pane()).toBeInTheDocument();
    expect(screen.queryByRole("complementary", { name: "图片" })).not.toBeInTheDocument();

    fireEvent.click(within(rail).getByRole("button", { name: "选项" }));
    expect(screen.getByRole("dialog", { name: "选项" })).toBeInTheDocument();
  });

  it("「文字」分栏：点一条预置样式，插入带这份样式的文本框（样式随插入一起发，不另发一条命令）", async () => {
    await openEditor();
    const rail = screen.getByRole("navigation", { name: "左侧工具栏" });
    fireEvent.click(within(rail).getByRole("button", { name: "文字" }));
    const text = screen.getByRole("complementary", { name: "文字" });
    expect(within(rail).getByRole("button", { name: "文字" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.queryByRole("complementary", { name: "符号" })).not.toBeInTheDocument();
    // 七条预置，各按自己的样式预览：标题最大、加粗、居中；引注最小、斜体
    expect(within(text).getByRole("button", { name: "标题" }).querySelector("span")).toHaveClass(
      "text-2xl",
      "font-bold",
      "text-center",
    );
    fireEvent.click(within(text).getByRole("button", { name: "文字设计" }));
    expect(within(text).getByRole("button", { name: "引注" }).querySelector("span")).toHaveClass(
      "text-xs",
      "italic",
    );
    for (const name of ["小标题", "小小标题", "正文", "强调", "说明"]) {
      expect(within(text).getByRole("button", { name })).toBeInTheDocument();
    }

    fireEvent.click(within(text).getByRole("button", { name: "标题" }));
    // 画布没量出尺寸：落点是页面中心 (842−360)/2、(595−64)/2 取整
    expect(mocks.insertText).toHaveBeenLastCalledWith({
      x: 241,
      y: 266,
      width: 360,
      height: 64,
      zoom: 1,
      style: {
        font_family: null,
        font_size: 28,
        color: "#191919",
        bold: true,
        italic: null,
        underline: null,
        align: "center",
        v_align: null,
        line_height: 1.2,
        list: null,
        script: null,
        highlight: null,
      },
    });
    // 样式不是插入后再改一次
    expect(mocks.setTextStyleOf).not.toHaveBeenCalled();

    // 「强调」是另一种样式：品牌蓝、左对齐
    fireEvent.click(within(text).getByRole("button", { name: "强调" }));
    // 替身按零参函数推断入参，这里按真实命令的入参形状取最近一次调用
    const request = mocks.insertText.mock.lastCall as unknown as
      [{ style: Record<string, unknown>; width: number; height: number }] | undefined;
    expect(request?.[0].style).toMatchObject({
      font_size: 14,
      bold: true,
      color: "#017fff",
      align: "left",
    });
    expect(request?.[0]).toMatchObject({ width: 240, height: 60 });

    // 点回「符号」：符号库面板回来
    fireEvent.click(within(rail).getByRole("button", { name: "符号" }));
    expect(pane()).toBeInTheDocument();
  });

  it("从符号库拖符号到画布：落点就是符号的中心，请求里 within 为 null；不是符号的拖放不接", async () => {
    // jsdom 没有布局：把画布的尺寸报成 1000×700，页面在视口里的位置由我们自己报
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      const { container } = await openEditor();
      const tile = within(pane()).getByRole("button", { name: "矩形" });
      expect(tile).toHaveAttribute("draggable");
      // 拖动开始：载荷写进自定类型
      const started = fakeTransfer();
      drag("dragstart", tile, { dataTransfer: started, clientX: 0, clientY: 0 });
      expect(started.setData).toHaveBeenCalledWith(
        "application/x-edraw-symbol",
        JSON.stringify({ symbol: "rectangle", stencil: null }),
      );
      expect(started.effectAllowed).toBe("copy");

      // 页面画在视口的 (100, 50) 处；按实际大小显示
      const zoom = ACTUAL_SIZE;
      const page = container.querySelector("svg[data-canvas='page']") as SVGElement;
      page.getBoundingClientRect = () =>
        ({ left: 100, top: 50, width: 842 * zoom, height: 595 * zoom }) as DOMRect;
      const viewport = container.querySelector("[data-canvas-viewport]") as HTMLElement;

      // 在视口的 (500, 400) 松开：换算成页面坐标，120×80 的矩形中心落在那里
      const transfer = fakeTransfer({ symbol: "rectangle", stencil: null });
      const allowed = drag("drop", viewport, {
        dataTransfer: transfer,
        clientX: 500,
        clientY: 400,
      });
      expect(allowed).toBe(false); // 默认行为被拦下（浏览器不会自己去打开这个「文件」）
      const request = (
        mocks.insertShape.mock.lastCall as unknown as
          [{ x: number; y: number; within: unknown; [key: string]: unknown }] | undefined
      )?.[0];
      expect(request).toMatchObject({
        shape: "rectangle",
        stencil: null,
        width: 120,
        height: 80,
        zoom,
        // 不限定找空位的范围
        within: null,
      });
      expect(request?.x).toBe(Math.round((500 - 100) / zoom - 60));
      expect(request?.y).toBe(Math.round((400 - 50) / zoom - 40));
      // 落线插入：请求带着 onto，松开处是不是压着连接线由引擎判断
      expect(request?.onto).toBe(true);

      // 拖经画布：是符号才拦（否则浏览器不触发 drop）；别的拖放原样放行
      const over = drag("dragover", viewport, {
        dataTransfer: transfer,
        clientX: 500,
        clientY: 400,
      });
      expect(over).toBe(false);
      expect(transfer.dropEffect).toBe("copy");
      const foreign = fakeTransfer();
      expect(
        drag("dragover", viewport, { dataTransfer: foreign, clientX: 500, clientY: 400 }),
      ).toBe(true);
      drag("drop", viewport, { dataTransfer: foreign, clientX: 500, clientY: 400 });
      drag("drop", viewport, { dataTransfer: fakeTransfer(), clientX: 10, clientY: 10 });
      expect(mocks.insertShape).toHaveBeenCalledTimes(1);
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("拖符号压在连接线上：预览报出会接进哪条线并把它描粗；按住 Alt / Shift 松开不接", async () => {
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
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
      const { container } = await openEditorWith({ items: [connector] });
      const page = container.querySelector("svg[data-canvas='page']") as SVGElement;
      page.getBoundingClientRect = () => ({ left: 0, top: 0, width: 842, height: 595 }) as DOMRect;
      const viewport = container.querySelector("[data-canvas-viewport]") as HTMLElement;
      const transfer = fakeTransfer({ symbol: "rectangle", stencil: null });
      // 拖动开始：载荷已经能读出来（画布在 dragstart 上记下拖的是哪个符号）
      drag("dragstart", within(pane()).getByRole("button", { name: "矩形" }), {
        dataTransfer: transfer,
        clientX: 0,
        clientY: 0,
      });
      // 拖经线上：引擎的预览说「会接进 c1」，画布把那条线描粗
      mocks.structurePreview.mockImplementation(() =>
        Promise.resolve({ boxes: [], lines: [], outlines: [], split: "c1" }),
      );
      drag("dragover", viewport, { dataTransfer: transfer, clientX: 100, clientY: 150 });
      await waitFor(() =>
        expect(container.querySelector('[data-split-target="c1"]')).toBeInTheDocument(),
      );
      expect(mocks.structurePreview.mock.lastCall?.[0].request).toMatchObject({ onto: true });
      // 替身按零参函数推断入参，这里按真实命令的入参形状取最近一次调用
      const lastInsert = () =>
        (mocks.insertShape.mock.lastCall as unknown as [Record<string, unknown>] | undefined)?.[0];
      // 松开：请求带 onto
      drag("drop", viewport, { dataTransfer: transfer, clientX: 100, clientY: 150 });
      expect(lastInsert()).toMatchObject({ onto: true });

      // 按住 Alt 拖经、松开：预览不问接进哪条线（请求不带 onto），插入也不带
      mocks.structurePreview.mockClear();
      mocks.insertShape.mockClear();
      // 上一次拖放在 drop 时已经收尾：重新开始一次拖动
      drag("dragstart", within(pane()).getByRole("button", { name: "矩形" }), {
        dataTransfer: transfer,
        clientX: 0,
        clientY: 0,
      });
      drag(
        "dragover",
        viewport,
        { dataTransfer: transfer, clientX: 120, clientY: 150 },
        { altKey: true },
      );
      await waitFor(() => expect(mocks.structurePreview).toHaveBeenCalled());
      expect(mocks.structurePreview.mock.lastCall?.[0].request).not.toHaveProperty("onto");
      drag(
        "drop",
        viewport,
        { dataTransfer: transfer, clientX: 120, clientY: 150 },
        { altKey: true },
      );
      expect(lastInsert()).not.toHaveProperty("onto");
      drag(
        "drop",
        viewport,
        { dataTransfer: transfer, clientX: 120, clientY: 150 },
        { shiftKey: true },
      );
      expect(lastInsert()).not.toHaveProperty("onto");
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("拖符号包里的符号：形状给替身矩形，引用靠包里的标识", async () => {
    const pack: SymbolGroup = {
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
    };
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve([pack]));
    const { container } = await openEditor();
    const viewport = container.querySelector("[data-canvas-viewport]") as HTMLElement;
    // jsdom 里页面报的位置是 0、缩放是 100%：视口 (300, 200) 就是页面 (300, 200)
    drag("drop", viewport, {
      dataTransfer: fakeTransfer({ symbol: "demo/hex", stencil: "demo/hex" }),
      clientX: 300,
      clientY: 200,
    });
    expect(mocks.insertShape).toHaveBeenLastCalledWith({
      shape: "rectangle",
      stencil: "demo/hex",
      onto: true,
      x: 250,
      y: 160,
      width: 100,
      height: 80,
      zoom: 1,
      within: null,
    });
  });

  it("符号搜索在全部目录里找：移出面板的分类也能搜到；没有结果时说「没有匹配的符号」", async () => {
    // 上次在目录对话框里把「流程图」移出去了
    window.localStorage.setItem(
      "library.categories",
      JSON.stringify({ added: ["basic"], seen: ["basic", "flowchart"] }),
    );
    await openEditor();
    expect(within(pane()).queryByText("流程图")).not.toBeInTheDocument();
    const search = within(pane()).getByRole("searchbox", { name: "搜索符号" });

    fireEvent.change(search, { target: { value: "判断" } });
    expect(within(pane()).getByRole("button", { name: "判断" })).toBeInTheDocument();
    // 命中的分类临时显示，头上的计数是命中的个数
    expect(within(pane()).getByText("流程图").closest("section")).toHaveTextContent("1");

    fireEvent.change(search, { target: { value: "没有这个符号" } });
    expect(within(pane()).getByText("没有匹配的符号")).toBeInTheDocument();
    expect(within(pane()).queryByText("没有匹配的符号库")).not.toBeInTheDocument();

    // 清空搜索：移出去的分类又藏起来
    fireEvent.change(search, { target: { value: "" } });
    expect(within(pane()).queryByText("流程图")).not.toBeInTheDocument();
    expect(within(pane()).getByText("基本形状").closest("section")).toHaveTextContent("3");
  });

  it("「管理」下拉含新建库 / 添加符号库 / 导入符号 / 收起全部 / 展开全部；Esc 只收菜单", async () => {
    const { container } = await openEditorWith({ selection: selectionOfRect });
    const input = container.querySelector<HTMLInputElement>('input[type="file"]');
    if (!input) throw new Error("符号库面板应有选文件的输入框");
    const openPicker = vi.spyOn(input, "click").mockImplementation(() => undefined);

    fireEvent.click(within(pane()).getByRole("button", { name: "管理" }));
    const menu = await screen.findByRole("menu", { name: "管理" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["新建库", "添加符号库…", "导入符号…", "收起全部", "展开全部"]);
    // 上下键在各项间移动；Esc 只收菜单：不清空选中，焦点回到「管理」
    expect(document.activeElement).toHaveTextContent("新建库");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toHaveTextContent("添加符号库…");
    fireEvent.keyDown(menu, { key: "ArrowDown" });
    expect(document.activeElement).toHaveTextContent("导入符号…");
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(within(pane()).getByRole("button", { name: "管理" })).toHaveFocus();
    expect(mocks.setSelection).not.toHaveBeenCalled();

    // 收起全部 / 展开全部
    fireEvent.click(within(pane()).getByRole("button", { name: "管理" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "收起全部" }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(within(pane()).queryByRole("button", { name: "矩形" })).not.toBeInTheDocument();
    fireEvent.click(within(pane()).getByRole("button", { name: "展开全部" }));
    expect(within(pane()).getByRole("button", { name: "矩形" })).toBeInTheDocument();

    // 导入符号…：打开文件选择框
    fireEvent.click(within(pane()).getByRole("button", { name: "管理" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "导入符号…" }));
    expect(openPicker).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 添加符号库…：打开目录对话框；点外面收起菜单
    fireEvent.click(within(pane()).getByRole("button", { name: "管理" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "添加符号库…" }));
    expect(await screen.findByRole("dialog", { name: "添加符号库" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(within(pane()).getByRole("button", { name: "管理" }));
    await screen.findByRole("menu", { name: "管理" });
    fireEvent.pointerDown(screen.getByRole("heading", { name: "符号" }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("「更多符号」直接打开目录对话框", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    expect(await screen.findByRole("dialog", { name: "添加符号库" })).toBeInTheDocument();
  });

  it("库目录对话框：勾选先记在对话框里，取消丢弃、确定才生效；点左列的库切换右侧预览", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const dialog = await screen.findByRole("dialog", { name: "添加符号库" });
    expect(
      within(dialog).getByText("勾选符号库并点确定，即可在左侧面板添加图形"),
    ).toBeInTheDocument();
    // 两级树：「内置符号库」一组，组头的复选框全选；没有「已导入的符号库」这一组（没装过包）
    expect(within(dialog).getByRole("checkbox", { name: "内置符号库" })).toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "基本形状" })).toBeChecked();
    expect(
      within(dialog).queryByRole("checkbox", { name: "已导入的符号库" }),
    ).not.toBeInTheDocument();
    // 默认预览第一个库
    expect(
      within(dialog).getByRole("region", { name: "基本形状" }).querySelectorAll("svg"),
    ).toHaveLength(3);

    // 取消勾选「流程图」：只记在对话框里，面板这会儿还没变；组头变半选
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "流程图" }));
    expect(within(dialog).getByRole("checkbox", { name: "流程图" })).not.toBeChecked();
    expect(within(dialog).getByRole("checkbox", { name: "内置符号库" })).toBePartiallyChecked();
    expect(within(pane()).getByText("流程图")).toBeInTheDocument();
    // 点左列的「流程图」那一行（不碰复选框）：只是换成预览它
    fireEvent.click(within(dialog).getByRole("button", { name: "流程图" }));
    expect(
      within(dialog).getByRole("region", { name: "流程图" }).querySelectorAll("svg"),
    ).toHaveLength(1);
    expect(within(dialog).queryByRole("region", { name: "基本形状" })).not.toBeInTheDocument();

    // 取消：勾选丢弃，什么都没记
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(within(pane()).getByText("流程图")).toBeInTheDocument();
    expect(window.localStorage.getItem("library.categories")).toBeNull();

    // 再打开是重新来过（上次取消的不留痕）；这回点确定：生效并记在本地
    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const again = await screen.findByRole("dialog", { name: "添加符号库" });
    expect(within(again).getByRole("checkbox", { name: "流程图" })).toBeChecked();
    // 组头的复选框：点一下把整组勾掉，再点一下勾回来
    fireEvent.click(within(again).getByRole("checkbox", { name: "内置符号库" }));
    expect(within(again).getByRole("checkbox", { name: "基本形状" })).not.toBeChecked();
    fireEvent.click(within(again).getByRole("checkbox", { name: "内置符号库" }));
    fireEvent.click(within(again).getByRole("checkbox", { name: "流程图" }));
    fireEvent.click(within(again).getByRole("button", { name: "确定" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await waitFor(() => expect(within(pane()).queryByText("流程图")).not.toBeInTheDocument());
    expect(JSON.parse(window.localStorage.getItem("library.categories") ?? "null")).toEqual({
      added: ["basic"],
      seen: ["basic", "flowchart"],
    });

    // 搜索想要的符号库：按名字过滤；没有结果有空态
    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const third = await screen.findByRole("dialog", { name: "添加符号库" });
    const search = within(third).getByRole("searchbox", { name: "搜索想要的符号库" });
    fireEvent.change(search, { target: { value: "流程" } });
    expect(within(third).queryByRole("checkbox", { name: "基本形状" })).not.toBeInTheDocument();
    expect(within(third).getByRole("checkbox", { name: "流程图" })).toBeInTheDocument();
    fireEvent.change(search, { target: { value: "不存在的库" } });
    expect(within(third).getAllByText("没有匹配的符号库").length).toBeGreaterThan(0);
    expect(within(third).getByRole("button", { name: "取消" })).toBeInTheDocument();
  });

  it("「我的库」：分区头带计数，有符号时列出并可单击插入；库目录对话框里它自成一行", async () => {
    const mine: SymbolGroup = {
      category: "pack/my_library",
      name: "",
      symbols: [
        {
          id: "my_library/s_1",
          name: "我的方框",
          width: 80,
          height: 60,
          path: "M0 0 H80 V60 H0 Z",
          details: "",
          filled: true,
        },
      ],
    };
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve([...symbolGroups, mine]));
    await openEditor();
    const section = within(pane()).getByText("我的库").closest("section") as HTMLElement;
    // 计数在分区头右侧；空态的引导不见了
    expect(section.querySelector("button[aria-expanded]")).toHaveTextContent(/我的库\s*1/);
    expect(within(section).queryByText(/拖拽图形到此处/)).not.toBeInTheDocument();
    fireEvent.click(within(section).getByRole("button", { name: "我的方框" }));
    expect(mocks.insertShape).toHaveBeenLastCalledWith({
      shape: "rectangle",
      stencil: "my_library/s_1",
      x: 381,
      y: 268,
      width: 80,
      height: 60,
      zoom: 1,
      within: null,
    });

    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const dialog = await screen.findByRole("dialog", { name: "添加符号库" });
    // 「我的库」只有一个库、名字相同：不套组头，就是一行，勾选着
    const rows = within(dialog).getAllByRole("checkbox", { name: "我的库" });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toBeChecked();
  });

  it("「我的库」空态提示拖拽；「存为符号」只在恰好选中一个图形时可用，点了打开命名对话框", async () => {
    const nothing = await openEditor();
    const section = within(pane()).getByText("我的库").closest("section") as HTMLElement;
    expect(within(section).getByText(/拖拽图形到此处/)).toBeInTheDocument();
    expect(section).toHaveAttribute("data-symbol-target", "true");
    const save = within(section).getByRole("button", { name: "存为符号" });
    expect(save).toBeDisabled();
    expect(save).toHaveAttribute("title", "选中画布上的一个图形后可以存为符号");
    nothing.unmount();

    // 恰好选中一个图形：可用；点了打开命名对话框
    const one = await openEditorWith({ selection: selectionOfRect });
    const enabled = within(pane()).getByRole("button", { name: "存为符号" });
    expect(enabled).toBeEnabled();
    fireEvent.click(enabled);
    const dialog = await screen.findByRole("dialog", { name: "存为符号" });
    expect(within(dialog).getByRole("textbox")).toHaveFocus();
    expect(within(dialog).getByText(/只保存图形的轮廓与线条/)).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    one.unmount();

    // 选中两个元素：不可用
    const [rect] = sceneWithRect().items;
    await openEditorWith({
      items: [rect, { ...rect, id: "e2", x: 300 }],
      selection: { ...selectionOfRect, ids: ["e1", "e2"] },
    });
    expect(within(pane()).getByRole("button", { name: "存为符号" })).toBeDisabled();
  });
});

// ---- font & paragraph ----
// 文字格式快捷键（Cmd / Ctrl + B / I / U）要走真实的 EditorView 与画布编辑框，所以是应用级渲染。
// 这一段只用文件顶部的替身（mocks / sceneWithRect / selectionOfRect / emptyTextPatch），
// 自己开关编辑器，不动上面的用例。
describe("字体和段落：文字格式快捷键与删除线", () => {
  /** 返回场景的命令：与上面的 describe 同一份名单。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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

  /** 每条用例都从出厂替身开始：每条命令都回 `sceneWithRect(overrides)`。 */
  function answerWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) mocks[name].mockImplementation(scene);
  }

  /** 以给定场景打开编辑器并等场景到位。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    answerWith(overrides);
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  /** 最后一次 `text_style_set` 的补丁。 */
  const lastStyle = () => {
    // 替身的类型按「没有入参」推出来的，这里按实际入参读
    const call = mocks.setTextStyleOf.mock.lastCall as unknown as
      [{ style: Record<string, unknown> }] | undefined;
    if (!call) throw new Error("还没有发过 text_style_set");
    return call[0].style;
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    answerWith();
  });

  it("Cmd / Ctrl + B / I / U：选中元素时切换整段文字样式；补丁只带这一个字段", async () => {
    await openEditorWith({ selection: selectionOfRect });
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, bold: true });
    // Ctrl 与 Cmd 等价，大写键名也算（按着 Shift 的不算，见下一条）
    fireEvent.keyDown(window, { key: "I", ctrlKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, italic: true });
    fireEvent.keyDown(window, { key: "u", ctrlKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, underline: true });

    // 不带 Cmd / Ctrl 的按键、别的组合键都不发补丁
    const calls = mocks.setTextStyleOf.mock.calls.length;
    fireEvent.keyDown(window, { key: "b" });
    fireEvent.keyDown(window, { key: "b", altKey: true, metaKey: true });
    fireEvent.keyDown(window, { key: "b", shiftKey: true, metaKey: true });
    fireEvent.keyDown(window, { key: "b", metaKey: true, repeat: true });
    expect(mocks.setTextStyleOf.mock.calls).toHaveLength(calls);
  });

  it("全部选中元素都开着才关，否则开（混合态按一下全开）", async () => {
    const base = sceneWithRect();
    const second = {
      ...base.items[0],
      id: "e2",
      x: 300,
      text_style: { ...base.text_defaults, bold: true },
    };
    const both = {
      ids: ["e1", "e2"],
      geometry: selectionOfRect.geometry,
    };
    await openEditorWith({ items: [base.items[0], second], selection: both });
    // 一粗一细：按钮不亮；按一下 → 两个都设成粗体
    expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "false");
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, bold: true });

    // 命令回的场景里两个都粗了：按钮亮；再按一下 → 全关
    answerWith({
      items: [{ ...base.items[0], text_style: { ...base.text_defaults, bold: true } }, second],
      selection: both,
    });
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "true"),
    );
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, bold: false });
  });

  it("空选区格式快捷键同步按钮，仅预设新文本，不发选区命令", async () => {
    await openEditorWith({ selection: null });
    for (const [key, extra] of [
      ["b", { metaKey: true }],
      ["i", { ctrlKey: true }],
      ["u", { metaKey: true }],
    ] as const) {
      fireEvent.keyDown(window, { key, ...extra });
    }
    for (const name of ["加粗", "斜体", "下划线"]) {
      expect(screen.getByRole("button", { name })).toHaveAttribute("aria-pressed", "true");
    }
    fireEvent.keyDown(window, { key: "b", metaKey: true, repeat: true });
    expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.keyDown(window, { key: "b", metaKey: true });
    expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "false");
    expect(mocks.setTextStyleOf).not.toHaveBeenCalled();
  });

  it("文字编辑框里的 Cmd + B 归输入框：改的是正在编辑的这段文字，不提交内容，全局快捷键不重复触发", async () => {
    const base = sceneWithRect();
    await openEditorWith({ selection: selectionOfRect });
    fireEvent.keyDown(window, { key: "Enter" });
    const editor = screen.getByRole("textbox", { name: "文字编辑" });

    fireEvent.keyDown(editor, { key: "b", metaKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, bold: true });
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
      expect.objectContaining({ editing_id: "e1" }),
    );
    fireEvent.keyDown(editor, { key: "b", metaKey: true, repeat: true });
    expect(mocks.setTextStyleOf).toHaveBeenCalledTimes(1);
    // 还在编辑，内容没有被提交
    expect(editor).toBeInTheDocument();
    expect(mocks.commitElementText).not.toHaveBeenCalled();

    // 命令回的场景：元素带上加粗的文字样式（还没输入文字）。等场景刷新（功能区「加粗」亮了）
    // 再按一下才是关——样式以元素自己的 text_style 为准，不看空着的文字行
    answerWith({
      selection: selectionOfRect,
      items: [{ ...base.items[0], text_style: { ...base.text_defaults, bold: true } }],
    });
    fireEvent.keyDown(editor, { key: "b", metaKey: true });
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "true"),
    );
    fireEvent.keyDown(editor, { key: "b", ctrlKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, bold: false });
    // 斜体 / 下划线同理；普通按键照旧不是快捷键
    fireEvent.keyDown(editor, { key: "i", metaKey: true });
    expect(lastStyle()).toEqual({ ...emptyTextPatch, italic: true });
    const calls = mocks.setTextStyleOf.mock.calls.length;
    fireEvent.keyDown(editor, { key: "u" });
    expect(mocks.setTextStyleOf.mock.calls).toHaveLength(calls);
  });

  it("回显：没有文字的图形设了文字样式后，功能区的字号与加粗跟着变", async () => {
    const base = sceneWithRect();
    await openEditorWith({ selection: selectionOfRect });
    expect(screen.getByRole("textbox", { name: "自定义字号" })).toHaveValue("10");
    expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "false");

    // 把字号设成 20：命令回的场景里图形没有文字行，只带着挂上去的文字样式
    mocks.setTextStyleOf.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({
          selection: selectionOfRect,
          items: [
            { ...base.items[0], text_style: { ...base.text_defaults, font_size: 20, bold: true } },
          ],
        }),
      ),
    );
    fireEvent.click(screen.getByRole("button", { name: "加粗" }));
    await waitFor(() => {
      expect(screen.getByRole("textbox", { name: "自定义字号" })).toHaveValue("20");
      expect(screen.getByRole("button", { name: "加粗" })).toHaveAttribute("aria-pressed", "true");
    });
  });

  it("删除线：画布上的文字行画上线，可与下划线同时有；都没有就不写", async () => {
    const base = sceneWithRect();
    const line = (content: string, y: number, style: Record<string, unknown>) => ({
      content,
      x: 104,
      y,
      width: 40,
      baseline_shift: 0,
      highlight: null,
      style,
    });
    const { container } = await openEditorWith({
      selection: selectionOfRect,
      items: [
        {
          ...base.items[0],
          text: [
            line("都有", 134, { ...base.text_defaults, underline: true, strike: true }),
            line("只删", 150, { ...base.text_defaults, strike: true }),
            line("都没有", 166, { ...base.text_defaults }),
          ],
        },
      ],
    });
    const texts = [...container.querySelectorAll("g[data-element-id='e1'] text")];
    expect(texts[0]).toHaveAttribute("text-decoration", "underline line-through");
    expect(texts[1]).toHaveAttribute("text-decoration", "line-through");
    expect(texts[2]).not.toHaveAttribute("text-decoration");
  });
});

// ---- settings / guide / slideshow ----
// 应用级设置（选项对话框）、操作指南面板、右侧图标条的面板记忆、幻灯片放映与自定义幻灯片。
// 组件级的细节在各自的测试文件里（SettingsDialog / Slideshow / GuidePanel / RightRail），这里只验
// 它们接进编辑器之后的整条链路：入口 → 界面 → 命令替身 / 本地存储。

import { EDITOR_SHORTCUTS, SLIDESHOW_SHORTCUTS, groupShortcuts } from "@/lib/shortcuts";
import defaultSettingsJson from "@/lib/defaultSettings.json";

describe("设置 / 操作指南 / 放映", () => {
  /** 返回场景的命令（与「编辑会话接线」同一批）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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

  /** 三页文档的场景（状态栏 / 放映都要多页）。 */
  const threePages = [0, 1, 2].map((index) => ({
    id: `p${index + 1}`,
    name: `页面-${index + 1}`,
    index,
    width: 842,
    height: 595,
    background: null,
    auto_expand: false,
  }));
  const threePageDoc = {
    id: "d1",
    title: "未命名文档",
    page_count: 3,
    active_page: 0,
    can_undo: true,
    can_redo: false,
    dirty: false,
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const key of ["library.categories", "editor.view", "editor.panel"]) {
      window.localStorage.removeItem(key);
    }
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  /** 以给定场景打开编辑器：新建与其后的每条命令都回这份场景。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) mocks[name].mockImplementation(scene);
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    // 单独运行时会冷加载编辑器模块，加载完成后再验证快捷键。
    await screen.findByRole("button", { name: "撤销" }, { timeout: 5000 });
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  /** 往数字输入框里输一个值并提交（失焦）。 */
  function typeNumber(field: HTMLElement, value: string) {
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  }

  it("「选项」：改了设置点取消不落库，再打开草稿已丢；点确定才落库；恢复默认只动草稿", async () => {
    await openEditorWith();

    // 取消：草稿丢弃
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    let dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("60"),
    );
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    typeNumber(within(dialog).getByRole("textbox", { name: "字号" }), "16");
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();

    // 再打开：读到的是库里的值（默认页面的 A4 横向），不是刚才的草稿
    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("60"),
    );
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("10");

    // 改默认页面 → 恢复默认（只动草稿）→ 再改 → 确定：写库的是确定那一刻的草稿
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认页面" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "A5" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    expect(within(dialog).getByRole("radio", { name: "A4" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("radio", { name: "A3" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "纵向" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => expect(mocks.appSettingsSet).toHaveBeenCalledTimes(1));
    const saved = mocks.appSettingsSet.mock.calls[0][0];
    expect(saved.page).toEqual({ size: "A3", orientation: "portrait" });
    // 其余分组保持出厂值（语言不在其中：它记在浏览器本地，不进数据库）
    const { _doc, ...defaults } = defaultSettingsJson;
    expect(saved).toEqual({ ...defaults, page: { size: "A3", orientation: "portrait" } });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("右侧图标条：只有折叠按钮 + 样式 + 操作指南；收起后再展开回到上次的面板，并记在本地", async () => {
    const view = await openEditorWith();
    // 默认打开操作指南，没记过面板
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
    expect(window.localStorage.getItem("editor.panel")).toBeNull();
    expect(screen.getAllByRole("button", { name: "收起面板" })).toHaveLength(1);

    // 切到样式：记住；再点一次收起；展开回到样式（不是固定回到操作指南）
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(window.localStorage.getItem("editor.panel")).toBe("style");
    expect(screen.getByRole("button", { name: "样式" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.getByRole("button", { name: "展开面板" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "样式" })).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(screen.getByRole("button", { name: "展开面板" }));
    expect(screen.getByRole("button", { name: "样式" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();

    // 下次进编辑器：直接打开上次的面板
    view.unmount();
    const second = await openEditorWith();
    expect(screen.getByRole("button", { name: "样式" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();

    // 记着的值坏了：回到默认的操作指南
    second.unmount();
    window.localStorage.setItem("editor.panel", "nope");
    await openEditorWith();
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
  });

  it("操作指南：点条目在面板里展开分步说明，面包屑回到顶层；搜索框过滤、无结果有空态", async () => {
    await openEditorWith();
    expect(document.getElementById("guide-steps-howToSwimlane")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "泳道图（跨职能流程图）" }));
    const steps = document.getElementById("guide-steps-howToSwimlane");
    expect(steps).not.toBeNull();
    expect(within(steps as HTMLElement).getAllByRole("listitem")).toHaveLength(6);
    // 演示期间编辑器快捷键不受面板里的按钮影响：展开条目不发任何命令
    expect(mocks.arrangeElements).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "首页" }));
    expect(document.getElementById("guide-steps-howToSwimlane")).toBeNull();

    fireEvent.change(screen.getByRole("searchbox", { name: "搜索" }), {
      target: { value: "不存在的词条" },
    });
    expect(screen.getByText("没有找到与「不存在的词条」相关的内容。")).toBeInTheDocument();
    fireEvent.change(screen.getByRole("searchbox", { name: "搜索" }), {
      target: { value: "模板" },
    });
    expect(screen.getByRole("button", { name: "从模板创建流程图" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "从头开始创建流程图" })).not.toBeInTheDocument();
  });

  it("快捷键清单：编辑器那一份里的每一种按法都真的接了命令", async () => {
    await openEditorWith({ selection: selectionOfRect });
    const keyOf: Record<string, string> = {
      arrowleft: "ArrowLeft",
      arrowright: "ArrowRight",
      arrowup: "ArrowUp",
      arrowdown: "ArrowDown",
      delete: "Delete",
      backspace: "Backspace",
      enter: "Enter",
      escape: "Escape",
      tab: "Tab",
    };
    const nudge: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    // 方向键对应的边：上、右、下、左（与快速添加的 port 同序）
    const sides: Record<string, number> = { ArrowUp: 0, ArrowRight: 1, ArrowDown: 2, ArrowLeft: 3 };

    for (const row of groupShortcuts(EDITOR_SHORTCUTS)) {
      for (const combo of row.combos) {
        if (row.id === "wakeAi") {
          expect(combo).toEqual(["space", "space"]);
          const viewport = document.querySelector("[data-canvas-viewport]")!;
          expect(document.querySelector("[data-canvas-quick-tools]")).toBeInTheDocument();
          // 使用按键本身的时间戳，排除 jsdom 重绘耗时对轻按和长按的干扰。
          const pressSpace = (start: number, duration: number) => {
            const key = (type: string, value: number) => {
              const event = new KeyboardEvent(type, { key: " ", bubbles: true, cancelable: true });
              Object.defineProperty(event, "timeStamp", { value });
              fireEvent(viewport, event);
            };
            key("keydown", start);
            key("keyup", start + duration);
          };
          pressSpace(100, 40);
          pressSpace(451, 40);
          expect(document.querySelector("[data-local-ai] textarea")).toBeNull();
          pressSpace(500, 251);
          expect(document.querySelector("[data-local-ai] textarea")).toBeNull();
          pressSpace(800, 40);
          expect(document.querySelector("[data-local-ai] textarea")).toBeNull();
          pressSpace(920, 40);
          expect(document.querySelector("[data-local-ai] textarea")).toHaveFocus();
          continue;
        }
        // 把每种按法拆成按键事件：mod = ⌘ / Ctrl，shift = Shift，alt = Alt
        const keys = combo.filter(
          (token) => token !== "mod" && token !== "shift" && token !== "alt",
        );
        expect(keys, `${row.id} 的组合里只能有一个主键`).toHaveLength(1);
        mocks.selectionNeighbor.mockClear();
        if (row.id === "group" || row.id === "ungroup") {
          // 当前只选了一个未成组的矩形，按键会被拦下。合法选区另测。
          mocks.arrangeElements.mockClear();
        }
        const unhandled = fireEvent.keyDown(window, {
          key: keyOf[keys[0]] ?? keys[0].toUpperCase(),
          metaKey: combo.includes("mod"),
          shiftKey: combo.includes("shift"),
          altKey: combo.includes("alt"),
        });
        switch (row.id) {
          case "delete":
            expect(mocks.deleteSelection).toHaveBeenCalled();
            break;
          case "undo":
            expect(mocks.undoScene).toHaveBeenCalled();
            break;
          case "redo":
            expect(mocks.redoScene).toHaveBeenCalled();
            break;
          case "copy":
          case "cut":
          case "paste":
          case "duplicate":
            // 粘贴先读一遍系统剪贴板再决定走哪条路（异步），等它落到命令上
            await waitFor(() =>
              expect(mocks.clipboardAction).toHaveBeenLastCalledWith({
                action: row.id,
                zoom: 1,
                ...(row.id === "paste" ? { target: ["d1", "p1"] } : {}),
              }),
            );
            break;
          case "selectAll":
            expect(mocks.selectAllElements).toHaveBeenCalled();
            break;
          case "group":
          case "ungroup":
            expect(unhandled).toBe(false);
            expect(mocks.arrangeElements).not.toHaveBeenCalled();
            break;
          case "nudge":
          case "nudgeBig": {
            const [dx, dy] = nudge[keyOf[keys[0]]];
            const scale = row.id === "nudge" ? 1 : 10;
            expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
              action: { kind: "nudge", target: defaultFrame, dx: dx * scale, dy: dy * scale },
              zoom: 1,
            });
            break;
          }
          case "neighbor":
            // ⌘ / Ctrl + 方向键：选中那个方向的邻近元素。排在前面的微调还没收尾，这一下等它落地再发（异步）
            await waitFor(() =>
              expect(mocks.selectionNeighbor).toHaveBeenLastCalledWith({
                direction: sides[keyOf[keys[0]]],
                zoom: 1,
              }),
            );
            break;
          case "addNeighbor":
            // Alt + 方向键：从选中的图形朝那个方向接一个新图形
            expect(mocks.connectedShapeInsert).toHaveBeenLastCalledWith(
              expect.objectContaining({ source: "e1", port: sides[keyOf[keys[0]]], zoom: 1 }),
            );
            break;
          case "bold":
          case "italic":
          case "underline":
            expect(unhandled).toBe(false);
            expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith(
              expect.objectContaining({ style: expect.objectContaining({ [row.id]: true }) }),
            );
            break;
          case "editText": {
            // 唯一选中的图形进入文字编辑；看完退出，别影响下一种按法
            const editor = screen.getByRole("textbox", { name: "文字编辑" });
            fireEvent.keyDown(editor, { key: "Escape" });
            await waitFor(() => expect(editor).not.toBeInTheDocument());
            break;
          }
          case "print": {
            expect(unhandled).toBe(false);
            const dialog = screen.getByRole("dialog", { name: "打印" });
            expect(fireEvent.keyDown(dialog, { key: "p", metaKey: true })).toBe(false);
            fireEvent.keyDown(dialog, { key: "Escape" });
            expect(dialog).not.toBeInTheDocument();
            break;
          }
          case "quickSearch": {
            const field = screen.getByRole("searchbox", { name: /搜索功能/ });
            expect(field).toHaveFocus();
            fireEvent.keyDown(field, { key: "Escape" });
            break;
          }
          case "fitContent":
          case "fitSelection":
            // jsdom 没有可测视口，缩放和还原在真实浏览器专项中验证。
            expect(unhandled).toBe(false);
            break;
          case "navBack":
            expect(unhandled).toBe(false);
            expect(mocks.navBack).toHaveBeenLastCalledWith({ zoom: 1 });
            break;
          case "navForward":
            expect(unhandled).toBe(false);
            expect(mocks.navForward).toHaveBeenLastCalledWith({ zoom: 1 });
            break;
          case "cycleShape":
            // 单个矩形在自己的符号分类（基本形状：rectangle / rounded_rectangle / cylinder）里轮换
            expect(unhandled).toBe(false);
            expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
              action: {
                kind: "replace_shape",
                shape: combo.includes("shift") ? "cylinder" : "rounded_rectangle",
                stencil: null,
              },
              zoom: 1,
            });
            break;
          case "deselect":
            expect(mocks.setSelection).toHaveBeenLastCalledWith({ ids: [], zoom: 1 });
            break;
          default:
            throw new Error(`清单里的动作没有对应的断言：${row.id}`);
        }
      }
    }
  });

  it("快捷键清单：演示那一份里的每一种按法都真的接了", async () => {
    await openEditorWith({ pages: threePages, doc: threePageDoc });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "从首页开始" }));
    await screen.findByText("1 / 3");

    const keyOf: Record<string, string> = {
      arrowleft: "ArrowLeft",
      arrowright: "ArrowRight",
      arrowup: "ArrowUp",
      arrowdown: "ArrowDown",
      pageup: "PageUp",
      pagedown: "PageDown",
      space: " ",
      enter: "Enter",
      backspace: "Backspace",
      escape: "Escape",
    };
    for (const row of groupShortcuts(SLIDESHOW_SHORTCUTS)) {
      for (const combo of row.combos) {
        const key = keyOf[combo[0]] ?? combo[0];
        if (row.id === "slideNext") {
          // 每种按法都从第一页试：往后翻一页
          fireEvent.keyDown(window, { key: "Home" });
          await screen.findByText("1 / 3");
          fireEvent.keyDown(window, { key });
          await screen.findByText("2 / 3");
        } else if (row.id === "slidePrev") {
          // 从最后一页试：往前翻一页
          fireEvent.keyDown(window, { key: "End" });
          await screen.findByText("3 / 3");
          fireEvent.keyDown(window, { key });
          await screen.findByText("2 / 3");
        } else if (row.id === "laser") {
          // 激光笔开关：按一下开、再按一下关，不翻页也不退出
          fireEvent.keyDown(window, { key });
          await waitFor(() =>
            expect(document.querySelector("[data-slideshow]")).toHaveAttribute("data-laser", "on"),
          );
          fireEvent.keyDown(window, { key });
          await waitFor(() =>
            expect(document.querySelector("[data-slideshow]")).toHaveAttribute("data-laser", "off"),
          );
          expect(screen.getByText("2 / 3")).toBeInTheDocument();
        } else {
          fireEvent.keyDown(window, { key });
          await waitFor(() => expect(screen.queryByText("2 / 3")).not.toBeInTheDocument());
          expect(screen.queryByRole("dialog", { name: "幻灯片演示" })).not.toBeInTheDocument();
        }
      }
    }
    // 演示期间编辑器的快捷键不响应
    expect(mocks.arrangeElements).not.toHaveBeenCalled();
    expect(mocks.setSelection).not.toHaveBeenCalled();
  });

  it("幻灯片：最后一页再往后翻出现「结束」提示，再按一次退出；工具条是浮动的", async () => {
    await openEditorWith({ pages: threePages, doc: threePageDoc });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "从首页开始" }));
    await screen.findByText("1 / 3");
    // 放映层盖住整个窗口（fixed），标题栏也在下面
    expect(screen.getByRole("dialog", { name: "幻灯片演示" })).toHaveClass("fixed", "inset-0");

    fireEvent.keyDown(window, { key: "End" });
    await screen.findByText("3 / 3");
    expect(screen.queryByText("结束")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    expect(screen.getByText("结束")).toBeInTheDocument();
    expect(screen.getByText("再按一次退出演示")).toBeInTheDocument();
    expect(screen.queryByText("3 / 3")).not.toBeInTheDocument();

    fireEvent.keyDown(window, { key: "ArrowRight" });
    await waitFor(() => expect(screen.queryByText("结束")).not.toBeInTheDocument());
    expect(screen.queryByRole("dialog", { name: "幻灯片演示" })).not.toBeInTheDocument();
    // 退出后编辑器照常
    expect(screen.getByRole("tab", { name: "开始" })).toBeInTheDocument();
  });

  it("自定义幻灯片：上移 / 下移调整顺序后按新顺序播放；全选 / 全不选", async () => {
    await openEditorWith({ pages: threePages, doc: threePageDoc });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "自定义幻灯片" }));
    const dialog = await screen.findByRole("dialog", { name: "自定义幻灯片" });

    // 页面-3 挪到最上面，再去掉页面-2：播放顺序是 页面-3、页面-1
    fireEvent.click(within(dialog).getByRole("button", { name: "上移 页面-3" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "上移 页面-3" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "页面-2" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "开始演示" }));

    const deck = screen.getByRole("dialog", { name: "幻灯片演示" });
    await within(deck).findByText("页面-3");
    expect(within(deck).getByText("1 / 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "ArrowRight" });
    await within(deck).findByText("页面-1");
    expect(within(deck).getByText("2 / 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

    // 全不选之后不能开始；全选恢复
    fireEvent.click(screen.getByRole("button", { name: "自定义幻灯片" }));
    const reopened = await screen.findByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(reopened).getByRole("button", { name: "全不选" }));
    expect(within(reopened).getByRole("button", { name: "开始演示" })).toBeDisabled();
    fireEvent.click(within(reopened).getByRole("button", { name: "全选" }));
    expect(within(reopened).getByRole("button", { name: "开始演示" })).toBeEnabled();
  });
});

// ---- style & arrange ----
describe("样式与排列：快捷键、样式面板、画布上的新画法", () => {
  /** 选中那个矩形的场景（可以在它上面再覆盖顶层字段）。 */
  const selected = (overrides: Record<string, unknown> = {}) =>
    sceneWithRect({ selection: selectionOfRect, ...overrides });

  /** 以给定场景打开编辑器：新建与其后的命令都回这份场景。 */
  async function openEditor(scene: unknown = sceneWithRect()) {
    // 替身按零参函数推断入参 / 返回值，这里统一按「回这份场景」改写实现
    const reply = (() => Promise.resolve(scene)) as unknown as typeof mocks.newDocument;
    mocks.newDocument.mockImplementation(reply);
    for (const name of [
      "getScene",
      "setSelection",
      "setElementStyle",
      "arrangeElements",
      "undoScene",
      "redoScene",
    ] as const) {
      (mocks[name] as unknown as typeof mocks.newDocument).mockImplementation(reply);
    }
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  /** 场景里的矩形节点与页面 SVG。 */
  function canvasNodes(container: HTMLElement) {
    const item = container.querySelector('[data-element-id="e1"]');
    const svg = container.querySelector("svg[data-canvas='page']");
    if (!item || !svg) throw new Error("场景还没有渲染出来");
    return { item, svg };
  }

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    // 上次使用的样式与锁定纵横比记在本地：每条用例都从「没用过」开始
    window.localStorage.removeItem("editor.style.lastUsed");
    window.localStorage.removeItem("editor.size.keepRatio");
    // 别的批次记在本地的界面状态（上次打开的右侧面板、视图开关、加入的分类）也从默认开始
    window.localStorage.removeItem("editor.panel");
    window.localStorage.removeItem("editor.view");
    window.localStorage.removeItem("library.categories");
    mocks.quickStyleCatalog.mockImplementation(() => Promise.resolve(quickStyles));
  });

  it("排列快捷键：逐个触发对应的排列命令", async () => {
    const ids = ["e1", "e2", "e3"];
    await openEditor(
      selected({
        items: ids.map((id, i) => ({ ...sceneWithRect().items[0], id, x: 120 * i })),
        selection: { ...selectionOfRect, ids },
      }),
    );
    const mod = { metaKey: true };
    const table: Array<[string, KeyboardEventInit, { kind: string; [key: string]: unknown }]> = [
      ["组合", { key: "g", ...mod }, { kind: "group" }],
      ["上移一层", { key: "]", ...mod }, { kind: "reorder", order: "forward" }],
      ["下移一层", { key: "[", ...mod }, { kind: "reorder", order: "backward" }],
      ["置于顶层", { key: "]", ...mod, shiftKey: true }, { kind: "reorder", order: "to_front" }],
      ["置于底层", { key: "[", ...mod, shiftKey: true }, { kind: "reorder", order: "to_back" }],
      ["锁定切换", { key: "l", ...mod }, { kind: "lock" }],
      ["顺时针 90°", { key: "r", ...mod }, { kind: "rotate", degrees: 90 }],
      ["逆时针 90°", { key: "r", ...mod, shiftKey: true }, { kind: "rotate", degrees: -90 }],
      [
        "左对齐",
        { key: "ArrowLeft", ...mod, shiftKey: true },
        { kind: "align", alignment: "left", target: "selection" },
      ],
      [
        "右对齐",
        { key: "ArrowRight", ...mod, shiftKey: true },
        { kind: "align", alignment: "right", target: "selection" },
      ],
      [
        "上对齐",
        { key: "ArrowUp", ...mod, shiftKey: true },
        { kind: "align", alignment: "top", target: "selection" },
      ],
      [
        "下对齐",
        { key: "ArrowDown", ...mod, shiftKey: true },
        { kind: "align", alignment: "bottom", target: "selection" },
      ],
      [
        "水平居中",
        { key: "c", ...mod, shiftKey: true },
        { kind: "align", alignment: "center", target: "selection" },
      ],
      [
        "垂直居中",
        { key: "m", ...mod, shiftKey: true },
        { kind: "align", alignment: "middle", target: "selection" },
      ],
      [
        "水平等间距",
        { key: "d", ...mod, shiftKey: true },
        { kind: "distribute", axis: "horizontal", target: "selection" },
      ],
      ["水平翻转", { key: "h", ...mod, shiftKey: true }, { kind: "flip", horizontal: true }],
      ["垂直翻转", { key: "v", ...mod, shiftKey: true }, { kind: "flip", horizontal: false }],
    ];
    for (const [name, init, action] of table) {
      mocks.arrangeElements.mockClear();
      const notCancelled = fireEvent.keyDown(window, init);
      expect(mocks.arrangeElements, name).toHaveBeenCalledWith({
        action,
        zoom: 1,
        ...(action.kind === "rotate" ? { transform_target: defaultFrame } : {}),
      });
      // 浏览器自己的快捷键（Cmd+R 刷新、Cmd+[ 后退…）一并拦下
      expect(notCancelled, name).toBe(false);
    }
    // Ctrl 与 Cmd 等价
    mocks.arrangeElements.mockClear();
    fireEvent.keyDown(window, { key: "L", ctrlKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({ action: { kind: "lock" }, zoom: 1 });
  });

  it("排列快捷键不抢已有的键：再制 / 取消组合 / 复制 / 撤销 / 微调照旧；没选中、焦点在输入框里时不触发", async () => {
    const ids = ["e1", "e2"];
    const view = await openEditor(
      selected({
        items: ids.map((id, i) => ({ ...sceneWithRect().items[0], id, group_id: "g", x: 120 * i })),
        selection: { ...selectionOfRect, ids, group_actions: [false, true] },
      }),
    );
    fireEvent.keyDown(window, { key: "d", metaKey: true });
    expect(mocks.arrangeElements).not.toHaveBeenCalled();
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "duplicate", zoom: 1 });
    fireEvent.keyDown(window, { key: "g", metaKey: true, shiftKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "ungroup" },
      zoom: 1,
    });
    expect(fireEvent.keyDown(window, { key: "c", metaKey: true })).toBe(false);
    // 实际输入控件继续走内核原生复制。
    const field = document.createElement("input");
    document.body.appendChild(field);
    try {
      expect(fireEvent.keyDown(field, { key: "c", metaKey: true })).toBe(true);
    } finally {
      field.remove();
    }
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "copy", zoom: 1 });
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(mocks.undoScene).toHaveBeenCalledWith(1);
    fireEvent.keyDown(window, { key: "ArrowLeft", shiftKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({
      action: { kind: "nudge", target: defaultFrame, dx: -10, dy: 0 },
      zoom: 1,
    });

    // 焦点在输入框里：归输入处理（功能区搜索框）
    const search = screen.getAllByRole("searchbox")[0] as HTMLElement;
    mocks.arrangeElements.mockClear();
    fireEvent.keyDown(search, { key: "l", metaKey: true });
    expect(mocks.arrangeElements).not.toHaveBeenCalled();

    // 没选中元素：不触发
    view.unmount();
    await openEditor(sceneWithRect());
    fireEvent.keyDown(window, { key: "l", metaKey: true });
    expect(mocks.arrangeElements).not.toHaveBeenCalled();
  });

  it("原生下拉框拦住画布操作，已应用的参数仍可撤销，弹窗内不动历史", async () => {
    await openEditor(selected({}));
    const host = document.createElement("div");
    const select = document.createElement("select");
    host.append(select);
    document.body.append(host);
    try {
      select.focus();
      for (const key of ["Delete", "Backspace", "ArrowLeft", "ArrowDown", "F2", "Escape"]) {
        expect(fireEvent.keyDown(select, { key })).toBe(true);
      }
      fireEvent.keyDown(select, { key: "b", ctrlKey: true });
      fireEvent.keyDown(select, { key: "d", metaKey: true });
      expect(mocks.arrangeElements).not.toHaveBeenCalled();
      expect(mocks.deleteSelection).not.toHaveBeenCalled();
      expect(mocks.setTextStyleOf).not.toHaveBeenCalled();
      expect(mocks.clipboardAction).not.toHaveBeenCalled();
      expect(screen.queryByRole("textbox", { name: "文字编辑" })).toBeNull();
      fireEvent.keyDown(select, { key: "z", metaKey: true });
      expect(mocks.undoScene).toHaveBeenCalledTimes(1);
      host.setAttribute("role", "dialog");
      fireEvent.keyDown(select, { key: "z", metaKey: true });
      expect(mocks.undoScene).toHaveBeenCalledTimes(1);
    } finally {
      host.remove();
    }
  });

  it("选中的已全部锁定时，锁定键是解除锁定", async () => {
    await openEditor(selected({ items: [{ ...sceneWithRect().items[0], locked: true }] }));
    fireEvent.keyDown(window, { key: "l", metaKey: true });
    expect(mocks.arrangeElements).toHaveBeenLastCalledWith({ action: { kind: "unlock" }, zoom: 1 });
  });

  it("锁定的元素、成组的元素：功能区主区是「解除锁定」「取消组合」并高亮", async () => {
    const locked = await openEditor(
      selected({ items: [{ ...sceneWithRect().items[0], locked: true }] }),
    );
    const unlock = within(screen.getByRole("toolbar", { name: "解除锁定" }));
    expect(unlock.getByRole("button", { name: "解除锁定" })).toBeEnabled();
    expect(document.querySelector("[data-format-tools]")).toBeNull();
    expect(
      within(screen.getByRole("tabpanel")).getByRole("button", { name: "解除锁定" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "位置" })).toBeDisabled();
    locked.unmount();

    const base = sceneWithRect();
    await openEditor(
      selected({
        items: [
          { ...base.items[0], group_id: "g1" },
          { ...base.items[0], id: "e2", x: 300, group_id: "g1" },
        ],
        selection: { ...selectionOfRect, ids: ["e1", "e2"] },
      }),
    );
    const tools = within(screen.getByRole("toolbar", { name: "已选 2 / 2" }));
    expect(tools.getByRole("button", { name: "取消组合" })).toBeEnabled();
    expect(document.querySelectorAll("[data-selection-member]")).toHaveLength(2);
    const ribbon = within(screen.getByRole("tabpanel"));
    expect(ribbon.getByRole("button", { name: "取消组合" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "替换形状" })).toBeDisabled();
  });

  it("样式面板：三个等宽页签，左右方向键切换；启动器与「…选项」打开面板并落到对应页签", async () => {
    await openEditor(selected());
    // 启动器打开面板
    fireEvent.click(screen.getByRole("button", { name: "打开样式面板" }));
    const fillTab = screen.getByRole("tab", { name: "填充" });
    const tablist = fillTab.closest("[role='tablist']") as HTMLElement;
    const tabs = within(tablist).getAllByRole("tab");
    expect(tabs.map((tab) => tab.textContent)).toEqual(["填充", "线条", "阴影"]);
    // 等宽：每个页签都占一份
    for (const tab of tabs) expect(tab).toHaveClass("flex-1");
    expect(tablist).toHaveClass("grid-cols-3");
    expect(fillTab).toHaveAttribute("aria-selected", "true");

    fireEvent.keyDown(fillTab, { key: "ArrowRight" });
    expect(screen.getByRole("tab", { name: "线条" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tab", { name: "线条" })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("tab", { name: "线条" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "阴影" })).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(screen.getByRole("tab", { name: "阴影" }), { key: "ArrowRight" });
    expect(fillTab).toHaveAttribute("aria-selected", "true");

    // 弹层底部的「…选项」
    fireEvent.click(screen.getByRole("button", { name: "线条：更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "线条选项…" }));
    expect(screen.getByRole("tab", { name: "线条" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "阴影：更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "阴影选项…" }));
    expect(screen.getByRole("tab", { name: "阴影" })).toHaveAttribute("aria-selected", "true");
  });

  it("「填充选项…」从操作指南面板切到样式面板的填充页签", async () => {
    await openEditor(selected());
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "填充：更多选项" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "填充选项…" }));
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "填充" })).toHaveAttribute("aria-selected", "true");
    fireEvent.click(screen.getByRole("button", { name: "收起面板" }));
    expect(screen.queryByRole("tab", { name: "填充" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "展开面板" }));
    expect(screen.getByRole("tab", { name: "填充" })).toHaveAttribute("aria-selected", "true");
  });

  it("上次使用的填充与锁定纵横比记在本地：重开编辑器后主体一键套用、开关还在", async () => {
    const first = await openEditor(selected());
    fireEvent.click(screen.getByRole("button", { name: "填充：更多选项" }));
    fireEvent.click(
      within(await screen.findByRole("group", { name: "标准颜色" })).getByRole("button", {
        name: "#0070c0",
      }),
    );
    expect(
      JSON.parse(window.localStorage.getItem("editor.style.lastUsed") ?? "null"),
    ).toMatchObject({
      fill: { kind: "solid", color: "#0070c0", opacity: 1 },
    });
    fireEvent.click(screen.getByRole("button", { name: "大小" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "锁定纵横比" }));
    expect(window.localStorage.getItem("editor.size.keepRatio")).toBe("true");
    first.unmount();

    await openEditor(selected());
    fireEvent.click(screen.getByRole("button", { name: "填充" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#0070c0", opacity: 1, gradient: null },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      zoom: 1,
    });
    fireEvent.click(screen.getByRole("button", { name: "大小" }));
    expect(screen.getByRole("menuitem", { name: "锁定纵横比" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("存坏了的本地记录按「没用过」算：主体套当前主题的默认值", async () => {
    window.localStorage.setItem(
      "editor.style.lastUsed",
      JSON.stringify({ fill: { kind: "hatch", color: "#ffffff" }, stroke: "x", shadow: 7 }),
    );
    window.localStorage.setItem("editor.size.keepRatio", "yes");
    await openEditor(selected());
    fireEvent.click(screen.getByRole("button", { name: "填充" }));
    // 测试里主题目录是空的：退回第一个填充色（空串时是无颜色的单色，但流程不崩）
    expect(mocks.setElementStyle).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "大小" }));
    expect(screen.getByRole("menuitem", { name: "锁定纵横比" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("快速样式目录按当前主题取；画廊画出目录里的预设，点一下一并下发填充、线条与文字色", async () => {
    await openEditor(selected());
    await waitFor(() =>
      expect(mocks.quickStyleCatalog).toHaveBeenCalledWith({ theme: "default", scheme: 0 }),
    );
    expect(screen.getByRole("button", { name: "快速样式 1" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "快速样式 2" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "快速样式 3" })).not.toBeInTheDocument();
    // 缩略图按真实色值画
    const thumb = screen.getByRole("button", { name: "快速样式 2" }).querySelector("svg rect");
    expect(thumb).toHaveAttribute("fill", "#4892ff");
    fireEvent.click(screen.getByRole("button", { name: "快速样式 2" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#4892ff", opacity: 1, gradient: null },
      stroke: { color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 },
      begin_arrow: null,
      end_arrow: null,
      text_color: "#ffffff",
      connector_kind: null,
      shadow: null,
      zoom: 1,
    });
  });

  it("换了主题就按新主题重取快速样式；弹层里的「主题颜色」来自引擎", async () => {
    const theme = {
      id: "business",
      fills: ["#e8f1fd", "#4892ff"],
      line: "#0b5ed7",
      text: "#1f2d3d",
      connector: "#4892ff",
      colors: ["#9dbfef", "#548ee3", "#0b5ed7", "#084297", "#063476"],
      schemes: [],
    };
    mocks.themeCatalog.mockImplementation(() =>
      Promise.resolve([
        {
          id: "default",
          fills: ["#ffffff"],
          line: "#191919",
          text: "#191919",
          connector: "#191919",
          colors: [],
          schemes: [],
        },
        theme,
      ]),
    );
    // 套用主题后场景照旧带着选择集，摘要里记下这次的主题（替身按零参函数推断入参，按真实入参改写）
    const echo = ((req: { theme: string }) =>
      Promise.resolve(
        selected({ doc: { ...selected().doc, theme: { id: req.theme, scheme: 0 } } }),
      )) as unknown as Parameters<typeof mocks.applyTheme.mockImplementation>[0];
    mocks.applyTheme.mockImplementation(echo);
    await openEditor(selected());
    await waitFor(() => expect(mocks.themeCatalog).toHaveBeenCalled());
    // 没套过主题：按默认主题取，弹层里没有主题颜色可画
    fireEvent.click(screen.getByRole("button", { name: "填充：更多选项" }));
    expect(screen.queryByRole("group", { name: "主题颜色" })).not.toBeInTheDocument();
    fireEvent.keyDown(document, { key: "Escape" });

    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    fireEvent.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "商务蓝" }));
    await waitFor(() =>
      expect(mocks.quickStyleCatalog).toHaveBeenLastCalledWith({ theme: "business", scheme: 0 }),
    );
    fireEvent.click(screen.getByRole("tab", { name: "开始" }));
    fireEvent.click(screen.getByRole("button", { name: "填充：更多选项" }));
    const themeSwatches = within(screen.getByRole("group", { name: "主题颜色" })).getAllByRole(
      "button",
    );
    expect(themeSwatches).toHaveLength(70);
    // 应用主题时第三列随主题变化，整列由同一个基色生成。中性色仍能选中。
    expect(themeSwatches[2]).toHaveAttribute("aria-label", theme.colors[2]);
    expect(themeSwatches[12]).toHaveAttribute("aria-label", "#cedff7");
    expect(themeSwatches[62]).toHaveAttribute("aria-label", "#0847a1");
    expect(themeSwatches[0]).toHaveAttribute("aria-pressed", "true");
  });

  it("画布：渐变填充照引擎给的端点画定义；透明度不是 1 才写属性；文本框画出底与边框", async () => {
    const base = sceneWithRect();
    const { container } = await openEditor(
      sceneWithRect({
        items: [
          {
            ...base.items[0],
            fill: "#8fc7ff",
            fill_opacity: 0.6,
            gradient: {
              from: "#8fc7ff",
              to: "#0b5ed7",
              angle: 45,
              x1: 12.5,
              y1: -12.5,
              x2: 107.5,
              y2: 82.5,
            },
            stroke_opacity: 0.5,
          },
          {
            ...base.items[0],
            id: "e2",
            kind: "text",
            x: 300,
            path: null,
            shape: null,
            width: 160,
            height: 40,
            fill: "#fff8ef",
            stroke: "#e67e22",
          },
        ],
      }),
    );
    const { svg } = canvasNodes(container);
    const def = svg.querySelector("linearGradient[id='canvas-gradient-e1']");
    expect(def).not.toBeNull();
    expect(def).toHaveAttribute("gradientUnits", "userSpaceOnUse");
    expect(def).toHaveAttribute("x1", "12.5");
    expect(def).toHaveAttribute("y1", "-12.5");
    expect(def).toHaveAttribute("x2", "107.5");
    expect(def).toHaveAttribute("y2", "82.5");
    const stops = def?.querySelectorAll("stop");
    expect(stops?.[0]).toHaveAttribute("stop-color", "#8fc7ff");
    expect(stops?.[1]).toHaveAttribute("stop-color", "#0b5ed7");

    const path = container.querySelector("[data-element-id='e1'] > path") as SVGPathElement;
    expect(path).toHaveAttribute("fill", "url(#canvas-gradient-e1)");
    expect(path).toHaveAttribute("fill-opacity", "0.6");
    expect(path).toHaveAttribute("stroke-opacity", "0.5");

    // 文本框：底与边框照填充 / 线条画；没有渐变定义
    const box = container.querySelector("[data-element-id='e2'] rect[data-text-box]");
    expect(box).toHaveAttribute("fill", "#fff8ef");
    expect(box).toHaveAttribute("stroke", "#e67e22");
    expect(box).toHaveAttribute("stroke-width", "1");
    expect(box).not.toHaveAttribute("fill-opacity");
    expect(svg.querySelector("linearGradient[id='canvas-gradient-e2']")).toBeNull();
  });

  it("画布：没有填充的文本框垫透明底（放大命中区），没有线的文本框不描边", async () => {
    const base = sceneWithRect();
    const { container } = await openEditor(
      sceneWithRect({
        items: [
          {
            ...base.items[0],
            kind: "text",
            path: null,
            shape: null,
            fill: null,
            stroke_width: 0,
          },
        ],
      }),
    );
    const box = container.querySelector("[data-element-id='e1'] rect[data-text-box]");
    expect(box).toHaveAttribute("fill", "transparent");
    expect(box).toHaveAttribute("stroke", "none");
  });
});

// ---- tools & clipboard ----
/** 「开始 → 工具 / 剪贴板」背后的画布行为：绘图橡皮筋与落点、线型与避障进手势、重复当前工具、
 *  文本框拖拽、嵌套选择、格式刷锁定，以及两个对话框。 */
describe("工具与剪贴板", () => {
  /** 「重复当前工具」记在本地的键。 */
  const REPEAT_KEY = "editor.repeatTool";

  /** 返回场景的命令（与「编辑会话接线」同一套重置范围）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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

  /** 以给定场景打开编辑器（那边的辅助函数只在它自己的 describe 里可见，这里自带一份）。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(scene);
    }
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  function canvasNodes(container: HTMLElement) {
    const svg = container.querySelector("svg[data-canvas='page']");
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!svg || !viewport) throw new Error("场景还没有渲染出来");
    return { svg, viewport };
  }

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

  /** 等已发出的命令替身的回调跑完。 */
  const settle = () => act(async () => {});

  /** 分体按钮：主体用名字精确找到，箭头是「名字 + 更多选项」。 */
  const main = (name: string) => screen.getByRole("button", { name });
  const arrow = (name: string) => screen.getByRole("button", { name: `${name}更多选项` });

  /** 从分体按钮的下拉里选一项（按文字找，复选 / 单选项都算），选完即收起。 */
  async function pick(menuName: string, label: string) {
    fireEvent.click(arrow(menuName));
    const menu = await screen.findByRole("menu", { name: menuName });
    fireEvent.click(within(menu).getByText(label));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  }

  /** 绘图工具拖一下：按下 → 挪到 → 松开。 */
  function drag(
    viewport: Element,
    from: [number, number],
    to: [number, number],
    target?: Element,
    extra: Record<string, unknown> = {},
  ) {
    pointer(viewport, "down", target, from[0], from[1], extra);
    pointer(viewport, "move", undefined, to[0], to[1], extra);
    pointer(viewport, "up", undefined, to[0], to[1], extra);
  }

  const readRepeat = () => JSON.parse(window.localStorage.getItem(REPEAT_KEY) ?? "null");

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem(REPEAT_KEY);
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  it("绘图工具：按下拖出橡皮筋预览（纯前端），松手按拖出来的矩形落下（exact，不找空位）", async () => {
    const { container } = await openEditorWith();
    await pick("形状", "矩形工具");
    expect(main("形状")).toHaveAttribute("aria-pressed", "true");
    const { svg, viewport } = canvasNodes(container);

    pointer(viewport, "down", svg, 200, 200);
    pointer(viewport, "move", undefined, 230, 230);
    // 拖动中只有橡皮筋：按下点到当前指针的矩形，还没有落图形
    const preview = container.querySelector('[data-canvas="draw-preview"]');
    expect(preview).not.toBeNull();
    const band = preview?.querySelector("rect");
    expect(band).toHaveAttribute("x", "200");
    expect(band).toHaveAttribute("y", "200");
    expect(band).toHaveAttribute("width", "30");
    expect(band).toHaveAttribute("height", "30");
    expect(mocks.insertShape).not.toHaveBeenCalled();

    pointer(viewport, "up", undefined, 320, 260);
    await waitFor(() =>
      expect(mocks.insertShape).toHaveBeenCalledWith({
        shape: "rectangle",
        x: 200,
        y: 200,
        width: 120,
        height: 60,
        zoom: 1,
        within: null,
        stencil: null,
        exact: true,
        square: false,
      }),
    );
    // 预览收掉，画完回到选择工具
    expect(container.querySelector('[data-canvas="draw-preview"]')).toBeNull();
    await waitFor(() => expect(main("形状")).toHaveAttribute("aria-pressed", "false"));
  });

  it("绘图工具：往回拖（终点在按下点左上）把位移原样交给引擎，由引擎归一", async () => {
    const { container } = await openEditorWith();
    await pick("形状", "椭圆工具");
    const { svg, viewport } = canvasNodes(container);

    drag(viewport, [300, 300], [200, 240], svg);

    await waitFor(() =>
      expect(mocks.insertShape).toHaveBeenCalledWith({
        shape: "ellipse",
        x: 300,
        y: 300,
        width: -100,
        height: -60,
        zoom: 1,
        within: null,
        stencil: null,
        exact: true,
        square: false,
      }),
    );
  });

  it("绘图工具：按住 Shift 拖出等比图形（square），归一在引擎里做", async () => {
    const { container } = await openEditorWith();
    await pick("形状", "矩形工具");
    const { svg, viewport } = canvasNodes(container);

    drag(viewport, [200, 200], [260, 240], svg, { shiftKey: true });

    await waitFor(() =>
      expect(mocks.insertShape).toHaveBeenCalledWith({
        shape: "rectangle",
        x: 200,
        y: 200,
        width: 60,
        height: 40,
        zoom: 1,
        within: null,
        stencil: null,
        exact: true,
        square: true,
      }),
    );
  });

  it("绘图工具单击时发送按下点和零位移，由引擎确定默认尺寸和落点", async () => {
    const { container } = await openEditorWith();
    const { svg, viewport } = canvasNodes(container);

    for (const [label, shape] of [
      ["矩形工具", "rectangle"],
      ["椭圆工具", "ellipse"],
    ] as const) {
      mocks.insertShape.mockClear();
      await pick("形状", label);
      drag(viewport, [300, 300], [301, 301], svg);
      await waitFor(() =>
        expect(mocks.insertShape).toHaveBeenCalledWith({
          shape,
          x: 300,
          y: 300,
          width: 0,
          height: 0,
          zoom: 1,
          within: null,
          stencil: null,
          exact: true,
          square: false,
        }),
      );
      expect(mocks.insertShape).toHaveBeenCalledTimes(1);
      expect(container.querySelector('[data-canvas="draw-preview"]')).toBeNull();
    }
  });

  it("线条工具：拖出去是一条两头没有箭头的直线，起点不钉到压着的图形上", async () => {
    const { container } = await openEditorWith();
    await pick("形状", "线条工具");
    expect(main("形状")).toHaveAttribute("aria-pressed", "true");
    const { svg, viewport } = canvasNodes(container);
    const item = container.querySelector('[data-element-id="e1"]');
    if (!item) throw new Error("场景还没有渲染出来");

    // 压在图形上起拖：线条工具的起点照样是自由点
    pointer(viewport, "down", item, 160, 140);
    pointer(viewport, "move", undefined, 220, 140);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: {
          kind: "connect",
          start: { kind: "free", point: { x: 160, y: 140 } },
          connector: "straight",
          plain: true,
        },
        x: 160,
        y: 140,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 220, 140);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
    await waitFor(() => expect(main("形状")).toHaveAttribute("aria-pressed", "false"));

    // 只点一下不拖：不放线，同样回到选择工具
    await pick("形状", "线条工具");
    mocks.beginGesture.mockClear();
    pointer(viewport, "down", svg, 20, 30);
    pointer(viewport, "up", undefined, 20, 30);
    await settle();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    expect(main("形状")).toHaveAttribute("aria-pressed", "false");
  });

  it("连接线工具：下拉里选的线型、关掉的自动避障都带进手势；默认值不带字段", async () => {
    const { container } = await openEditorWith();
    const { svg, viewport } = canvasNodes(container);

    // 默认（直角、避障）：请求与没有这两个选项时一模一样
    fireEvent.click(main("连接线"));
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

    // 选曲线、关掉自动避障
    await pick("连接线", "曲线连接线");
    await pick("连接线", "自动避障");
    expect(main("连接线")).toHaveAttribute("aria-pressed", "true");
    mocks.beginGesture.mockClear();
    pointer(viewport, "down", svg, 20, 30);
    pointer(viewport, "move", undefined, 80, 30);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: {
          kind: "connect",
          start: { kind: "free", point: { x: 20, y: 30 } },
          connector: "curved",
          avoid: false,
        },
        x: 20,
        y: 30,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 80, 30);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
  });

  it("重复当前工具（F4）：拦下默认行为并记到本地；画完不回选择工具；Esc 退出工具但开关还在", async () => {
    const { container } = await openEditorWith();
    const { svg, viewport } = canvasNodes(container);

    expect(fireEvent.keyDown(window, { key: "F4" })).toBe(false);
    expect(readRepeat()).toBe(true);

    await pick("形状", "椭圆工具");
    drag(viewport, [200, 200], [260, 240], svg);
    await waitFor(() => expect(mocks.insertShape).toHaveBeenCalledTimes(1));
    // 画完还停在绘图工具上，可以接着画
    expect(main("形状")).toHaveAttribute("aria-pressed", "true");
    drag(viewport, [400, 400], [460, 440], svg);
    await waitFor(() => expect(mocks.insertShape).toHaveBeenCalledTimes(2));

    // 下拉里「重复当前工具」打勾
    fireEvent.click(arrow("形状"));
    const menu = await screen.findByRole("menu", { name: "形状" });
    expect(within(menu).getByRole("menuitemcheckbox", { name: "重复当前工具" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(menu).getByText("椭圆工具"));

    // Esc 退出工具：开关本身还开着
    fireEvent.keyDown(window, { key: "Escape" });
    expect(main("形状")).toHaveAttribute("aria-pressed", "false");
    expect(readRepeat()).toBe(true);

    // 再按 F4 关掉
    expect(fireEvent.keyDown(window, { key: "F4" })).toBe(false);
    expect(readRepeat()).toBe(false);
  });

  it("重复当前工具（下拉里打勾）：关掉后画完回到选择工具", async () => {
    const { container } = await openEditorWith();
    const { svg, viewport } = canvasNodes(container);

    await pick("连接线", "重复当前工具");
    expect(readRepeat()).toBe(true);
    await pick("连接线", "重复当前工具");
    expect(readRepeat()).toBe(false);

    await pick("形状", "矩形工具");
    drag(viewport, [200, 200], [260, 240], svg);
    await waitFor(() => expect(mocks.insertShape).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(main("形状")).toHaveAttribute("aria-pressed", "false"));
  });

  it("竖排文本框插入时保留开始页预设，文字方向和样式一起提交", async () => {
    const { container } = await openEditorWith({ selection: null });
    fireEvent.click(main("加粗"));
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    await pick("竖排文本", "在画布上绘制竖排文本");
    const { svg, viewport } = canvasNodes(container);
    drag(viewport, [100, 100], [140, 260], svg);
    await waitFor(() =>
      expect(mocks.insertText).toHaveBeenCalledWith(
        expect.objectContaining({
          style: expect.objectContaining({ bold: true, writing_mode: "vertical_rl" }),
        }),
      ),
    );
    expect(mocks.setTextStyleOf).not.toHaveBeenCalled();
  });

  it("文本工具：按下拖动时只有橡皮筋，松手按拖出来的大小放文本框并进入编辑", async () => {
    const { container } = await openEditorWith();
    // 插入后新文本框处于选中态：编辑器靠「唯一选中的元素」挂出输入框
    mocks.insertText.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect })),
    );
    fireEvent.click(main("文本"));
    const { svg, viewport } = canvasNodes(container);

    pointer(viewport, "down", svg, 100, 100);
    pointer(viewport, "move", undefined, 140, 150);
    expect(mocks.insertText).not.toHaveBeenCalled();
    // 文本框的橡皮筋是矩形的（换成椭圆工具时是椭圆）
    const band = container.querySelector('[data-canvas="draw-preview"] rect');
    expect(band).toHaveAttribute("width", "40");
    expect(band).toHaveAttribute("height", "50");

    pointer(viewport, "up", undefined, 260, 180);
    await waitFor(() =>
      expect(mocks.insertText).toHaveBeenCalledWith({
        x: 100,
        y: 100,
        width: 160,
        height: 80,
        zoom: 1,
      }),
    );
    await waitFor(() =>
      expect(screen.getByRole("textbox", { name: "文字编辑" })).toBeInTheDocument(),
    );
    expect(container.querySelector('[data-canvas="draw-preview"]')).toBeNull();
  });

  it("嵌套选择：点组成员时拾取带 nested、框选也带；关掉后回到整组", async () => {
    const { container } = await openEditorWith();
    const { svg, viewport } = canvasNodes(container);
    const item = container.querySelector('[data-element-id="e1"]');
    if (!item) throw new Error("场景还没有渲染出来");

    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "更多视图选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "嵌套选择" }));
    fireEvent.click(screen.getByRole("tab", { name: "开始" }));
    pointer(viewport, "down", item, 160, 140);
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({
        x: 160,
        y: 140,
        zoom: 1,
        additive: false,
        nested: true,
      }),
    );
    pointer(viewport, "up", undefined, 160, 140);
    await settle();

    // 空白处按下要等拾取回来才知道是框选：挪之前先等它
    mocks.beginGesture.mockClear();
    pointer(viewport, "down", svg, 20, 30);
    await settle();
    pointer(viewport, "move", undefined, 80, 30);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "marquee", nested: true },
        x: 20,
        y: 30,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 80, 30);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());

    // 关掉：拾取不带 nested，框选是普通的
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "更多视图选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "嵌套选择" }));
    fireEvent.click(screen.getByRole("tab", { name: "开始" }));
    mocks.pickAt.mockClear();
    mocks.beginGesture.mockClear();
    pointer(viewport, "down", item, 160, 140);
    await waitFor(() =>
      expect(mocks.pickAt).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, additive: false }),
    );
    pointer(viewport, "up", undefined, 160, 140);
    await settle();
    pointer(viewport, "down", svg, 20, 30);
    await settle();
    pointer(viewport, "move", undefined, 80, 30);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenCalledWith({
        kind: { kind: "marquee" },
        x: 20,
        y: 30,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 80, 30);
    await waitFor(() => expect(mocks.endGesture).toHaveBeenCalled());
  });

  it("格式刷双击锁定：画布换成「套用」光标，套用一次后不收，Esc 解除", async () => {
    const base = sceneWithRect();
    const items = [base.items[0], { ...base.items[0], id: "e2", x: 300 }];
    const { container } = await openEditorWith({ items, selection: selectionOfRect });
    const brush = main("格式刷");
    const { viewport } = canvasNodes(container);
    expect(viewport).not.toHaveClass("cursor-copy");

    fireEvent.doubleClick(brush);
    await waitFor(() => expect(brush).toHaveAttribute("aria-pressed", "true"));
    expect(viewport).toHaveClass("cursor-copy");

    // 全选（含源元素）：只套到别的元素上；锁定的刷子套完还亮着
    mocks.selectAllElements.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({ items, selection: { ...selectionOfRect, ids: ["e1", "e2"] } }),
      ),
    );
    fireEvent.keyDown(window, { key: "a", metaKey: true });
    await waitFor(() =>
      expect(mocks.copyStyle).toHaveBeenCalledWith({ source: "e1", targets: ["e2"], zoom: 1 }),
    );
    await settle();
    expect(brush).toHaveAttribute("aria-pressed", "true");
    expect(viewport).toHaveClass("cursor-copy");

    // Esc 解除：按钮不再高亮，光标还原
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(brush).toHaveAttribute("aria-pressed", "false"));
    expect(viewport).not.toHaveClass("cursor-copy");
  });

  it("格式刷单击（没锁定）：套用一次后自动收起", async () => {
    const base = sceneWithRect();
    const items = [base.items[0], { ...base.items[0], id: "e2", x: 300 }];
    const { container } = await openEditorWith({ items, selection: selectionOfRect });
    const { viewport } = canvasNodes(container);

    fireEvent.click(main("格式刷"));
    await waitFor(() => expect(main("格式刷")).toHaveAttribute("aria-pressed", "true"));
    expect(viewport).toHaveClass("cursor-copy");

    mocks.selectAllElements.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect({ items, selection: { ...selectionOfRect, ids: ["e1", "e2"] } }),
      ),
    );
    fireEvent.keyDown(window, { key: "a", metaKey: true });
    await waitFor(() => expect(mocks.copyStyle).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(main("格式刷")).toHaveAttribute("aria-pressed", "false"));
    expect(viewport).not.toHaveClass("cursor-copy");
  });

  it("对话框：「按类型选择」「选择性粘贴」能打开、能取消；命令替身缺新命令时也不崩", async () => {
    await openEditorWith({
      selection: selectionOfRect,
      doc: { ...sceneWithRect().doc, can_paste: true },
    });

    await pick("选择", "更多选择");
    expect(screen.getByRole("dialog", { name: "按类型选择" })).toBeInTheDocument();
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "按类型选择" })).getByRole("button", {
        name: "取消",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    // 粘贴主体旁边的箭头 → 选择性粘贴：这份替身里没有剪贴板导出，探不到内容
    await pick("粘贴", "选择性粘贴…");
    const pasteDialog = await screen.findByRole("dialog", { name: "选择性粘贴" });
    await waitFor(() =>
      expect(within(pasteDialog).getByText("剪贴板里没有可粘贴的内容。")).toBeInTheDocument(),
    );
    expect(within(pasteDialog).getByRole("button", { name: "确定" })).toBeDisabled();
    fireEvent.click(within(pasteDialog).getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("画到一半按 Esc：这一下作废——橡皮筋收掉、工具退出，松手不落图形", async () => {
    const { container } = await openEditorWith();
    await pick("形状", "矩形工具");
    const { svg, viewport } = canvasNodes(container);

    pointer(viewport, "down", svg, 200, 200);
    pointer(viewport, "move", undefined, 260, 240);
    expect(container.querySelector('[data-canvas="draw-preview"]')).not.toBeNull();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(container.querySelector('[data-canvas="draw-preview"]')).toBeNull();
    expect(main("形状")).toHaveAttribute("aria-pressed", "false");

    // 之后才松手：什么都不落
    pointer(viewport, "up", undefined, 260, 240);
    await settle();
    expect(mocks.insertShape).not.toHaveBeenCalled();
  });

  it("画完之后紧接着的双击不算数：不会再放文本框", async () => {
    const { container } = await openEditorWith();
    await pick("形状", "矩形工具");
    const { svg, viewport } = canvasNodes(container);

    pointer(viewport, "down", svg, 400, 400);
    pointer(viewport, "up", undefined, 400, 400);
    await waitFor(() => expect(mocks.insertShape).toHaveBeenCalledTimes(1));
    await settle();

    // 画的那一下点快了：系统把它认成双击
    fireEvent.doubleClick(viewport, { clientX: 400, clientY: 400 });
    await settle();
    expect(mocks.insertShape).toHaveBeenCalledTimes(1);
    expect(mocks.insertText).not.toHaveBeenCalled();
  });
});

// ---- context menu & status bar ----
describe("右键菜单与状态栏", () => {
  /** 返回场景的命令替身（与上面那组一致，外加按类型选择）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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
  ] as const;

  /** 等已发出的命令替身跑完（拾取返回后状态才跟上）。 */
  const settle = () => act(async () => {});
  const rect = (left: number, top: number, width: number, height: number) =>
    ({
      left,
      top,
      x: left,
      y: top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    }) as DOMRect;
  const pageOf = (index: number) => ({
    id: `p${index + 1}`,
    name: ["页面-1", "流程", "结束"][index] ?? `页面-${index + 1}`,
    index,
    width: 842,
    height: 595,
    background: null,
  });

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    // 显示开关与标尺单位都记在本地：每条用例都从出厂值开始
    for (const key of ["library.categories", "editor.view", "editor.rulerUnit"])
      window.localStorage.removeItem(key);
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  /** 以给定场景打开编辑器：新建与其后的每条命令都回这份场景（需要选中态的用例传 selection）。 */
  async function openEditor(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) mocks[name].mockImplementation(scene);
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  function itemOf(container: HTMLElement) {
    const item = container.querySelector('[data-element-id="e1"]');
    if (!item) throw new Error("场景还没有渲染出来");
    return item;
  }

  function viewportOf(container: HTMLElement) {
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");
    return viewport;
  }

  /** 右键：按下（按钮 2）后在同一点触发 contextmenu，目标就是按下的那个节点。 */
  function rightClick(target: Element, clientX: number, clientY: number) {
    fireEvent.pointerDown(target, { button: 2, buttons: 2, clientX, clientY, pointerId: 9 });
    fireEvent.contextMenu(target, { clientX, clientY });
  }

  /** 把画布视口报成 `width × height`（jsdom 没有布局）；返回恢复函数。 */
  function mockViewport(width: number, height: number) {
    const clientWidth = vi
      .spyOn(HTMLElement.prototype, "clientWidth", "get")
      .mockReturnValue(width);
    const clientHeight = vi
      .spyOn(HTMLElement.prototype, "clientHeight", "get")
      .mockReturnValue(height);
    return () => {
      clientWidth.mockRestore();
      clientHeight.mockRestore();
    };
  }

  /** 页面命令替身收到过的调用（替身按零参函数推断入参，按真实命令的入参类型取）。 */
  const pageCalls = () =>
    mocks.pageAction.mock.calls as unknown as Parameters<typeof PageActionRequest>[];

  /** 三个页面（页面-1 / 流程 / 结束）的场景覆盖项。 */
  const threePages = () => {
    const base = sceneWithRect();
    return { doc: { ...base.doc, page_count: 3 }, pages: [pageOf(0), pageOf(1), pageOf(2)] };
  };

  it("右键图形：先选中它，弹出作用于选择集的图形菜单；剪贴板空着时粘贴置灰，选「删除」发删除命令", async () => {
    const { container } = await openEditor();
    // 拾取回来的是「已选中」的场景：菜单按它建
    mocks.pickAt.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect })),
    );
    rightClick(itemOf(container), 160, 140);
    expect(mocks.pickAt).toHaveBeenCalledWith({ x: 160, y: 140, zoom: 1, additive: false });
    const menu = await screen.findByRole("menu", { name: "图形菜单" });
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    // 快捷键提示与键盘处理共用一张表：macOS 显示 ⌘
    expect(within(menu).getByRole("menuitem", { name: /^剪切/ })).toHaveTextContent("⌘X");
    expect(within(menu).getByRole("menuitem", { name: /^删除/ })).toHaveTextContent("⌫");
    // 剪贴板空着（can_paste 为假）：粘贴置灰，点了也不发命令
    const paste = within(menu).getByRole("menuitem", { name: /^粘贴/ });
    expect(paste).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(paste);
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^删除/ }));
    expect(mocks.deleteSelection).toHaveBeenCalledWith({ zoom: 1 });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("多选时右键其中一个：不重新拾取，菜单作用于整个选择集；全锁定时剪切 / 复制 / 删除置灰", async () => {
    const base = sceneWithRect();
    const selection = { ...selectionOfRect, ids: ["e1", "e2"], all_locked: false, grouped: false };
    const multi = await openEditor({
      items: [base.items[0], { ...base.items[0], id: "e2", x: 300, y: 100 }],
      selection,
    });
    rightClick(itemOf(multi.container), 160, 140);
    expect(mocks.pickAt).not.toHaveBeenCalled();
    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitem", { name: /^删除/ })).toHaveTextContent("删除 (2)");
    expect(within(menu).getByRole("menuitem", { name: "对齐" })).not.toHaveAttribute(
      "aria-disabled",
    );
    expect(within(menu).queryByRole("menuitem", { name: "编辑文本" })).toBeNull();
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    multi.unmount();

    const locked = await openEditor({ selection: { ...selectionOfRect, all_locked: true } });
    rightClick(itemOf(locked.container), 160, 140);
    const lockedMenu = await screen.findByRole("menu");
    for (const name of [/^剪切/, /^复制/, /^删除/]) {
      expect(within(lockedMenu).getByRole("menuitem", { name })).toHaveAttribute(
        "aria-disabled",
        "true",
      );
    }
    expect(within(lockedMenu).getByRole("menuitem", { name: "解除锁定" })).not.toHaveAttribute(
      "aria-disabled",
    );
  });

  it("右键空白处：清空选择并弹画布菜单；粘贴到此处带着落点、按类型选择走 selection_by_kind、显示开关可勾", async () => {
    const base = sceneWithRect();
    const canPaste = { ...base.doc, can_paste: true };
    const { container } = await openEditor({ selection: selectionOfRect, doc: canPaste });
    const viewport = viewportOf(container);
    const page = container.querySelector("svg[data-canvas='page']") as SVGSVGElement;
    // 空白处拾取：什么也没点中，选择集清空
    mocks.pickAt.mockImplementation(() => Promise.resolve(sceneWithRect({ doc: canPaste })));
    rightClick(viewport, 60, 60);
    const menu = await screen.findByRole("menu", { name: "画布菜单" });
    expect(screen.queryByRole("menu", { name: "图形菜单" })).toBeNull();
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    // 勾选项标出当前值
    expect(within(menu).getByRole("menuitemcheckbox", { name: "网格线" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(within(menu).getByRole("menuitemcheckbox", { name: "粘附" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    // 新建的页面默认开着自动扩展
    expect(within(menu).getByRole("menuitemcheckbox", { name: "自动扩展" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(menu).getByRole("menuitem", { name: "页面适应到绘图" })).not.toHaveAttribute(
      "aria-disabled",
    );

    // 粘贴 ▸ 粘贴到此处：落点（文档坐标）带给剪贴板命令，复用命令返回的场景
    mocks.getScene.mockClear();
    expect(within(menu).getByRole("menuitem", { name: /^粘贴/ })).not.toHaveAttribute(
      "aria-disabled",
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: /^粘贴/ }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "粘贴到此处" }));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({
      action: "paste",
      zoom: 1,
      at: { x: 60, y: 60 },
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(mocks.getScene).not.toHaveBeenCalled();

    // 本页仅有形状，连接线入口不可用。
    rightClick(viewport, 60, 60);
    expect(await screen.findByRole("menuitem", { name: "选择所有连接线" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(await screen.findByRole("menuitem", { name: "选择所有形状" }));
    expect(mocks.selectByKind).toHaveBeenCalledWith({ kinds: ["shape"], zoom: 1 });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // 勾上网格线：画布立刻画网格，并记在本地
    expect(container.querySelector("[data-canvas='grid']")).toBeNull();
    rightClick(viewport, 60, 60);
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "网格线" }));
    await waitFor(() => expect(container.querySelector("[data-canvas='grid']")).not.toBeNull());
    expect(JSON.parse(window.localStorage.getItem("editor.view") ?? "{}")).toMatchObject({
      grid: true,
    });

    // 等滚轮到达目标后再点居中，确认精确回到起点。
    const centered = paperOrigin(page).y;
    scrollOneStep(viewport, page, centered);
    rightClick(viewport, 60, 60);
    fireEvent.click(await screen.findByRole("menuitem", { name: "居中" }));
    await waitFor(() => expect(paperOrigin(page).y).toBeCloseTo(centered, 3));
  });

  it("菜单开着：Esc 只关菜单、不清选区，方向键不微调；点外面关闭；关掉后焦点回到画布视口", async () => {
    const { container } = await openEditor({ selection: selectionOfRect });
    const viewport = viewportOf(container);
    rightClick(itemOf(container), 160, 140);
    const menu = await screen.findByRole("menu");
    // 焦点进第一个可用项
    const first = within(menu).getAllByRole("menuitem")[0];
    await waitFor(() => expect(document.activeElement).toBe(first));
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(mocks.arrangeElements).not.toHaveBeenCalled();
    expect(document.activeElement).not.toBe(first);
    // Esc：只关菜单（按键没传到编辑器的快捷键上）
    expect(fireEvent.keyDown(document.activeElement as Element, { key: "Escape" })).toBe(false);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(mocks.setSelection).not.toHaveBeenCalled();
    expect(mocks.deleteSelection).not.toHaveBeenCalled();
    // 焦点还给画布视口
    await waitFor(() => expect(document.activeElement).toBe(viewport));

    // 点外面：关闭
    rightClick(itemOf(container), 160, 140);
    await screen.findByRole("menu");
    fireEvent.pointerDown(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("按住右键在拖动阈值内挪一下再弹菜单：手抖不算拖，菜单照弹", async () => {
    const { container } = await openEditor({ selection: selectionOfRect });
    const item = itemOf(container);
    const viewport = viewportOf(container);
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 9,
    });
    fireEvent.pointerMove(viewport, { buttons: 2, clientX: 162, clientY: 141, pointerId: 9 });
    fireEvent.pointerUp(viewport, {
      button: 2,
      buttons: 0,
      clientX: 162,
      clientY: 141,
      pointerId: 9,
    });
    fireEvent.contextMenu(item, { clientX: 162, clientY: 141 });
    expect(await screen.findByRole("menu", { name: "图形菜单" })).toBeInTheDocument();
  });

  it("contextmenu 在右键按下时就触发的平台：菜单等松开才弹、落在松开处；拖出阈值再松开同样不弹", async () => {
    const { container } = await openEditor({ selection: selectionOfRect });
    const item = itemOf(container);
    const viewport = viewportOf(container);
    // 按下 → contextmenu 来的时候右键还按着（buttons 带着次键）：先挂起
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 9,
    });
    expect(fireEvent.contextMenu(item, { clientX: 160, clientY: 140, buttons: 2 })).toBe(false);
    await settle();
    expect(screen.queryByRole("menu")).toBeNull();
    // 松开：菜单弹出（作用于选择集）
    fireEvent.pointerUp(viewport, {
      button: 2,
      buttons: 0,
      clientX: 162,
      clientY: 141,
      pointerId: 9,
    });
    const menu = await screen.findByRole("menu", { name: "图形菜单" });
    const leftNearRelease = parseFloat((menu as HTMLElement).style.left);
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // 落在松开处：在更右边松开，菜单跟着过去
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 10,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 140, buttons: 2 });
    fireEvent.pointerUp(viewport, {
      button: 2,
      buttons: 0,
      clientX: 460,
      clientY: 140,
      pointerId: 10,
    });
    const further = await screen.findByRole("menu", { name: "图形菜单" });
    expect(parseFloat((further as HTMLElement).style.left)).toBeGreaterThan(leftNearRelease);
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // 按住挪出阈值再松开：不弹
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 11,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 140, buttons: 2 });
    fireEvent.pointerMove(viewport, { buttons: 2, clientX: 190, clientY: 140, pointerId: 11 });
    fireEvent.pointerUp(viewport, {
      button: 2,
      buttons: 0,
      clientX: 190,
      clientY: 140,
      pointerId: 11,
    });
    await settle();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("右键松开后才触发 contextmenu 的平台：没拖就弹、按下时发起的拾取只用一次；拖出阈值再松开不弹", async () => {
    const { container } = await openEditor();
    const item = itemOf(container);
    const viewport = viewportOf(container);
    // 拾取回来的是「已选中」的场景
    mocks.pickAt.mockImplementation(() =>
      Promise.resolve(sceneWithRect({ selection: selectionOfRect })),
    );
    // 没拖：按下 → 松开 → contextmenu，菜单照常弹
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 13,
    });
    fireEvent.pointerUp(viewport, {
      button: 2,
      buttons: 0,
      clientX: 161,
      clientY: 140,
      pointerId: 13,
    });
    expect(screen.queryByRole("menu")).toBeNull();
    expect(fireEvent.contextMenu(item, { clientX: 161, clientY: 140 })).toBe(false);
    expect(await screen.findByRole("menu", { name: "图形菜单" })).toBeInTheDocument();
    expect(mocks.pickAt).toHaveBeenCalledTimes(1);
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // 拖出阈值再松开：不弹
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 14,
    });
    fireEvent.pointerMove(viewport, { buttons: 2, clientX: 190, clientY: 140, pointerId: 14 });
    fireEvent.pointerUp(viewport, {
      button: 2,
      buttons: 0,
      clientX: 190,
      clientY: 140,
      pointerId: 14,
    });
    fireEvent.contextMenu(item, { clientX: 190, clientY: 140 });
    await settle();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("编辑文字时右键：保留输入框的原生菜单，不弹画布菜单", async () => {
    const { container } = await openEditor({ selection: selectionOfRect });
    const viewport = viewportOf(container);
    fireEvent.doubleClick(viewport, { clientX: 160, clientY: 140 });
    const editor = await screen.findByRole("textbox", { name: "文字编辑" });
    // 没有被 preventDefault：浏览器原生的「复制 / 粘贴 / 拼写检查」照常
    expect(fireEvent.contextMenu(editor, { clientX: 160, clientY: 140 })).toBe(true);
    await settle();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("连接线的标注编辑框贴着标注块：左缘钉在文字区、宽度跟着内容长（最长到换行宽度）", async () => {
    const base = sceneWithRect();
    const connector = {
      ...base.items[0],
      id: "c1",
      kind: "connector" as const,
      x: 200,
      y: 100,
      width: 1,
      height: 120,
      path: "M0.5 0 V120",
      fill: null,
      ends: [
        { x: 200.5, y: 100 },
        { x: 200.5, y: 220 },
      ],
      // 竖线的标注块：线右侧 8pt 起、宽 128、一行高
      text_box: { min_x: 8, min_y: 50, max_x: 136, max_y: 72 },
    };
    const { container } = await openEditor({
      items: [connector],
      selection: { ...selectionOfRect, ids: ["c1"] },
    });
    // 回车进入唯一选中元素的文字编辑
    fireEvent.keyDown(window, { key: "Enter" });
    const editor = await screen.findByRole("textbox", { name: "文字编辑" });
    const origin = pagePlacement(0, 0, 1, PAGE, { x: 0, y: 0 }).origin;
    expect(editor.style.left).toBe(`${origin.x + 200 + 8 + 4}px`);
    // 垂直以标注块的中心为准（再 translateY(-50%)）：一行高 22pt 的块，中心在 50 + 11
    expect(editor.style.top).toBe(`${origin.y + 100 + 50 + 11}px`);
    expect(editor.style.maxWidth).toBe("120px");
    expect(editor.style.transform).toBe("translateY(-50%)");
    // 文字区：按块的左缘，宽度是去掉内边距的换行宽度
    expect(container.querySelector("[data-element-id='c1'] text")).toBeNull();
  });

  it("页面标签右键：新建 / 复制 / 删除 / 重命名 / 左移 / 右移；到头的方向与单页时的删除置灰", async () => {
    const view = await openEditor(threePages());
    // 状态栏的页面标签栏（功能区也有自己的 tablist，按无障碍名称取）
    const tabs = within(screen.getByRole("tablist", { name: "页面" })).getAllByRole("tab");
    /** 在标签上弹菜单并选一项，等菜单收起。 */
    const pick = async (tab: HTMLElement, name: string) => {
      fireEvent.contextMenu(tab, { clientX: 300, clientY: 590 });
      fireEvent.click(await screen.findByRole("menuitem", { name }));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    };
    fireEvent.contextMenu(tabs[1], { clientX: 300, clientY: 590 });
    const menu = await screen.findByRole("menu", { name: "页面菜单" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((row) => row.textContent),
    ).toEqual([
      "新建页",
      "删除",
      "复制",
      "重命名",
      "新建分节",
      "将该页另存为",
      "移动至其他文件",
      "左移",
      "右移",
    ]);
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });

    await pick(tabs[1], "复制");
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "duplicate", index: 1 },
      zoom: 1,
    });
    await pick(tabs[1], "删除");
    const confirmDelete = await screen.findByRole("dialog", { name: "删除页面" });
    expect(confirmDelete).toHaveTextContent("流程");
    fireEvent.click(within(confirmDelete).getByRole("button", { name: "删除" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "delete", index: 1 },
      zoom: 1,
    });
    await pick(tabs[1], "左移");
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "move", index: 1, to: 0 },
      zoom: 1,
    });
    await pick(tabs[1], "右移");
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "move", index: 1, to: 2 },
      zoom: 1,
    });
    await pick(tabs[1], "新建页");
    expect(mocks.pageAction).toHaveBeenLastCalledWith({ action: { kind: "add" }, zoom: 1 });

    // 重命名：进入这个标签的内联重命名
    fireEvent.contextMenu(tabs[1], { clientX: 300, clientY: 590 });
    fireEvent.click(await screen.findByRole("menuitem", { name: "重命名" }));
    const input = await screen.findByRole("textbox", { name: "页面" });
    expect(input).toHaveValue("流程");

    // 第一页不能左移、最后一页不能右移
    fireEvent.contextMenu(tabs[0], { clientX: 200, clientY: 590 });
    expect(await screen.findByRole("menuitem", { name: "左移" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });
    fireEvent.contextMenu(tabs[2], { clientX: 400, clientY: 590 });
    expect(await screen.findByRole("menuitem", { name: "右移" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });

    view.unmount();
    // 单页：删除置灰
    await openEditor();
    fireEvent.contextMenu(screen.getByRole("tab", { name: "页面-1" }), {
      clientX: 200,
      clientY: 590,
    });
    expect(await screen.findByRole("menuitem", { name: "删除" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
  });

  it("拖动页面标签排序：过阈值才算拖、拖动画插入位、松开发 Move；没过阈值的按下再松开仍是切换", async () => {
    const { container } = await openEditor(threePages());
    const list = screen.getByRole("tablist", { name: "页面" });
    const tabs = within(list).getAllByRole("tab");
    // jsdom 没有布局：三个标签各 100 宽、从左到右排开
    tabs.forEach((tab, index) => {
      vi.spyOn(tab, "getBoundingClientRect").mockReturnValue(rect(index * 100, 0, 100, 24));
    });
    const mark = () => container.querySelector("[data-page-drop]");

    // 把第 2 个标签（流程）往左拖
    fireEvent.pointerDown(tabs[1], {
      button: 0,
      buttons: 1,
      clientX: 150,
      clientY: 8,
      pointerId: 5,
    });
    fireEvent.pointerMove(list, { buttons: 1, clientX: 148, clientY: 8, pointerId: 5 });
    // 没过阈值：不算拖
    expect(mark()).toBeNull();
    expect(tabs[1]).not.toHaveClass("opacity-50");
    fireEvent.pointerMove(list, { buttons: 1, clientX: 30, clientY: 8, pointerId: 5 });
    // 过了阈值：被拖的标签淡下去，插入位画在第 1 个标签之前
    await waitFor(() => expect(mark()).not.toBeNull());
    expect(tabs[1]).toHaveClass("opacity-50");
    expect(
      (mark()?.compareDocumentPosition(tabs[0]) ?? 0) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // 拖回自己原来的位置：没有插入位（松开也不发命令）
    fireEvent.pointerMove(list, { buttons: 1, clientX: 150, clientY: 8, pointerId: 5 });
    await waitFor(() => expect(mark()).toBeNull());
    fireEvent.pointerMove(list, { buttons: 1, clientX: 30, clientY: 8, pointerId: 5 });
    await waitFor(() => expect(mark()).not.toBeNull());
    fireEvent.pointerUp(list, { button: 0, clientX: 30, clientY: 8, pointerId: 5 });
    expect(mocks.pageAction).toHaveBeenCalledWith({
      action: { kind: "move", index: 1, to: 0 },
      zoom: 1,
    });
    await waitFor(() => expect(mark()).toBeNull());
    expect(tabs[1]).not.toHaveClass("opacity-50");
    // 松开后紧跟的那一下点击不算切换；之后的点击照常
    fireEvent.click(tabs[1]);
    expect(mocks.pageAction).toHaveBeenCalledTimes(1);
    fireEvent.click(tabs[1]);
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "switch", index: 1 },
      zoom: 1,
    });

    // 往右拖过最后一个标签：排到最后
    fireEvent.pointerDown(tabs[0], {
      button: 0,
      buttons: 1,
      clientX: 50,
      clientY: 8,
      pointerId: 6,
    });
    fireEvent.pointerMove(list, { buttons: 1, clientX: 280, clientY: 8, pointerId: 6 });
    await waitFor(() => expect(mark()).not.toBeNull());
    // 插入位在最后一个标签之后
    expect(
      (mark()?.compareDocumentPosition(tabs[2]) ?? 0) & Node.DOCUMENT_POSITION_PRECEDING,
    ).toBeTruthy();
    fireEvent.pointerUp(list, { button: 0, clientX: 280, clientY: 8, pointerId: 6 });
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "move", index: 0, to: 2 },
      zoom: 1,
    });
    await waitFor(() => expect(mark()).toBeNull());

    // 没过阈值的按下再松开：只是一次点击，仍是切换、不发 Move
    fireEvent.pointerDown(tabs[2], {
      button: 0,
      buttons: 1,
      clientX: 250,
      clientY: 8,
      pointerId: 7,
    });
    fireEvent.pointerMove(list, { buttons: 1, clientX: 252, clientY: 8, pointerId: 7 });
    fireEvent.pointerUp(list, { button: 0, clientX: 252, clientY: 8, pointerId: 7 });
    fireEvent.click(tabs[2]);
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "switch", index: 2 },
      zoom: 1,
    });
    expect(pageCalls().filter(([req]) => req.action.kind === "move")).toHaveLength(2);
  });

  it("状态栏：形状数不含连接线；页面下拉显示当前页名并能跳页 / 新建；放映从当前页开始（⇧F5 同）", async () => {
    const base = sceneWithRect();
    const connector = {
      ...base.items[0],
      id: "c1",
      kind: "connector" as const,
      x: 220,
      y: 140,
      width: 80,
      height: 1,
      path: "M0 0.5 H80",
      fill: null,
      ends: [
        { x: 220, y: 140.5 },
        { x: 300, y: 140.5 },
      ],
    };
    const text = { ...base.items[0], id: "t1", kind: "text" as const, x: 40, y: 40 };
    await openEditor({
      items: [base.items[0], connector, text],
      pages: [pageOf(0), pageOf(1)],
      doc: { ...base.doc, page_count: 2, active_page: 1 },
    });
    expect(screen.getByTitle("形状数")).toHaveTextContent("形状数: 2");

    // 「页面 ▾」：文字是当前页名，下拉列出各页（当前页打勾）+ 新建页面
    const pagesButton = screen.getByTitle("选择页面");
    expect(pagesButton).toHaveTextContent("流程");
    fireEvent.click(pagesButton);
    const pagesMenu = await screen.findByRole("menu", { name: "选择页面" });
    expect(within(pagesMenu).getByRole("menuitemcheckbox", { name: "流程" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(pagesMenu).getByRole("menuitemcheckbox", { name: "页面-1" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(pagesMenu).getByRole("menuitemcheckbox", { name: "页面-1" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "switch", index: 0 },
      zoom: 1,
    });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    fireEvent.click(pagesButton);
    fireEvent.click(await screen.findByRole("menuitem", { name: "新建页面" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({ action: { kind: "add" }, zoom: 1 });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());

    // 放映：从当前页开始（当前是第二页，放到最后一页 → 只有 1 页）
    fireEvent.click(screen.getByRole("button", { name: "幻灯片放映" }));
    // 从当前页开始：当前是第二页，放到最后一页，只有 1 页（页名取自页面预览）
    await screen.findByText("1 / 1");
    expect(
      within(screen.getByRole("dialog", { name: "幻灯片演示" })).getByText("页面-2"),
    ).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByText("1 / 1")).not.toBeInTheDocument());
    // ⇧F5 同样从当前页开始
    fireEvent.keyDown(window, { key: "F5", shiftKey: true });
    await screen.findByText("1 / 1");
  });

  it("只读查看：状态栏「新建页面」、页面菜单里改页面的项、双击改名与拖动排序都不可用；切页、另存为与放映照常", async () => {
    const { container } = await openEditor({ ...threePages(), read_only: true });
    // 状态栏的「+」置灰
    expect(screen.getByRole("button", { name: "新建页面" })).toBeDisabled();
    const list = screen.getByRole("tablist", { name: "页面" });
    const tabs = within(list).getAllByRole("tab");
    // 标签上没有删除按钮；双击不进改名
    expect(container.querySelector("[data-page-close]")).toBeNull();
    fireEvent.doubleClick(tabs[1]);
    expect(screen.queryByRole("textbox", { name: "页面" })).not.toBeInTheDocument();

    // 拖动排序不响应：过阈值也不画插入位、不发 Move
    tabs.forEach((tab, index) => {
      vi.spyOn(tab, "getBoundingClientRect").mockReturnValue(rect(index * 100, 0, 100, 24));
    });
    fireEvent.pointerDown(tabs[1], { button: 0, buttons: 1, clientX: 150, clientY: 8, pointerId: 5 });
    fireEvent.pointerMove(list, { buttons: 1, clientX: 30, clientY: 8, pointerId: 5 });
    fireEvent.pointerUp(list, { button: 0, clientX: 30, clientY: 8, pointerId: 5 });
    expect(container.querySelector("[data-page-drop]")).toBeNull();
    expect(pageCalls().filter(([req]) => req.action.kind === "move")).toHaveLength(0);

    // 页面标签右键：改页面的项置灰，「将该页另存为」照常
    fireEvent.contextMenu(tabs[1], { clientX: 300, clientY: 590 });
    const menu = await screen.findByRole("menu", { name: "页面菜单" });
    const rows = within(menu).getAllByRole("menuitem");
    expect(
      rows.filter((row) => row.getAttribute("aria-disabled") === "true").map((row) => row.textContent),
    ).toEqual(["新建页", "删除", "复制", "重命名", "新建分节", "移动至其他文件", "左移", "右移"]);
    expect(within(menu).getByRole("menuitem", { name: "将该页另存为" })).not.toHaveAttribute(
      "aria-disabled",
      "true",
    );
    await act(async () => {
      fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    });

    // 跳页下拉：跳页照常，里面的「新建页面」置灰
    fireEvent.click(screen.getByTitle("选择页面"));
    const pagesMenu = await screen.findByRole("menu", { name: "选择页面" });
    expect(within(pagesMenu).getByRole("menuitem", { name: "新建页面" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(within(pagesMenu).getByRole("menuitemcheckbox", { name: "流程" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({ action: { kind: "switch", index: 1 }, zoom: 1 });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    // 点标签切页照常
    fireEvent.click(tabs[2]);
    expect(mocks.pageAction).toHaveBeenLastCalledWith({ action: { kind: "switch", index: 2 }, zoom: 1 });
    // 除了切页没有别的页面命令
    expect(pageCalls().map(([req]) => req.action.kind)).toEqual(["switch", "switch"]);

    // 放映照常
    fireEvent.click(screen.getByRole("button", { name: "幻灯片放映" }));
    await screen.findByText("1 / 3");
    fireEvent.keyDown(window, { key: "Escape" });
  });

  it("状态栏缩放下拉：档位标出当前值，选 150% 滑杆跟着走；页宽 / 整页 / 实际大小回到适配值", async () => {
    await openEditor();
    const slider = screen.getByRole("slider", { name: "缩放" });
    fireEvent.click(screen.getByRole("button", { name: "缩放" }));
    const menu = await screen.findByRole("menu", { name: "缩放菜单" });
    const presets = within(menu).getAllByRole("menuitemcheckbox");
    // 档位与功能区「缩放」下拉共用一张表（含 125%）
    expect(presets.map((row) => row.textContent)).toEqual([
      "400%",
      "200%",
      "150%",
      "125%",
      "100%",
      "75%",
      "50%",
      "25%",
    ]);
    expect(within(menu).getByRole("menuitemcheckbox", { name: "100%" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(menu).getByRole("menuitem", { name: "页宽" })).toBeInTheDocument();
    expect(within(menu).getByRole("menuitem", { name: "实际大小" })).toBeInTheDocument();
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "150%" }));
    await waitFor(() => expect(slider).toHaveValue("150"));
    // 再开：150% 标出当前值；选「实际大小」回到 100%
    fireEvent.click(screen.getByRole("button", { name: "缩放" }));
    const again = await screen.findByRole("menu", { name: "缩放菜单" });
    expect(within(again).getByRole("menuitemcheckbox", { name: "150%" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(again).getByRole("menuitem", { name: "实际大小" }));
    await waitFor(() => expect(slider).toHaveValue("100"));
    // 页宽 / 整页：画布没量出尺寸时按 100% 算
    for (const name of ["页宽", "整页"]) {
      fireEvent.click(screen.getByRole("button", { name: "缩放" }));
      fireEvent.click(await screen.findByRole("menuitem", { name }));
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
      await waitFor(() => expect(slider).toHaveValue("100"));
    }
  });

  it("取色色带：点色块设填充，⇧ + 点设线条；只有连接线时只能改线条；空选区禁用；作用范围与色带设置", async () => {
    const base = sceneWithRect();
    const color = COLOR_BAND[0];
    const selected = await openEditor({ selection: selectionOfRect });
    const band = (container: HTMLElement) =>
      container.querySelector('[role="group"][aria-label="快速取色"]') as HTMLElement;
    const swatch = (container: HTMLElement, hex: string) =>
      within(band(container)).getByRole("button", { name: hex });
    const style = (patch: Record<string, unknown>) => ({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      zoom: 1,
      ...patch,
    });

    // 单击：填充
    fireEvent.click(swatch(selected.container, color));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      style({ fill: { kind: "solid", color, opacity: 1, gradient: null } }),
    );
    // ⇧ + 单击：线条色
    fireEvent.click(swatch(selected.container, color), { shiftKey: true });
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      style({ stroke: { color, width: null, dash: null } }),
    );
    // 单独选择线条后不需要按住 ⇧
    fireEvent.click(within(band(selected.container)).getByRole("button", { name: "作用范围" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "线条" }));
    fireEvent.click(swatch(selected.container, COLOR_BAND[1]));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      style({ stroke: { color: COLOR_BAND[1], width: null, dash: null } }),
    );
    // 作用范围：填充和线条
    fireEvent.click(within(band(selected.container)).getByRole("button", { name: "作用范围" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "填充和线条" }));
    fireEvent.click(swatch(selected.container, color));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      style({
        fill: { kind: "solid", color, opacity: 1, gradient: null },
        stroke: { color, width: null, dash: null },
      }),
    );
    // 作用范围：文本 → 改文字色
    fireEvent.click(within(band(selected.container)).getByRole("button", { name: "作用范围" }));
    fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "文本" }));
    fireEvent.click(swatch(selected.container, color));
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: { ...emptyTextPatch, color },
      zoom: 1,
    });
    // 色带设置与作用范围共用左端菜单
    fireEvent.click(within(band(selected.container)).getByRole("button", { name: "作用范围" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "色带设置" }));
    expect(await screen.findByRole("dialog", { name: "选项" })).toBeInTheDocument();
    selected.unmount();

    // 只有连接线：没有填充可设，点一下改的是线条色
    const connector = {
      ...base.items[0],
      id: "c1",
      kind: "connector" as const,
      x: 220,
      y: 140,
      width: 80,
      height: 1,
      path: "M0 0.5 H80",
      fill: null,
      ends: [
        { x: 220, y: 140.5 },
        { x: 300, y: 140.5 },
      ],
    };
    const lineOnly = await openEditor({
      items: [connector],
      selection: { ...selectionOfRect, ids: ["c1"] },
    });
    fireEvent.click(swatch(lineOnly.container, color));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      style({ stroke: { color, width: null, dash: null } }),
    );
    lineOnly.unmount();

    // 空选区：色块只读，点了也不发命令
    const empty = await openEditor();
    const swatches = within(band(empty.container)).getAllByRole("button", {
      name: /^#[0-9a-f]{6}$/,
    });
    expect(swatches).toHaveLength(COLOR_BAND.length);
    for (const button of swatches) expect(button).toBeDisabled();
  });

  it("标尺：默认毫米，左上角小方格切换单位并记在本地；竖标尺的数字竖着排", async () => {
    const restore = mockViewport(1000, 700);
    const first = await openEditor();
    try {
      // 视口 1000×700：实际大小下两侧各裁去约 16mm
      const labels = () =>
        [...first.container.querySelectorAll('[data-canvas="ruler-h"] text')].map(
          (node) => node.textContent,
        );
      const unitButton = screen.getByRole("button", { name: "标尺单位" });
      expect(unitButton).toHaveTextContent("mm");
      // 毫米：数字每 10 一格，显示 20 到 280 毫米
      expect(labels()[0]).toBe("20");
      expect(labels().at(-1)).toBe("280");
      expect(labels().at(-2)).toBe("270");
      expect(window.localStorage.getItem("editor.rulerUnit")).toBe("mm");

      // 切到英寸：数字每半英寸一格
      fireEvent.click(unitButton);
      fireEvent.click(await screen.findByRole("menuitemcheckbox", { name: "英寸" }));
      expect(unitButton).toHaveTextContent("in");
      expect(labels().at(-1)).toBe("11");
      expect(window.localStorage.getItem("editor.rulerUnit")).toBe("in");
      // 竖标尺：数字旋转 90°
      const vertical = first.container.querySelector('[data-canvas="ruler-v"] text');
      expect(vertical?.getAttribute("transform")).toMatch(/^rotate\(-90 /);

      // 关掉文档再打开：还是英寸
      first.unmount();
      await openEditor();
      expect(screen.getByRole("button", { name: "标尺单位" })).toHaveTextContent("in");
    } finally {
      restore();
    }
  });

  it("专注模式：保留快捷工具，Esc 或 ⌃⌘F 退出，选择集不动", async () => {
    const restore = mockViewport(1000, 700);
    const { container } = await openEditor({ selection: selectionOfRect });
    try {
      const focus = screen.getByRole("button", { name: "专注模式" });
      expect(focus).toHaveAttribute("aria-pressed", "false");
      expect(focus).toHaveAttribute("title", "进入专注模式（⌃⌘F）");
      fireEvent.click(focus);
      // 功能区、符号库面板、右侧图标条、状态栏都不画，画布还在
      await waitFor(() => expect(document.querySelector("[data-focus-mode]")).not.toBeNull());
      expect(screen.queryByRole("tab", { name: "开始" })).toBeNull();
      expect(screen.queryByRole("complementary", { name: "符号" })).toBeNull();
      expect(screen.queryByRole("tablist", { name: "页面" })).toBeNull();
      expect(screen.queryByRole("button", { name: "专注模式" })).toBeNull();
      expect(container.querySelector("[data-canvas-viewport]")).not.toBeNull();
      const tools = within(screen.getByRole("toolbar", { name: "专注模式" }));
      expect(tools.getByRole("button", { name: "快速形状" })).toBeEnabled();
      expect(tools.getByRole("textbox", { name: "字号" })).toBeEnabled();
      fireEvent.click(tools.getByRole("button", { name: "缩小工具栏" }));
      expect(tools.queryByRole("textbox", { name: "字号" })).toBeNull();
      expect(tools.getByRole("button", { name: "退出专注模式" })).toBeEnabled();
      // Esc：只退出专注模式，不清选择
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.getByRole("tab", { name: "开始" })).toBeInTheDocument());
      expect(mocks.setSelection).not.toHaveBeenCalled();
      expect(document.querySelector("[data-focus-mode]")).toBeNull();
      // ⌃⌘F：进，再按一次出
      fireEvent.keyDown(window, { key: "f", ctrlKey: true, metaKey: true });
      await waitFor(() => expect(document.querySelector("[data-focus-mode]")).not.toBeNull());
      // 同一个按键不能把「查找和替换」也打开（⌘F 才是查找）
      expect(screen.queryByRole("dialog", { name: "查找和替换" })).toBeNull();
      fireEvent.keyDown(window, { key: "f", ctrlKey: true, metaKey: true });
      await waitFor(() => expect(document.querySelector("[data-focus-mode]")).toBeNull());
    } finally {
      restore();
    }
  });

  it("页面导航器：开关控制小窗；视口框按当前平移画，在里面拖动就平移画布", async () => {
    const restore = mockViewport(1000, 700);
    const { container } = await openEditor({ selection: selectionOfRect });
    try {
      const zoom = ACTUAL_SIZE;
      const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
      const page = container.querySelector("svg[data-canvas='page']") as SVGSVGElement;
      expect(document.querySelector("[data-page-navigator]")).toBeNull();
      const toggle = screen.getByRole("button", { name: "页面导航" });
      fireEvent.click(toggle);
      const nav = await screen.findByRole("group", { name: "页面导航器" });
      expect(toggle).toHaveAttribute("aria-pressed", "true");
      // 视口框：此刻看得见的范围（页面坐标）
      const frame = nav.querySelector("[data-navigator-viewport]");
      const visible = viewportRect(1000, 700, zoom, home);
      expect(Number(frame?.getAttribute("x"))).toBeCloseTo(visible.min_x, 6);
      expect(Number(frame?.getAttribute("y"))).toBeCloseTo(visible.min_y, 6);
      expect(Number(frame?.getAttribute("width"))).toBeCloseTo(visible.max_x - visible.min_x, 6);
      // 缩略图：当前页的每个渲染项都画一笔
      expect(nav.querySelectorAll("[data-navigator-content] > *")).toHaveLength(1);

      // 在小窗里按住视口框往右拖 10px：视口跟着往右走
      const svg = nav.querySelector("svg") as SVGSVGElement;
      vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(rect(500, 500, 192, 144));
      const world = navigatorWorld(1000, 700, zoom, PAGE, { x: 0, y: 0 });
      const fit = fitBounds(world, 192, 144, 6);
      const toPage = (clientX: number, clientY: number) => ({
        x: world.min_x + (clientX - 500 - fit.left) / fit.scale,
        y: world.min_y + (clientY - 500 - fit.top) / fit.scale,
      });
      const grab = toPage(596, 572);
      const drop = toPage(606, 572);
      const center = {
        x: (visible.min_x + visible.max_x) / 2,
        y: (visible.min_y + visible.max_y) / 2,
      };
      fireEvent.pointerDown(svg, {
        button: 0,
        buttons: 1,
        clientX: 596,
        clientY: 572,
        pointerId: 3,
      });
      fireEvent.pointerMove(svg, { buttons: 1, clientX: 606, clientY: 572, pointerId: 3 });
      const expected = pagePlacement(
        1000,
        700,
        zoom,
        PAGE,
        panCenteredAt(1000, 700, zoom, PAGE, {
          x: drop.x + center.x - grab.x,
          y: drop.y + center.y - grab.y,
        }),
      ).origin;
      await waitFor(() => {
        expect(paperOrigin(page).x).toBeCloseTo(expected.x, 3);
        expect(paperOrigin(page).y).toBeCloseTo(expected.y, 3);
      });
      // 抓着视口框拖：保持抓取点，垂直方向没动
      expect(paperOrigin(page).y).toBeCloseTo(home.y, 3);
      fireEvent.pointerUp(svg, { button: 0, clientX: 606, clientY: 572, pointerId: 3 });
      // 松开后再动指针：不再平移
      fireEvent.pointerMove(svg, { buttons: 0, clientX: 646, clientY: 572, pointerId: 3 });
      expect(paperOrigin(page).x).toBeCloseTo(expected.x, 3);

      // 再点一次开关：收起
      fireEvent.click(toggle);
      await waitFor(() => expect(screen.queryByRole("group", { name: "页面导航器" })).toBeNull());
    } finally {
      restore();
    }
  });

  it("底部预览和右下角导航器独立开关，Esc 只收起预览", async () => {
    mockViewport(1000, 700);
    await openEditor({ selection: selectionOfRect });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    const toggle = screen.getByRole("button", { name: "页面预览" });
    const footerToggle = screen.getByRole("button", { name: "切换页面预览" });
    expect(footerToggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(footerToggle);
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("menu", { name: "选择页面" })).toBeNull();
    fireEvent.click(toggle);
    expect(footerToggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(toggle);
    expect(footerToggle).toHaveAttribute("aria-pressed", "true");
    const strip = await screen.findByRole("region", { name: "页面预览" });
    expect(strip.querySelector('[aria-current="page"] svg')).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "页面导航器" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "更多视图选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "页面导航" }));
    expect(await screen.findByRole("group", { name: "页面导航器" })).toBeInTheDocument();
    fireEvent.keyDown(strip, { key: "Escape" });
    expect(strip).not.toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(screen.getByRole("button", { name: "页面导航" }));
    expect(screen.queryByRole("group", { name: "页面导航器" })).toBeNull();
  });

  it("页面多了：标签区可收缩（右侧控件仍在），溢出时两端出滚动箭头", async () => {
    const pages = Array.from({ length: 20 }, (_, index) => ({
      ...pageOf(0),
      id: `p${index + 1}`,
      name: `页面-${index + 1}`,
      index,
    }));
    const base = sceneWithRect();
    await openEditor({ pages, doc: { ...base.doc, page_count: 20 } });
    const list = screen.getByRole("tablist", { name: "页面" });
    expect(within(list).getAllByRole("tab")).toHaveLength(20);
    expect(list).toHaveClass("overflow-x-hidden");
    expect(list.parentElement).toHaveClass("min-w-0");
    expect(screen.getByTitle("形状数")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "整页" })).toBeInTheDocument();
    // jsdom 量不出溢出：不出箭头
    expect(screen.queryByRole("button", { name: "向左滚动页面标签" })).toBeNull();
  });
});

// ---- multi-document tabs ----

/** 场景替身的原始类型（`sceneWithRect()` 的返回值，字段是松散的）。 */
type LooseScene = ReturnType<typeof sceneWithRect>;

/**
 * 多文档用例的引擎替身：按后端 `doc_restore` / `doc_new` / `doc_list` / `doc_open` / `doc_close` 的语义记账——
 * 开着的按打开先后排前面（就是标签条的顺序），收起的在后；切到一份文档它就成了当前文档，收起的重新打开
 * 排到标签条最后；关标签时没画过的空白文档直接删掉、其余只是收起；关的是当前文档时接棒给前一个
 * （它排最前就是后一个），一个都不剩就没有场景；关的不是当前文档时场景为 null。
 * 新建的文档 id 是 d1、d2…，页数跟序号相同（状态栏的页面标签数能认出编辑器里是哪一份）。
 */
function fakeDocEngine() {
  interface Rec {
    id: string;
    title: string;
    updated_at: number;
    /** 从空白模板建出来、一笔没画：关标签时直接删掉。 */
    blank: boolean;
    pages: number;
  }
  let seq = 0;
  let clock = 1_700_000_000_000;
  const all = new Map<string, Rec>();
  /** 开着的文档，按打开先后。 */
  const open: string[] = [];
  let current: string | null = null;

  const meta = (rec: Rec, isOpen: boolean): DocumentMeta => ({
    id: rec.id,
    title: rec.title,
    page_count: rec.pages,
    updated_at: BigInt(rec.updated_at),
    open: isOpen,
    tags: [],
  });
  const list = (): DocumentMeta[] => [
    ...open.map((id) => meta(all.get(id)!, true)),
    ...[...all.values()]
      .filter((rec) => !open.includes(rec.id))
      .sort((a, b) => b.updated_at - a.updated_at)
      .map((rec) => meta(rec, false)),
  ];
  const sceneOf = (id: string): SceneDto => {
    const base = sceneWithRect();
    const rec = all.get(id)!;
    return {
      ...base,
      doc: { ...base.doc, id, title: rec.title, page_count: rec.pages },
      pages: Array.from({ length: rec.pages }, (_, index) => ({
        ...base.page,
        id: `${id}-p${index + 1}`,
        name: `页面-${index + 1}`,
        index,
      })),
    } as unknown as SceneDto;
  };
  const missing = (id: string) => Promise.reject(new IpcError("not_found", `文档 ${id} 不存在`));

  return {
    /** 预置一份库里已有的文档：返回它的 id（s1、s2…）。 */
    seed({ title, open: isOpen = false }: { title: string; open?: boolean }): string {
      const id = `s${++seq}`;
      all.set(id, { id, title, updated_at: ++clock, blank: false, pages: 1 });
      if (isOpen) open.push(id);
      return id;
    },
    /** 在这份文档上画了一笔：之后关标签只是收起，不删。 */
    draw(id: string) {
      all.get(id)!.blank = false;
      all.get(id)!.updated_at = ++clock;
    },
    current: () => current,
    install() {
      mocks.restoreDocument.mockImplementation(() => {
        // 标签条上最后打开的那一个；一条都没有就没有可恢复的现场
        const latest = open.at(-1);
        if (!latest) return Promise.resolve(null);
        current = latest;
        return Promise.resolve(sceneOf(latest));
      });
      mocks.newDocument.mockImplementation((...args: unknown[]) => {
        const req = args[0] as NewDocRequest | undefined;
        const n = ++seq;
        const id = `d${n}`;
        all.set(id, {
          id,
          title: req?.title ?? "未命名文档",
          updated_at: ++clock,
          blank: true,
          pages: n,
        });
        open.push(id);
        current = id;
        return Promise.resolve(sceneOf(id) as unknown as LooseScene);
      });
      // 纸面就绪后首次适配会按新缩放取场景，和真实引擎一样返回当前文档。
      mocks.getScene.mockImplementation(() =>
        current ? Promise.resolve(sceneOf(current) as unknown as LooseScene) : missing(""),
      );
      mocks.docList.mockImplementation(() => Promise.resolve(list()));
      mocks.docOpen.mockImplementation((req) => {
        if (!all.has(req.id)) return missing(req.id);
        if (current !== req.id) {
          // 原本没开的排到标签条最后；已经开着的只是切过去看，先后不变
          if (!open.includes(req.id)) open.push(req.id);
          current = req.id;
        }
        return Promise.resolve({ scene: sceneOf(req.id), docs: list() });
      });
      mocks.docClose.mockImplementation((req) => {
        const rec = all.get(req.id);
        if (!rec) return missing(req.id);
        // 标签都收起；没画过的空白文档连库里的记录一起删掉
        const position = open.indexOf(req.id);
        open.splice(position, 1);
        if (rec.blank) all.delete(req.id);
        let scene: SceneDto | null = null;
        if (current === req.id) {
          const rest = open.filter((id) => id !== req.id);
          const neighbour =
            rest.find((id) => id === req.successor_id) ?? rest[Math.max(0, position - 1)];
          current = neighbour ?? null;
          scene = neighbour ? sceneOf(neighbour) : null;
        }
        return Promise.resolve({ docs: list(), scene });
      });
    },
  };
}

describe("多文档标签条", () => {
  let engine: ReturnType<typeof fakeDocEngine>;

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const key of [
      "editor.panel",
      "editor.view",
      "library.categories",
      "editor.ribbonCollapsed",
      "editor.tabOrder",
    ]) {
      window.localStorage.removeItem(key);
    }
    // mockReset 回到各替身最初的实现，再把多文档的几个换成按引擎语义记账的替身
    for (const fn of Object.values(mocks)) fn.mockReset();
    engine = fakeDocEngine();
    engine.install();
  });

  const homeTab = () =>
    within(screen.getByRole("tablist", { name: "文档标签" })).getByRole("tab", {
      name: "首页",
    });
  /** 文档标签（不含首页），按标签条顺序。 */
  const docTabs = () =>
    within(screen.getByRole("tablist", { name: "文档标签" }))
      .getAllByRole("tab")
      .filter((tab) => tab.hasAttribute("aria-label"));
  /** 第 n 份新建的文档的标签（新建顺序，从 1 数）。 */
  const docTab = (n: number) => docTabs()[n - 1];
  /** 某个标签上的关闭按钮。 */
  const closeOn = (tab: HTMLElement) => within(tab).getByRole("button", { name: /^关闭「/ });
  /** 状态栏的页面标签：页数跟文档序号相同，用它认出编辑器里是哪一份。 */
  const pageTabs = () => within(screen.getByRole("tablist", { name: "页面" })).getAllByRole("tab");
  /** 点标题栏的「+」新建一份：等标签条上多出它、场景到位（撤销可用）。 */
  async function newDoc() {
    const before = docTabs().length;
    fireEvent.click(screen.getByRole("button", { name: "新建文档" }));
    await waitFor(() => expect(docTabs()).toHaveLength(before + 1));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
  }
  /** 从干净的首页开始连着新建 `count` 份：之后当前的是最后新建的那一份。 */
  async function newDocs(count: number) {
    render(<App />);
    for (let n = 1; n <= count; n += 1) await newDoc();
  }

  it("Ctrl+Tab / Ctrl+Shift+Tab 在标签之间切换，Ctrl+W 关掉当前标签", async () => {
    await newDocs(3);
    // 当前是最后新建的那一份；Ctrl+Tab 往后切（循环到第一份）
    expect(docTab(3)).toHaveAttribute("aria-selected", "true");
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    await waitFor(() => expect(docTab(1)).toHaveAttribute("aria-selected", "true"));
    // Ctrl+Shift+Tab 往回切
    fireEvent.keyDown(window, { key: "Tab", ctrlKey: true, shiftKey: true });
    await waitFor(() => expect(docTab(3)).toHaveAttribute("aria-selected", "true"));
    // Ctrl+W 收起当前标签
    fireEvent.keyDown(window, { key: "w", ctrlKey: true });
    await waitFor(() => expect(docTabs()).toHaveLength(2));
    expect(docTabs().some((tab) => tab.getAttribute("data-doc-id") === "d3")).toBe(false);
  });

  it("拖动标签排序：拖到别的标签上就换到那个位置（按本地偏好保存）", async () => {
    await newDocs(3);
    const dt = {
      data: {} as Record<string, string>,
      types: [] as string[],
      effectAllowed: "move",
      dropEffect: "move",
      setData(type: string, value: string) {
        this.data[type] = value;
        if (!this.types.includes(type)) this.types.push(type);
      },
      getData(type: string) {
        return this.data[type] ?? "";
      },
    };
    fireEvent.dragStart(docTab(1), { dataTransfer: dt });
    fireEvent.drop(docTab(3), { dataTransfer: dt });
    await waitFor(() =>
      expect(docTabs().map((tab) => tab.getAttribute("data-doc-id"))).toEqual(["d2", "d3", "d1"]),
    );
    fireEvent.click(docTab(3));
    await waitFor(() => expect(pageTabs()).toHaveLength(1));
    fireEvent.click(closeOn(docTab(3)));
    await waitFor(() => expect(docTabs()).toHaveLength(2));
    expect(docTab(2)).toHaveAttribute("aria-selected", "true");
    expect(pageTabs()).toHaveLength(3);
  });

  it("「+」新建一个文档：标签条多一个标签并切过去，默认标题按界面语言交给引擎", async () => {
    render(<App />);
    expect(docTabs()).toHaveLength(0);
    expect(homeTab()).toHaveAttribute("aria-selected", "true");

    await newDoc();
    // 文档标题引擎只存建文档时给它的那一份：前端按当前界面语言传
    expect(mocks.newDocument).toHaveBeenCalledWith({ template: null, title: "未命名文档" });
    expect(docTab(1)).toHaveAttribute("aria-label", "未命名文档");
    expect(docTab(1)).toHaveAttribute("aria-selected", "true");
    expect(homeTab()).toHaveAttribute("aria-selected", "false");
    expect(engine.current()).toBe("d1");
  });

  it("界面是英文时，默认标题跟着是英文", async () => {
    await changeLanguage("en");
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "New" }));
    expect(mocks.newDocument).toHaveBeenCalledWith({
      template: null,
      title: "Untitled document",
    });
  });

  it("点标签切到那一份（doc_open 带对的 id）；它已是当前文档时不再往返", async () => {
    await newDocs(1);
    // 新建第二份：原来那份还开着、留在标签条上，当前是新建的这份
    await newDoc();
    expect(docTabs().map((tab) => tab.getAttribute("aria-selected"))).toEqual(["false", "true"]);
    expect(pageTabs()).toHaveLength(2);
    mocks.docOpen.mockClear();

    fireEvent.click(docTab(1));
    // 带上的缩放是编辑器当时的缩放（新文档可能已经整页适配过，不一定是 1）
    await waitFor(() =>
      expect(mocks.docOpen).toHaveBeenCalledWith({ id: "d1", zoom: expect.any(Number) }),
    );
    expect(docTab(1)).toHaveAttribute("aria-selected", "true");
    expect(docTab(2)).toHaveAttribute("aria-selected", "false");
    await waitFor(() => expect(pageTabs()).toHaveLength(1));

    // 已经在看的那一份再点一次：引擎里它就是当前文档，不发 doc_open
    fireEvent.click(docTab(1));
    expect(mocks.docOpen).toHaveBeenCalledTimes(1);

    // 回首页（文档都还开着），再点当前文档的标签：同样不往返，直接回编辑器
    fireEvent.click(homeTab());
    expect(homeTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(docTabs()).toHaveLength(2);
    expect(screen.queryByRole("button", { name: "撤销" })).not.toBeInTheDocument();
    fireEvent.click(docTab(1));
    expect(screen.getByRole("button", { name: "撤销" })).toBeInTheDocument();
    expect(homeTab()).toHaveAttribute("aria-selected", "false");
    expect(mocks.docOpen).toHaveBeenCalledTimes(1);
  });

  it("关当前标签：引擎接棒给前一个，编辑器就地换到它", async () => {
    await newDocs(3);
    expect(pageTabs()).toHaveLength(3);

    fireEvent.click(closeOn(docTab(3)));
    await waitFor(() =>
      expect(mocks.docClose).toHaveBeenCalledWith({
        id: "d3",
        successor_id: "d2",
        zoom: expect.any(Number),
      }),
    );
    await waitFor(() => expect(docTabs()).toHaveLength(2));
    expect(docTab(2)).toHaveAttribute("aria-selected", "true");
    // 编辑器里已经是接棒的 d2（它的页数是 2），不是还停在 d3
    await waitFor(() => expect(pageTabs()).toHaveLength(2));
    expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled();
  });

  it("关掉最后一个标签：回到首页，标签条上只剩首页标签", async () => {
    await newDocs(1);

    fireEvent.click(closeOn(docTab(1)));
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument(),
    );
    expect(docTabs()).toHaveLength(0);
    expect(homeTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.queryByRole("button", { name: "撤销" })).not.toBeInTheDocument();
  });

  it("关的不是当前标签：现场不动——不切文档、不重新取场景", async () => {
    await newDocs(2);
    mocks.docOpen.mockClear();
    mocks.getScene.mockClear();

    fireEvent.click(closeOn(docTab(1)));
    // 带上的缩放是编辑器当时的缩放（新文档可能已经整页适配过，不一定是 1）
    await waitFor(() =>
      expect(mocks.docClose).toHaveBeenCalledWith({ id: "d1", zoom: expect.any(Number) }),
    );
    await waitFor(() => expect(docTabs()).toHaveLength(1));
    // 剩下的是 d2，仍是当前文档；编辑器里也还是它
    expect(docTab(1)).toHaveAttribute("aria-label", "未命名文档");
    expect(docTab(1)).toHaveAttribute("aria-selected", "true");
    expect(pageTabs()).toHaveLength(2);
    expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled();
    expect(mocks.docOpen).not.toHaveBeenCalled();
    expect(mocks.getScene).not.toHaveBeenCalled();
  });

  it("停在首页时关掉当前文档：接棒的那一份成为当前文档，界面仍停在首页", async () => {
    await newDocs(2);
    fireEvent.click(homeTab());

    fireEvent.click(closeOn(docTab(2)));
    await waitFor(() => expect(docTabs()).toHaveLength(1));
    expect(homeTab()).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    // 引擎里接棒的 d1 已是当前文档：点它不用往返
    mocks.docOpen.mockClear();
    fireEvent.click(docTab(1));
    expect(screen.getByRole("button", { name: "撤销" })).toBeInTheDocument();
    expect(mocks.docOpen).not.toHaveBeenCalled();
  });

  it("启动时恢复上次开着的文档：标签出现、界面停在首页；点它直接回编辑器", async () => {
    engine.seed({ title: "上次的流程图", open: true });
    render(<App />);

    const tab = await screen.findByRole("tab", { name: "上次的流程图" });
    expect(homeTab()).toHaveAttribute("aria-selected", "true");
    expect(tab).toHaveAttribute("aria-selected", "false");
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(mocks.restoreDocument).toHaveBeenCalledTimes(1);
    expect(mocks.newDocument).not.toHaveBeenCalled();

    fireEvent.click(tab);
    expect(screen.getByRole("button", { name: "撤销" })).toBeInTheDocument();
    expect(tab).toHaveAttribute("aria-selected", "true");
    // 恢复出来的那份在引擎里已是当前文档：不发 doc_open
    expect(mocks.docOpen).not.toHaveBeenCalled();
  });

  it("启动恢复迟到时，不把已新建的文档换回旧画布", async () => {
    engine.seed({ title: "旧文件", open: true });
    const restore = mocks.restoreDocument.getMockImplementation()!;
    let resume!: () => void;
    const delay = new Promise<void>((resolve) => {
      resume = resolve;
    });
    mocks.restoreDocument.mockImplementationOnce(async () => {
      const restored = await restore();
      await delay;
      return restored;
    });
    render(<App />);
    await screen.findByRole("tab", { name: "旧文件" });
    await newDoc();
    expect(pageTabs()).toHaveLength(2);
    await act(async () => {
      resume();
    });
    expect(docTab(2)).toHaveAttribute("aria-selected", "true");
    expect(pageTabs()).toHaveLength(2);
    expect(engine.current()).toBe("d2");
  });

  it("连按 Ctrl+Tab 从上一次请求的标签继续走，跳过还没发出的中间切换", async () => {
    await newDocs(4);
    const open = mocks.docOpen.getMockImplementation()!;
    let resume!: () => void;
    const delay = new Promise<void>((resolve) => {
      resume = resolve;
    });
    mocks.docOpen.mockImplementationOnce(async (request) => {
      const opened = await open(request);
      await delay;
      return opened;
    });
    for (let i = 0; i < 3; i++) fireEvent.keyDown(window, { key: "Tab", ctrlKey: true });
    await act(async () => {
      resume();
    });
    expect(mocks.docOpen.mock.calls.map(([req]) => req.id)).toEqual(["d1", "d3"]);
    expect(docTab(3)).toHaveAttribute("aria-selected", "true");
    expect(pageTabs()).toHaveLength(3);
    expect(engine.current()).toBe("d3");
  });

  it("连续打开时最后一次失败，标签和画布都停在引擎上一次成功切入的文档", async () => {
    await newDocs(3);
    const open = mocks.docOpen.getMockImplementation()!;
    let resume!: () => void;
    const delay = new Promise<void>((resolve) => {
      resume = resolve;
    });
    mocks.docOpen
      .mockImplementationOnce(async (request) => {
        const opened = await open(request);
        await delay;
        return opened;
      })
      .mockRejectedValueOnce(new Error("无法读取目标文档"));
    fireEvent.click(docTab(1));
    fireEvent.click(docTab(2));
    await act(async () => {
      resume();
    });
    expect(engine.current()).toBe("d1");
    expect(docTab(1)).toHaveAttribute("aria-selected", "true");
    expect(pageTabs()).toHaveLength(1);
    expect(screen.getByText(/无法读取目标文档/)).toBeInTheDocument();
  });

  it("每份文档记住自己的视图：切走再切回来，缩放回到原样", async () => {
    // jsdom 没有布局：把视口报成 1000×700，编辑器才会按整页适配
    const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
    const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
    try {
      await newDocs(1);
      const fitted = 1;
      await waitFor(() =>
        expect(screen.getByText(`${Math.round(fitted * 100)}%`)).toBeInTheDocument(),
      );

      // 在第一份上放大一步
      fireEvent.click(screen.getByRole("button", { name: "放大" }));
      const zoomed = zoomInStep(fitted);
      await waitFor(() =>
        expect(screen.getByText(`${Math.round(zoomed * 100)}%`)).toBeInTheDocument(),
      );

      // 新建第二份：它没有记录过，进来按实际大小显示
      await newDoc();
      await waitFor(() =>
        expect(screen.getByText(`${Math.round(fitted * 100)}%`)).toBeInTheDocument(),
      );

      // 切回第一份：缩放是放大之后的，并且按这个缩放向引擎要场景
      fireEvent.click(docTab(1));
      await waitFor(() =>
        expect(screen.getByText(`${Math.round(zoomed * 100)}%`)).toBeInTheDocument(),
      );
      expect(mocks.docOpen).toHaveBeenCalledWith({ id: "d1", zoom: zoomed * ACTUAL_SIZE });

      // 关当前文档时按接棒的 d2 请求场景，不能沿用 d1 放大后的比例
      fireEvent.click(closeOn(docTab(1)));
      await waitFor(() =>
        expect(mocks.docClose).toHaveBeenCalledWith({
          id: "d1",
          successor_id: "d2",
          zoom: fitted * ACTUAL_SIZE,
        }),
      );
      await waitFor(() =>
        expect(screen.getByText(`${Math.round(fitted * 100)}%`)).toBeInTheDocument(),
      );
    } finally {
      width.mockRestore();
      height.mockRestore();
    }
  });

  it("首页的「打开」打开对话框：收起的排前面、开着的带「已打开」；点一行重新打开并排到最后", async () => {
    const old = engine.seed({ title: "旧流程图" });
    await newDocs(1);
    fireEvent.click(homeTab());

    fireEvent.click(screen.getByRole("button", { name: "打开" }));
    const dialog = await screen.findByRole("dialog", { name: "打开" });
    const rows = await within(dialog).findAllByRole("listitem");
    // 行上的 title 就是文档标题
    expect(rows.map((row) => within(row).getByRole("button").title)).toEqual([
      "旧流程图",
      "未命名文档",
    ]);
    expect(within(rows[0]).queryByText("已打开")).not.toBeInTheDocument();
    expect(within(rows[1]).getByText("已打开")).toBeInTheDocument();

    fireEvent.click(within(rows[0]).getByRole("button", { name: /旧流程图/ }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(mocks.docOpen).toHaveBeenCalledWith({ id: old, zoom: expect.any(Number) });
    // 标签条上它排在最后，并且是当前文档；编辑器已经切过去
    expect(docTabs().map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "未命名文档",
      "旧流程图",
    ]);
    expect(docTab(2)).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled();
  });

  it("首页「打开」按钮打开的对话框能按标题过滤，Esc 关闭", async () => {
    engine.seed({ title: "架构图" });
    render(<App />);
    expect(mocks.docOpen).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "打开" }));
    const dialog = await screen.findByRole("dialog", { name: "打开" });
    expect(await within(dialog).findAllByRole("listitem")).toHaveLength(1);
    const search = within(dialog).getByRole("searchbox", { name: "按标题过滤" });
    fireEvent.change(search, { target: { value: "流程" } });
    expect(within(dialog).queryByRole("listitem")).not.toBeInTheDocument();
    expect(await within(dialog).findByRole("status")).toHaveTextContent(
      "没有标题包含「流程」的文档",
    );

    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    // 没点任何一行：什么都没打开，界面还在首页
    expect(mocks.docOpen).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
  });

  it("「文件」弹层的「打开」打开对话框", async () => {
    await newDocs(1);

    fireEvent.click(screen.getByRole("button", { name: "文件" }));
    const menu = await screen.findByRole("menu", { name: "文件" });
    expect(within(menu).getByRole("menuitem", { name: "打开" })).toBeEnabled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "打开" }));

    const dialog = await screen.findByRole("dialog", { name: "打开" });
    const row = within(dialog).getByRole("button", { name: /未命名文档/ });
    expect(within(row).getByText("已打开")).toBeInTheDocument();
  });
});

// ---- 撤销 / 重做带历史下拉 ----
describe("撤销 / 重做历史下拉", () => {
  /** 撤销栈：最近的在前（编辑文字、移动三个、设置填充、插入）。 */
  const UNDO = [
    { kind: "text.edit", count: 1 },
    { kind: "move", count: 3 },
    { kind: "style.fill", count: 1 },
    { kind: "insert", count: 1 },
  ];
  /** 重做栈：下一步在前（删除两个、旋转）。 */
  const REDO = [
    { kind: "delete", count: 2 },
    { kind: "rotate", count: 1 },
  ];
  const history = (undo: unknown[] = UNDO, redo: unknown[] = REDO) => ({ undo, redo, limit: 60 });

  /** 带历史摘要的场景（默认可撤销也可重做）；`overrides` 再盖顶层字段（换文档标题、改可用状态）。 */
  const sceneWithHistory = (summary: unknown, overrides: Record<string, unknown> = {}) =>
    sceneWithRect({
      history: summary,
      doc: { ...sceneWithRect().doc, can_redo: true, ...overrides },
    });

  /** 新建与其后的撤销 / 重做命令都回这份带历史的场景，打开编辑器。 */
  async function openEditorWithHistory(summary: unknown = history(), overrides = {}) {
    const scene = () => Promise.resolve(sceneWithHistory(summary, overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of ["undoScene", "redoScene", "undoToScene", "redoToScene"] as const) {
      mocks[name].mockImplementation(scene);
    }
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await screen.findByRole("tab", { name: "开始" });
  }

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.restoreDocument.mockResolvedValue(null);
    mocks.themeCatalog.mockResolvedValue([]);
    mocks.symbolCatalog.mockResolvedValue([]);
  });

  it("撤销 / 重做是分体按钮：主体点一下是一步，箭头点开历史（最近的在最上面）", async () => {
    await openEditorWithHistory();
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    expect(mocks.undoScene).toHaveBeenCalledTimes(1);
    expect(mocks.undoScene).toHaveBeenCalledWith(1);
    expect(mocks.undoToScene).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "撤销历史" }));
    const undoMenu = await screen.findByRole("menu", { name: "撤销历史" });
    expect(
      within(undoMenu)
        .getAllByRole("menuitem")
        .map((row) => row.textContent),
    ).toEqual(["编辑文字", "移动 3 个元素", "设置填充", "插入"]);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "重做历史" }));
    const redoMenu = await screen.findByRole("menu", { name: "重做历史" });
    expect(
      within(redoMenu)
        .getAllByRole("menuitem")
        .map((row) => row.textContent),
    ).toEqual(["删除 2 个元素", "旋转"]);
  });

  it("点撤销历史的第 N 行：一次撤销到那一步（undo_to 跳 N 步），场景换成返回值", async () => {
    await openEditorWithHistory();
    mocks.undoToScene.mockImplementation(() =>
      Promise.resolve(sceneWithHistory(history(), { title: "退回之后" })),
    );

    fireEvent.click(screen.getByRole("button", { name: "撤销历史" }));
    const menu = await screen.findByRole("menu", { name: "撤销历史" });
    fireEvent.click(within(menu).getAllByRole("menuitem")[2]);

    expect(mocks.undoToScene).toHaveBeenCalledTimes(1);
    expect(mocks.undoToScene).toHaveBeenCalledWith({ steps: 3, zoom: expect.any(Number) });
    expect(mocks.undoScene).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByRole("tab", { name: /退回之后/ })).toBeInTheDocument());
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("点重做历史的第 N 行：一次重做到那一步（redo_to）", async () => {
    await openEditorWithHistory();
    fireEvent.click(screen.getByRole("button", { name: "重做历史" }));
    const menu = await screen.findByRole("menu", { name: "重做历史" });
    fireEvent.click(within(menu).getAllByRole("menuitem")[1]);
    expect(mocks.redoToScene).toHaveBeenCalledTimes(1);
    expect(mocks.redoToScene).toHaveBeenCalledWith({ steps: 2, zoom: expect.any(Number) });
    expect(mocks.redoScene).not.toHaveBeenCalled();
    expect(mocks.undoToScene).not.toHaveBeenCalled();
  });

  it("快捷键不变：Cmd+Z / Cmd+Shift+Z / Ctrl+Y 仍是一步，不碰多步跳转", async () => {
    await openEditorWithHistory();
    fireEvent.keyDown(window, { key: "z", metaKey: true });
    expect(mocks.undoScene).toHaveBeenCalledWith(1);
    fireEvent.keyDown(window, { key: "z", metaKey: true, shiftKey: true });
    expect(mocks.redoScene).toHaveBeenCalledWith(1);
    fireEvent.keyDown(window, { key: "y", ctrlKey: true });
    expect(mocks.redoScene).toHaveBeenCalledTimes(2);
    expect(mocks.undoToScene).not.toHaveBeenCalled();
    expect(mocks.redoToScene).not.toHaveBeenCalled();
  });

  it("哪一侧没有步骤，哪一侧的箭头就禁用（主体随 can_undo / can_redo）", async () => {
    // 撤销栈空、重做栈有两步：撤销的主体与箭头都禁用，重做都可用
    await openEditorWithHistory(history([], REDO), { can_undo: false, can_redo: true });
    expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "撤销历史" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重做" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "重做历史" })).toBeEnabled();
  });

  it("两边的栈都空：箭头与主体都禁用", async () => {
    await openEditorWithHistory(history([], []), { can_undo: false, can_redo: false });
    for (const name of ["撤销", "重做", "撤销历史", "重做历史"]) {
      expect(screen.getByRole("button", { name }), name).toBeDisabled();
    }
  });

  it("场景里没有历史摘要（旧后端）：主体照常可用，箭头禁用", async () => {
    await openEditorWithHistory(null);
    expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "撤销历史" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "重做历史" })).toBeDisabled();
  });

  it("跳转命令出错：原因进错误横幅，可以关掉", async () => {
    await openEditorWithHistory();
    mocks.undoToScene.mockRejectedValue(new IpcError("not_found", "未找到: 尚未打开文档"));
    fireEvent.click(screen.getByRole("button", { name: "撤销历史" }));
    const menu = await screen.findByRole("menu", { name: "撤销历史" });
    fireEvent.click(within(menu).getAllByRole("menuitem")[0]);
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("未找到: 尚未打开文档");
  });
});

// ---- 图片元素 ----
describe("图片元素", () => {
  /** 一张 1×1 的 PNG：字节与它的 data URL（jsdom 的 FileReader 读出来就是这一串）。 */
  const PNG_BYTES = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    ),
    (char) => char.charCodeAt(0),
  );
  const PNG_DATA_URL =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

  /** 图片渲染项替身：引用资源 a1（默认没有边框）。 */
  function imageItem(overrides: Record<string, unknown> = {}) {
    return {
      id: "img1",
      kind: "image",
      x: 100,
      y: 80,
      width: 300,
      height: 225,
      rotation: 0,
      flip_h: false,
      flip_v: false,
      path: "M0 0 H300 V225 H0 Z",
      marker_path: null,
      detail_path: null,
      fill: null,
      stroke: "#191919",
      stroke_width: 0,
      stroke_dasharray: null,
      dash: "solid",
      shadow: null,
      shape: null,
      stencil: null,
      connector_kind: null,
      begin_arrow: null,
      end_arrow: null,
      text: [],
      text_style: null,
      raw_text: null,
      ends: [],
      href: "asset:a1",
      ...overrides,
    };
  }
  /** 一个图片资源（`assetGet` 的返回）：字节还是那张测试图。 */
  const asset = (id: string) => ({
    id,
    mime: "image/png",
    width: 400,
    height: 300,
    data_url: PNG_DATA_URL,
  });

  /** 返回场景的三条命令：新建、其后的每一条都回同一份场景。 */
  const SCENE_COMMANDS = ["getScene", "insertImage", "replaceImage"] as const;

  /** 新建文档并等场景到位：新建与其后返回场景的命令都回 `overrides` 这一份。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(scene);
    }
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  const viewportOf = (container: HTMLElement) =>
    container.querySelector("[data-canvas-viewport]") as HTMLElement;

  /** 发一个拖着文件的拖放事件（jsdom 没有 DragEvent 与 DataTransfer：手工挂上这几个属性）。
   *  返回 `fireEvent` 的结果：false 表示默认行为被拦下。 */
  function dropFiles(
    type: "dragover" | "drop",
    node: Element,
    files: File[],
    clientX = 300,
    clientY = 200,
  ) {
    const event = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(event, "dataTransfer", {
      value: { types: ["Files"], files, dropEffect: "none", getData: () => "" },
    });
    Object.defineProperty(event, "clientX", { value: clientX });
    Object.defineProperty(event, "clientY", { value: clientY });
    return fireEvent(node, event);
  }

  /** 浏览器的文件选择框弹出后替用户选一个文件。符号库面板里常驻着一个导入符号包用的文件框，
   *  按过滤串认出图片这一个。 */
  async function chooseInDialog(file: File) {
    const input = await waitFor(() => {
      const found = [...document.querySelectorAll<HTMLInputElement>("input[type='file']")].find(
        (candidate) => candidate.accept.includes("image/png"),
      );
      expect(found).toBeDefined();
      return found as HTMLInputElement;
    });
    Object.defineProperty(input, "files", { value: [file], configurable: true });
    fireEvent.change(input);
  }

  /** 功能区里的「图片」按钮（左栏「图片」分栏同名，但它一直是禁用的）。 */
  const imageButton = () =>
    screen
      .getAllByRole("button", { name: "图片" })
      .find((button) => !button.hasAttribute("disabled"));

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("editor.panel");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve(symbolGroups));
    mocks.assetGet.mockRejectedValue(new Error("这条用例没有配置图片资源替身"));
  });

  /** `image_insert` 的一次调用：替身按零参函数推断入参，这里按真实命令的入参形状读。 */
  type ImageCall = { 0: Record<string, unknown> };
  const lastImageRequest = () =>
    (mocks.insertImage.mock.lastCall as unknown as ImageCall | undefined)?.[0];
  const imageRequestNames = () =>
    (mocks.insertImage.mock.calls as unknown as ImageCall[]).map((call) => call[0].name);

  it("场景里的图片：按渲染项的引用取回字节，画成 <image>；同一个引用只取一次", async () => {
    mocks.assetGet.mockImplementation(() => Promise.resolve(asset("a1")));
    const { container } = await openEditorWith({
      // 两张图片引用同一个资源（复制出来的副本）
      items: [imageItem(), imageItem({ id: "img2", x: 500, href: "asset:a1" })],
    });
    await waitFor(() => expect(container.querySelectorAll("image")).toHaveLength(2));
    const [first, second] = container.querySelectorAll("image");
    expect(first).toHaveAttribute("href", PNG_DATA_URL);
    // 拉伸到元素的框（300×225 是渲染项的宽高），不保持原始比例
    expect(first).toHaveAttribute("width", "300");
    expect(first).toHaveAttribute("height", "225");
    expect(first).toHaveAttribute("preserveAspectRatio", "none");
    // 节点带元素 id：点选、拖动靠它识别
    expect(first?.closest("[data-element-id]")).toHaveAttribute("data-element-id", "img1");
    expect(second?.closest("[data-element-id]")).toHaveAttribute("data-element-id", "img2");
    expect(mocks.assetGet).toHaveBeenCalledTimes(1);
    expect(mocks.assetGet).toHaveBeenCalledWith({ id: "a1" });
  });

  it("把图片文件拖进画布：拦下浏览器的默认行为，读成 data URL 交给 image_insert，中心落在松开处，随后重取场景", async () => {
    const { container } = await openEditorWith();
    const viewport = viewportOf(container);
    const file = new File([PNG_BYTES], "dot.png", { type: "image/png" });
    const scenesBefore = mocks.getScene.mock.calls.length;
    // 拖经：是文件就拦下（否则浏览器不触发 drop）；松开：默认行为同样拦下
    expect(dropFiles("dragover", viewport, [file])).toBe(false);
    expect(dropFiles("drop", viewport, [file], 300, 200)).toBe(false);
    await waitFor(() => expect(mocks.insertImage).toHaveBeenCalledTimes(1));
    // jsdom 里页面画在 (0, 0)、缩放 100%：视口 (300, 200) 就是页面 (300, 200)
    expect(mocks.insertImage).toHaveBeenCalledWith({
      target: ["d1", "p1"],
      data_url: PNG_DATA_URL,
      x: 300,
      y: 200,
      zoom: 1,
      name: "dot.png",
    });
    await waitFor(() => expect(mocks.getScene.mock.calls.length).toBeGreaterThan(scenesBefore));
  });

  it("一次拖进来好几个文件：是图片的都插，不是图片的不插", async () => {
    const { container } = await openEditorWith();
    dropFiles("drop", viewportOf(container), [
      new File([PNG_BYTES], "notes.txt", { type: "text/plain" }),
      new File([PNG_BYTES], "a.png", { type: "image/png" }),
      // 拖进来的文件不一定带类型：扩展名对得上也算
      new File([PNG_BYTES], "b.jpg"),
    ]);
    await waitFor(() => expect(mocks.insertImage).toHaveBeenCalledTimes(2));
    expect(imageRequestNames()).toEqual(["a.png", "b.jpg"]);
  });

  it("图片和工程文件一起拖进来：先把图片插完再去开工程文件（并行的话开文档会让图片的落点过期、被丢掉）", async () => {
    const order: string[] = [];
    // 图片在引擎里慢：直到用例放行才插完
    type Scene = Awaited<ReturnType<typeof mocks.insertImage>>;
    let finishInsert!: (scene: Scene) => void;
    mocks.insertImage.mockImplementationOnce(
      () => new Promise<Scene>((resolve) => (finishInsert = resolve)),
    );
    mocks.project.mockImplementation(() => {
      order.push("project");
      return Promise.resolve({ kind: "cancelled" });
    });
    const { container } = await openEditorWith();
    expect(dropFiles("drop", viewportOf(container), [
      new File([PNG_BYTES], "a.png", { type: "image/png" }),
      new File(["{}"], "demo.emage", { type: "" }),
    ])).toBe(false);
    await waitFor(() => expect(mocks.insertImage).toHaveBeenCalledTimes(1));
    expect(lastImageRequest()?.name).toBe("a.png");
    // 给足时间让工程文件读完（修之前它不等图片、这时已经发出去了）
    await act(async () => {
      await new Promise((done) => setTimeout(done, 60));
    });
    expect(order).toEqual([]);
    // 图片插完之后才开工程文件
    await act(async () => {
      finishInsert(sceneWithRect());
    });
    await waitFor(() => expect(mocks.project).toHaveBeenCalledTimes(1));
    expect(mocks.project).toHaveBeenCalledWith({ kind: "import", data: expect.any(String) });
    expect(order).toEqual(["project"]);
  });

  it("拖进来的不是图片：照样拦下默认行为，交给引擎拒收，原因出在横幅里", async () => {
    const { container } = await openEditorWith();
    // 引擎认不出这个文件：原样报错
    mocks.insertImage.mockRejectedValue(
      new IpcError("invalid_input", "认不出这个图片：请选择 PNG、JPG、GIF、WebP 或 SVG"),
    );
    expect(
      dropFiles("drop", viewportOf(container), [
        new File([PNG_BYTES], "notes.txt", { type: "text/plain" }),
      ]),
    ).toBe(false);
    await waitFor(() => expect(mocks.insertImage).toHaveBeenCalledTimes(1));
    expect(lastImageRequest()).toMatchObject({ name: "notes.txt" });
    expect(lastImageRequest()?.data_url).toMatch(/^data:text\/plain;base64,/);
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "认不出这个图片：请选择 PNG、JPG、GIF、WebP 或 SVG",
    );
  });

  it("超过大小上限的文件：不读就提示", async () => {
    const size = vi.spyOn(Blob.prototype, "size", "get").mockReturnValue(20 * 1024 * 1024 + 1);
    try {
      const { container } = await openEditorWith();
      dropFiles("drop", viewportOf(container), [new File([PNG_BYTES], "huge.png")]);
      expect(await screen.findByRole("alert")).toHaveTextContent("图片太大了：最大 20 MB");
      expect(mocks.insertImage).not.toHaveBeenCalled();
    } finally {
      size.mockRestore();
    }
  });

  it("「插入 → 图片」：按钮可用，选完文件插到页面中心（画布没量出尺寸时的落点），之后按引擎回的场景画出来", async () => {
    mocks.assetGet.mockImplementation(() => Promise.resolve(asset("a3")));
    const { container } = await openEditorWith({
      items: [imageItem({ href: "asset:a3" })],
      selection: { ...selectionOfRect, ids: ["img1"] },
    });
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    const button = imageButton();
    expect(button).toBeEnabled();
    fireEvent.click(button!);
    await chooseInDialog(new File([PNG_BYTES], "dot.png", { type: "image/png" }));
    await waitFor(() => expect(mocks.insertImage).toHaveBeenCalledTimes(1));
    expect(mocks.insertImage).toHaveBeenCalledWith({
      target: ["d1", "p1"],
      data_url: PNG_DATA_URL,
      x: 421,
      y: 298,
      zoom: 1,
      name: "dot.png",
    });
    await waitFor(() => expect(container.querySelectorAll("image")).toHaveLength(1));
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("双击原图进入图片编辑，取消后只有显式替换才选文件", async () => {
    const frames = await import("@/lib/screenCapture");
    const decode = vi
      .spyOn(frames, "imageFrame")
      .mockResolvedValue(document.createElement("canvas"));
    const paint = vi.spyOn(frames, "renderFrame").mockImplementation(() => {});
    mocks.assetGet.mockImplementation(() => Promise.resolve(asset("a2")));
    const { container } = await openEditorWith({
      items: [imageItem({ href: "asset:a2" })],
      selection: { ...selectionOfRect, ids: ["img1"] },
    });
    const node = container.querySelector("[data-element-id='img1']") as Element;
    // 真实浏览器：按下时视口捕获了指针，双击的目标是视口容器——按按下的目标识别元素
    fireEvent.pointerDown(node, {
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 140,
      pointerId: 7,
    });
    fireEvent.pointerUp(viewportOf(container), {
      button: 0,
      clientX: 160,
      clientY: 140,
      pointerId: 7,
    });
    fireEvent.doubleClick(viewportOf(container), { clientX: 160, clientY: 140 });
    try {
      const dialog = await screen.findByRole("dialog", { name: "编辑图片" });
      expect(decode).toHaveBeenCalledWith(PNG_DATA_URL);
      expect(mocks.replaceImage).not.toHaveBeenCalled();
      expect(document.querySelector('input[type="file"][accept*="image/png"]')).toBeNull();
      fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
      expect(mocks.replaceImage).not.toHaveBeenCalled();
    } finally {
      decode.mockRestore();
      paint.mockRestore();
    }
    const toolbar = screen.getByRole("toolbar", { name: "图片" });
    fireEvent.click(within(toolbar).getByRole("button", { name: "替换图片…" }));
    await chooseInDialog(new File([PNG_BYTES], "new.png", { type: "image/png" }));
    await waitFor(() => expect(mocks.replaceImage).toHaveBeenCalledTimes(1));
    expect(mocks.replaceImage).toHaveBeenCalledWith({
      id: "img1",
      data_url: PNG_DATA_URL,
      zoom: 1,
      name: "new.png",
    });
    expect(mocks.insertImage).not.toHaveBeenCalled();
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("回车 / F2 不进图片的文字编辑（图片没有文字）", async () => {
    await openEditorWith({
      items: [imageItem()],
      selection: { ...selectionOfRect, ids: ["img1"] },
    });
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument();
  });

  it("选中图片时的样式面板：有线条、阴影、原始尺寸与「替换图片」，没有填充", async () => {
    mocks.assetGet.mockImplementation(() => Promise.resolve(asset("a4")));
    window.localStorage.setItem("editor.panel", "style");
    await openEditorWith({
      items: [imageItem({ href: "asset:a4" })],
      selection: { ...selectionOfRect, ids: ["img1"] },
    });
    // 样式面板是分页签的：填充页签里换成图片分区（图片没有填充）
    expect(screen.getByRole("heading", { name: "图片" })).toBeInTheDocument();
    expect(await screen.findByText("原始尺寸：400 × 300 像素")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "填充" })).not.toBeInTheDocument();
    // 线条与阴影在各自的页签里：边框（线条）编辑器、阴影预置
    fireEvent.click(screen.getByRole("tab", { name: "线条" }));
    expect(screen.getAllByRole("button", { name: "无线条" }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("tab", { name: "阴影" }));
    expect(screen.getAllByRole("button", { name: "无阴影" }).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("tab", { name: "填充" }));
    const section = screen.getByRole("heading", { name: "图片" }).closest("section")!;
    fireEvent.click(within(section).getByRole("button", { name: "替换图片…" }));
    await chooseInDialog(new File([PNG_BYTES], "new.png", { type: "image/png" }));
    await waitFor(() =>
      expect(mocks.replaceImage).toHaveBeenCalledWith({
        id: "img1",
        data_url: PNG_DATA_URL,
        zoom: 1,
        name: "new.png",
      }),
    );
  });

  it("裁剪模式：右键不弹菜单、双击裁剪手柄不放文本框；Enter 应用只发一次 image_crop 并直接用返回的场景", async () => {
    const imageScene = () =>
      Promise.resolve(
        sceneWithRect({
          items: [imageItem({ href: "asset:a4" })],
          selection: { ...selectionOfRect, ids: ["img1"] },
        }),
      );
    mocks.assetGet.mockImplementation(() => Promise.resolve(asset("a4")));
    mocks.imageCrop.mockImplementation(imageScene);
    window.localStorage.setItem("editor.panel", "style");
    const { container } = await openEditorWith({
      items: [imageItem({ href: "asset:a4" })],
      selection: { ...selectionOfRect, ids: ["img1"] },
    });
    // 样式面板 →「裁剪」：进入裁剪模式（画布上出裁剪手柄）
    const section = screen.getByRole("heading", { name: "图片" }).closest("section")!;
    fireEvent.click(within(section).getByRole("button", { name: "裁剪" }));
    const viewport = viewportOf(container);
    await waitFor(() => expect(container.querySelector("[data-crop-handle]")).not.toBeNull());

    // 右键：按下与 contextmenu 都不弹菜单（系统的默认菜单照旧拦下）
    fireEvent.pointerDown(viewport, { button: 2, buttons: 2, clientX: 300, clientY: 200, pointerId: 9 });
    expect(fireEvent.contextMenu(viewport, { clientX: 300, clientY: 200 })).toBe(false);
    fireEvent.pointerUp(viewport, { button: 2, clientX: 300, clientY: 200, pointerId: 9 });
    fireEvent.contextMenu(viewport, { clientX: 300, clientY: 200 });
    await act(async () => undefined);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(mocks.pickAt).not.toHaveBeenCalled();

    // 双击落在裁剪手柄上：手柄不在元素组里，识别不成元素——不能当成点了空白去放文本框
    const handle = container.querySelector("[data-crop-handle]") as Element;
    fireEvent.pointerDown(handle, { button: 0, buttons: 1, clientX: 300, clientY: 200, pointerId: 8 });
    fireEvent.doubleClick(viewport, { clientX: 300, clientY: 200 });
    fireEvent.pointerUp(viewport, { button: 0, clientX: 300, clientY: 200, pointerId: 8 });
    await act(async () => undefined);
    expect(mocks.insertText).not.toHaveBeenCalled();
    expect(mocks.beginGesture).not.toHaveBeenCalled();

    // Enter 应用：只发一次 image_crop，场景直接用它的返回值（不再另取一遍）
    await act(async () => undefined);
    const scenesBefore = mocks.getScene.mock.calls.length;
    fireEvent.keyDown(window, { key: "Enter" });
    await waitFor(() => expect(mocks.imageCrop).toHaveBeenCalledTimes(1));
    expect(mocks.imageCrop).toHaveBeenCalledWith({ apply: true, zoom: 1 });
    await act(async () => undefined);
    expect(mocks.getScene.mock.calls.length).toBe(scenesBefore);
    await waitFor(() => expect(container.querySelector("[data-crop-handle]")).toBeNull());
  });
});

// ---- 图层 ----
// 状态栏的「图层」打开非模态浮窗：画布照常可用（Esc 只关浮窗不清空选中），命令替身验
// 请求形状与回场景的重取，引擎拒收的原因留在浮窗里。组件级的细节在 LayersDialog.test.tsx，
// 这里只验它接进编辑器之后的整条链路。状态栏的入口由外壳在合并阶段另接，这里只测视图选项卡。

describe("图层", () => {
  /** 返回场景的命令（与「编辑会话接线」同一批；图层命令也返回场景）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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
    "layerAdd",
    "layerRemove",
    "layerRename",
    "layerReorder",
    "layerSet",
    "layerMoveElements",
  ] as const;

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const key of ["library.categories", "editor.view", "editor.panel"]) {
      window.localStorage.removeItem(key);
    }
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  /** 打开编辑器并从状态栏打开图层浮窗。 */
  async function openLayersDialog() {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "图层" }));
    return await screen.findByRole("dialog", { name: "图层" });
  }

  it("状态栏的「图层」打开非模态浮窗：默认层一行在，命令走引擎并重取场景", async () => {
    const dialog = await openLayersDialog();
    // 列表自上而下是从前到后，默认层永远在最下面
    expect(
      within(dialog)
        .getAllByRole("listitem")
        .map((row) => row.getAttribute("aria-label")),
    ).toEqual(["默认图层"]);
    // 当前层是默认层：删除按钮禁用
    expect(within(dialog).getByRole("button", { name: "删除图层" })).toBeDisabled();

    // 新建图层：请求带上缩放，回来后重取场景
    const sceneCalls = mocks.getScene.mock.calls.length;
    fireEvent.click(within(dialog).getByRole("button", { name: "新建图层" }));
    await waitFor(() => expect(mocks.layerAdd).toHaveBeenCalledTimes(1));
    expect(mocks.layerAdd).toHaveBeenLastCalledWith({ zoom: 1 });
    await waitFor(() => expect(mocks.getScene.mock.calls.length).toBeGreaterThan(sceneCalls));
  });

  it("行里的开关走 layer_set：藏默认层发的是默认层（请求不带图层标识）", async () => {
    const dialog = await openLayersDialog();
    fireEvent.click(within(dialog).getByRole("button", { name: "隐藏图层「默认图层」" }));
    await waitFor(() => expect(mocks.layerSet).toHaveBeenCalledTimes(1));
    expect(mocks.layerSet).toHaveBeenLastCalledWith({
      visible: false,
      locked: null,
      active: null,
      zoom: 1,
    });
  });

  it("选中元素后「移到这一层」发 layer_move_elements（不给 ids 就是当前选择集）", async () => {
    // 新建出来的场景就带着选中：e1 被选中，「移到这一层」亮着
    const selected = sceneWithRect({ selection: selectionOfRect });
    mocks.newDocument.mockImplementation(() => Promise.resolve(selected));
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "图层" }));
    const dialog = await screen.findByRole("dialog", { name: "图层" });
    const move = within(dialog).getByRole("button", { name: /移到图层「默认图层」/ });
    expect(move).toBeEnabled();
    fireEvent.click(move);
    await waitFor(() => expect(mocks.layerMoveElements).toHaveBeenCalledTimes(1));
    expect(mocks.layerMoveElements).toHaveBeenLastCalledWith({ require_visible: true, zoom: 1 });
  });

  it("引擎拒收的原因留在浮窗里，编辑器的错误横幅不出场", async () => {
    const dialog = await openLayersDialog();
    mocks.layerAdd.mockRejectedValueOnce(
      Object.assign(new Error("没有指定要修改的图层属性"), { code: "invalid_input" }),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "新建图层" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("没有指定要修改的图层属性");
    expect(screen.getByRole("dialog", { name: "图层" })).toBeInTheDocument();
    // 编辑器自己的错误横幅不出场（横幅的关闭按钮也是 alert 区）
    expect(screen.queryByRole("alert", { name: "关闭" })).not.toBeInTheDocument();
  });

  it("浮窗是非模态的：Esc 落在浮窗里只关它，画布的快捷键不跟着响", async () => {
    const dialog = await openLayersDialog();
    // Esc 落在浮窗的控件上：只关浮窗，不清空选中（selectNone 走 setSelection）
    fireEvent.keyDown(within(dialog).getByRole("button", { name: "隐藏图层「默认图层」" }), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "图层" })).not.toBeInTheDocument(),
    );
    expect(mocks.setSelection).not.toHaveBeenCalled();

    // 焦点在画布上（按键直接落在 window 上）：浮窗开着也照常取消选择，浮窗不关。
    // 从功能区再点一次「图层」把它带回来（还是同一个应用）
    fireEvent.click(screen.getByRole("button", { name: "图层" }));
    const again = await screen.findByRole("dialog", { name: "图层" });
    fireEvent.keyDown(window, { key: "Escape" });
    expect(mocks.setSelection).toHaveBeenCalledTimes(1);
    expect(within(again).getByRole("listitem", { name: "默认图层" })).toBeInTheDocument();
  });
});

// ---- 自由曲线连接线与连接点工具 ----
describe("自由曲线连接线与连接点工具", () => {
  /** 返回场景的命令（与「编辑会话接线」同一范围，另加 portsEdit）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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
    "portsEdit",
  ] as const;

  /** 以给定场景打开编辑器：新建与其后的每条命令都回这份场景。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(scene);
    }
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  function viewportOf(container: HTMLElement) {
    const viewport = container.querySelector("[data-canvas-viewport]");
    if (!viewport) throw new Error("画布视口没有渲染出来");
    return viewport;
  }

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

  /** 已发出的命令替身的回调跑完（手势开起来 / 编辑端口落位）。 */
  const settle = () => act(async () => {});

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("library.categories");
    window.localStorage.removeItem("editor.view");
    window.localStorage.removeItem("editor.panel");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  it("「自由曲线」开关：打开后拉出来的连接线带 freehand 标记", async () => {
    const { container } = await openEditorWith();
    const menu = screen.getByRole("button", { name: "连接线更多选项" });
    fireEvent.click(menu);
    const freehand = await screen.findByRole("menuitem", { name: "自由曲线连接线" });
    expect(freehand).not.toHaveAttribute("aria-current");
    fireEvent.click(freehand);
    // 拖一笔：连接线手势带着 freehand: true
    const viewport = viewportOf(container);
    pointer(viewport, "down", undefined, 200, 200);
    pointer(viewport, "move", undefined, 260, 200);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
        kind: {
          kind: "connect",
          start: { kind: "free", point: { x: 200, y: 200 } },
          freehand: true,
        },
        x: 200,
        y: 200,
        zoom: 1,
      }),
    );
    pointer(viewport, "up", undefined, 260, 200);
    await settle();
    // 拖完回选择工具，重新点主按钮才激活上次的线型。
    expect(mocks.endGesture).toHaveBeenLastCalledWith({
      x: 260,
      y: 200,
      zoom: 1,
      shift: false,
    });
    fireEvent.click(menu);
    expect(await screen.findByRole("menuitem", { name: "自由曲线连接线" })).not.toHaveAttribute(
      "aria-current",
    );
    fireEvent.click(menu);
    fireEvent.click(screen.getByRole("button", { name: "连接线" }));
    fireEvent.click(menu);
    expect(await screen.findByRole("menuitem", { name: "自由曲线连接线" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("连接点工具：提示与标记；点图形加连接点、Alt 点标记删除、拖标记开手势", async () => {
    const { container } = await openEditorWith({
      selection: selectionOfRect,
      custom_ports: [{ element: "e1", index: 0, x: 130, y: 100 }],
    });
    // 「符号」选项卡里的「连接点工具」是切换按钮
    fireEvent.click(screen.getByRole("tab", { name: "符号" }));
    const portTool = screen.getByRole("button", { name: "连接点工具" });
    expect(portTool).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(portTool);
    expect(portTool).toHaveAttribute("aria-pressed", "true");
    // 工具激活：画布有提示条，页面上每个自定义连接点都画标记
    expect(
      screen.getByText("在图形上点击添加连接点，拖动标记移动，按住 Alt 点击删除；按 Esc 退出"),
    ).toBeInTheDocument();
    const viewport = viewportOf(container);
    const markers = () => container.querySelectorAll("[data-canvas='ports'] [data-port]");
    expect(markers()).toHaveLength(1);
    // 点在图形上：在按下处加一个连接点（一次按下一步撤销）
    const item = container.querySelector('[data-element-id="e1"]');
    if (!item) throw new Error("场景还没有渲染出来");
    pointer(viewport, "down", item, 150, 120);
    await waitFor(() =>
      expect(mocks.portsEdit).toHaveBeenLastCalledWith({
        action: { kind: "add", id: "e1", point: { x: 150, y: 120 } },
        zoom: 1,
      }),
    );
    // 工具不退：再点一下图形还能加
    pointer(viewport, "down", item, 160, 130);
    await waitFor(() => expect(mocks.portsEdit).toHaveBeenCalledTimes(2));
    // Alt + 点标记：删除这个连接点
    pointer(viewport, "down", markers()[0], 130, 100, { altKey: true });
    await waitFor(() =>
      expect(mocks.portsEdit).toHaveBeenLastCalledWith({
        action: { kind: "remove", id: "e1", index: 0 },
        zoom: 1,
      }),
    );
    // 拖标记：开 Port 手势（按下那一刻不动，挪出阈值才开）
    expect(mocks.beginGesture).not.toHaveBeenCalled();
    pointer(viewport, "down", markers()[0], 130, 100);
    pointer(viewport, "move", undefined, 140, 110);
    await waitFor(() =>
      expect(mocks.beginGesture).toHaveBeenLastCalledWith({
        kind: { kind: "port", element: "e1", index: 0 },
        x: 130,
        y: 100,
        zoom: 1,
      }),
    );
    // 松手收尾，工具仍开着
    pointer(viewport, "up", undefined, 140, 110);
    await settle();
    expect(portTool).toHaveAttribute("aria-pressed", "true");
  });

  it("样式面板：连接线的线型菜单里有「自由曲线」", async () => {
    // 选中一条曲线连接线：线型菜单出现第四个选项
    const connector = {
      id: "c1",
      kind: "connector",
      x: 240,
      y: 130,
      width: 100,
      height: 0,
      rotation: 0,
      flip_h: false,
      flip_v: false,
      path: "M0 0 C33 0 67 0 100 0",
      marker_path: null,
      fill: null,
      stroke: "#191919",
      stroke_width: 1,
      stroke_dasharray: null,
      dash: "solid",
      shadow: null,
      detail_path: null,
      shape: null,
      connector_kind: "curved",
      begin_arrow: null,
      end_arrow: null,
      text: [],
      ends: [],
    };
    const selectionOfLine = { ids: ["c1"], geometry: selectionOfRect.geometry, resizable: false };
    await openEditorWith({
      items: [sceneWithRect().items[0], connector],
      selection: selectionOfLine,
    });
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    // 线型分区在「线条」页签里；面板里的「自由曲线」排在功能区的开关之后
    fireEvent.click(screen.getByRole("tab", { name: "线条" }));
    fireEvent.click(screen.getAllByRole("button", { name: "自由曲线" }).at(-1) as HTMLElement);
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: "freehand",
      shadow: null,
      zoom: 1,
    });
  });

  it("样式面板：选中带自定义连接点的图形，能一键重置", async () => {
    await openEditorWith({
      selection: selectionOfRect,
      custom_ports: [{ element: "e1", index: 0, x: 130, y: 100 }],
    });
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    // 连接点分区在「线条」页签里
    fireEvent.click(screen.getByRole("tab", { name: "线条" }));
    // 没有自定义连接点时不出现这个分区（上面那条连接线的用例里就没有）
    fireEvent.click(screen.getByRole("button", { name: "重置连接点" }));
    expect(mocks.portsEdit).toHaveBeenLastCalledWith({
      action: { kind: "reset", id: "e1" },
      zoom: 1,
    });
  });
});

// ---- 跳线样式 ----

describe("跳线样式", () => {
  /** 返回场景的命令（与「编辑会话接线」同一批）。 */
  const SCENE_COMMANDS = [
    "getScene",
    "insertShape",
    "selectionNeighbor",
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

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const key of ["library.categories", "editor.view", "editor.panel"]) {
      window.localStorage.removeItem(key);
    }
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    for (const name of SCENE_COMMANDS) {
      mocks[name].mockImplementation(() => Promise.resolve(sceneWithRect()));
    }
  });

  /** 以给定场景打开编辑器并切到「设计」选项卡（跳线样式在设计 → 页面设置组里）。 */
  async function openDesignTab(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) mocks[name].mockImplementation(scene);
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    return view;
  }

  it("下拉六种样式和关闭项：点一项发 set_line_jump，打勾状态读页面的真实值", async () => {
    const first = await openDesignTab();
    const trigger = screen.getByRole("button", { name: "跳线样式" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(trigger);
    const menu = screen.getByRole("menu", { name: "跳线样式" });
    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(7);
    // 新页面默认不画：「无」打勾
    expect(within(menu).getByRole("menuitemradio", { name: "无" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "弧形跨线" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "set_line_jump", style: "arc" },
      zoom: expect.any(Number),
    });
    // 场景回显 line_jump = gap：断口跨线打勾；点「无」发 null
    first.unmount();
    await openDesignTab({ page: { ...sceneWithRect().page, line_jump: "gap" } });
    fireEvent.click(screen.getByRole("button", { name: "跳线样式" }));
    const gapMenu = screen.getByRole("menu", { name: "跳线样式" });
    expect(within(gapMenu).getByRole("menuitemradio", { name: "断口跨线" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(gapMenu).getByRole("menuitemradio", { name: "无" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(gapMenu).getByRole("menuitemradio", { name: "无" }));
    expect(mocks.pageAction).toHaveBeenLastCalledWith({
      action: { kind: "set_line_jump", style: null },
      zoom: expect.any(Number),
    });
  });

  it("跳线样式与单位只在设计选项卡里有；单位已经接线（可改本地偏好）", async () => {
    const view = await openDesignTab();
    expect(screen.getByRole("button", { name: "跳线样式" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "单位" })).toBeEnabled();
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    expect(screen.queryByRole("button", { name: "跳线样式" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "单位" })).not.toBeInTheDocument();
    view.unmount();
  });
});

// ---- 自定义放映方案与「显示」小项 ----
// 自定义幻灯片的保存（编辑器整条链路）、功能区方案下拉，与「网格和页边距」开关、页边距线样式。
// 对话框内部的交互在 src/editor/CustomSlideshow.test.tsx，功能区下拉的按下态在 OtherTabs.test.tsx。
describe("自定义放映方案与显示小项", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    // 显示开关从默认值起（网格线关、页边距开）
    window.localStorage.removeItem("editor.view");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    // 保存 / 删除方案回一份没有方案的场景（旧场景替身）
    mocks.slideshowSave.mockImplementation(() => Promise.resolve(sceneWithRect()));
    mocks.slideshowRemove.mockImplementation(() => Promise.resolve(sceneWithRect()));
  });

  /** 以给定场景打开编辑器：新建与其后的每条命令都回这份场景。 */
  async function openEditor(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  it("自定义幻灯片：没保存过方案时功能区没有下拉；对话框里「保存」写库（新方案没有标识）", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    expect(screen.queryByRole("button", { name: "放映方案" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "自定义幻灯片" }));
    const dialog = await screen.findByRole("dialog", { name: "自定义幻灯片" });
    expect(within(dialog).getByText("还没有保存过方案")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "名称" })).toHaveValue("自定义放映 1");
    // 没改动时「保存」不可用；改个名字再保存
    expect(within(dialog).getByRole("button", { name: "保存" })).toBeDisabled();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "名称" }), {
      target: { value: "汇报" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(mocks.slideshowSave).toHaveBeenCalledTimes(1));
    expect(mocks.slideshowSave).toHaveBeenCalledWith({
      id: undefined,
      name: "汇报",
      pages: [0],
      zoom: 1,
    });
    // 保存本身不关对话框
    expect(dialog).toBeInTheDocument();
  });

  it("功能区方案下拉：场景带着方案时出现，选一套按它的页面顺序放映", async () => {
    await openEditor({ slideshows: [{ id: "s1", name: "汇报", pages: [2, 0] }] });
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "放映方案" }));
    const menu = await screen.findByRole("menu", { name: "放映方案" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "汇报" }));

    // 按方案里的页面放映：页面-3、页面-1（预览页替身有三页）
    const deck = await screen.findByRole("dialog", { name: "幻灯片演示" });
    await within(deck).findByText("页面-3");
    expect(within(deck).getByText("1 / 2")).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "幻灯片演示" })).not.toBeInTheDocument(),
    );
  });

  it("快捷设置即时生效，角标设置只在确认后写入视图，隐藏页边距保留原始值", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    const line = () => document.querySelector("[data-canvas='margins']");
    expect(line()).not.toHaveAttribute("stroke-dasharray");
    const button = (name: string) => screen.getByRole("button", { name });
    fireEvent.click(button("网格和页边距"));
    const popup = within(screen.getByRole("menu", { name: "网格和页边距" }));
    fireEvent.click(popup.getByLabelText("显示背景网格线"));
    fireEvent.click(popup.getByLabelText("根据标尺自动计算"));
    fireEvent.click(popup.getByRole("button", { name: "增加 网格水平间距" }));
    const pattern = document.querySelector("[data-canvas='page'] pattern");
    expect(Number(pattern?.getAttribute("width"))).toBeCloseTo(72 / 2.54);
    expect(Number(pattern?.getAttribute("height"))).toBeCloseTo(36 / 2.54);
    fireEvent.click(popup.getByLabelText("显示页边距"));
    expect(line()).toBeNull();
    expect(popup.getByLabelText("页边距（左）")).toHaveValue("0.00");
    fireEvent.click(button("网格和页边距"));
    for (const action of ["取消", "确定"]) {
      fireEvent.click(button("打开网格和页边距设置"));
      const dialog = within(screen.getByRole("dialog", { name: "网格和页边距" }));
      fireEvent.click(dialog.getByLabelText("显示页边距"));
      expect(dialog.getByLabelText("页边距（左）")).toHaveValue("10.00");
      fireEvent.click(dialog.getByRole("button", { name: "增加 页边距（左）" }));
      expect(line()).toBeNull();
      fireEvent.click(dialog.getByRole("button", { name: action }));
      if (action === "取消") expect(line()).toBeNull();
    }
    expect(Number(line()?.getAttribute("x"))).toBeCloseTo((11 * 72) / 25.4);
    expect(JSON.parse(localStorage.getItem("editor.view")!)).toMatchObject({
      grid: true,
      gridAuto: false,
      margins: true,
      gridNumbers: { left: 11, right: 10, horizontal: 2 },
    });
  });
});

// ---- 主题方案 ----

describe("主题方案：文档记主题、「颜色」菜单选方案", () => {
  /** 主题目录替身：默认 + 商务蓝，商务蓝带浅 / 深两组方案（色值按真实写法）。 */
  const themesWithSchemes = [
    {
      id: "default",
      fills: ["#ffffff"],
      line: "#191919",
      text: "#191919",
      connector: "#191919",
      colors: [],
      schemes: [
        {
          id: "light",
          fills: ["#ffffff"],
          line: "#191919",
          text: "#191919",
          connector: "#191919",
          colors: [],
          schemes: [],
        },
        {
          id: "dark",
          fills: ["#2f343b"],
          line: "#dde2e8",
          text: "#f3f5f8",
          connector: "#a7b0bc",
          colors: [],
          schemes: [],
        },
      ],
    },
    {
      id: "business",
      fills: ["#e8f1fd", "#d9ecff", "#8fc7ff", "#4892ff", "#0b5ed7"],
      line: "#0b5ed7",
      text: "#1f2d3d",
      connector: "#4892ff",
      colors: [],
      schemes: [
        {
          id: "light",
          fills: ["#e8f1fd", "#d9ecff", "#8fc7ff", "#4892ff", "#0b5ed7"],
          line: "#0b5ed7",
          text: "#1f2d3d",
          connector: "#4892ff",
          colors: [],
          schemes: [],
        },
        {
          id: "dark",
          fills: ["#16243a", "#1c3050", "#264168", "#33578f", "#4270b8"],
          line: "#a9c8f2",
          text: "#eaf2fd",
          connector: "#7fabde",
          colors: [],
          schemes: [],
        },
      ],
    },
  ];

  /** 打开编辑器并切到设计选项卡，等主题画廊画出来；`docTheme` 写进文档摘要（文档记住的主题）。 */
  async function openEditor(docTheme?: { id: string; scheme: number }) {
    mocks.newDocument.mockImplementation(() =>
      Promise.resolve(
        sceneWithRect(docTheme ? { doc: { ...sceneWithRect().doc, theme: docTheme } } : {}),
      ),
    );
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "设计" }));
    await screen.findByRole("button", { name: "商务蓝" });
    return view;
  }

  /** 最近一次套用主题的入参（替身按零参函数推断入参，这里按真实命令的入参取）。 */
  const lastThemeRequest = () =>
    (
      mocks.applyTheme.mock.lastCall as
        [{ theme: string; scheme?: number; zoom: number }] | undefined
    )?.[0];

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("library.categories");
    window.localStorage.removeItem("editor.view");
    window.localStorage.removeItem("editor.panel");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.themeCatalog.mockImplementation(() => Promise.resolve(themesWithSchemes));
  });

  it("套用主题后文档摘要带出主题，画廊高亮跟着换；不写会话内存", async () => {
    await openEditor();
    // 套用哪套主题，摘要里就记哪套（页面颜色也换掉）。替身按零参函数推断入参，按真实命令的入参改写
    const echo = ((req: { theme: string }) =>
      Promise.resolve(
        sceneWithRect({
          doc: { ...sceneWithRect().doc, theme: { id: req.theme, scheme: 0 } },
          items: [{ ...sceneWithRect().items[0], fill: "#e8f1fd" }],
        }),
      )) as unknown as Parameters<typeof mocks.applyTheme.mockImplementation>[0];
    mocks.applyTheme.mockImplementation(echo);
    const ribbon = within(screen.getByRole("tabpanel"));
    const card = ribbon.getByRole("button", { name: "商务蓝" });
    expect(card).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(card);
    // 画廊套用不带方案：交给引擎沿用文档当前方案（zoom 随视口，不在这里断言）
    expect(lastThemeRequest()).toMatchObject({ theme: "business" });
    expect(lastThemeRequest()?.scheme).toBeUndefined();
    await waitFor(() => expect(card).toHaveAttribute("aria-pressed", "true"));
    expect(ribbon.getByRole("button", { name: "默认" })).toHaveAttribute("aria-pressed", "false");
  });

  it("文档摘要里带着主题：打开就在画廊上高亮（重开文档不丢）", async () => {
    await openEditor({ id: "business", scheme: 1 });
    await waitFor(() => expect(mocks.themeCatalog).toHaveBeenCalled());
    const ribbon = within(screen.getByRole("tabpanel"));
    expect(ribbon.getByRole("button", { name: "商务蓝" })).toHaveAttribute("aria-pressed", "true");
    expect(ribbon.getByRole("button", { name: "默认" })).toHaveAttribute("aria-pressed", "false");
  });

  it("「颜色」菜单列出当前主题的方案，当前方案高亮，选了就带方案套用", async () => {
    mocks.applyTheme.mockImplementation(() => Promise.resolve(sceneWithRect()));
    await openEditor({ id: "business", scheme: 0 });
    const color = within(screen.getByRole("tabpanel")).getByRole("button", { name: "颜色" });
    expect(color).toBeEnabled();
    fireEvent.click(color);
    const menu = await screen.findByRole("menu", { name: "颜色" });
    expect(within(menu).getByText("商务蓝")).toBeInTheDocument();
    const light = within(menu).getByRole("menuitem", { name: "浅色" });
    const dark = within(menu).getByRole("menuitem", { name: "深色" });
    expect(light).toHaveAttribute("aria-current", "true");
    expect(dark).not.toHaveAttribute("aria-current");
    fireEvent.click(dark);
    expect(lastThemeRequest()).toMatchObject({ theme: "business", scheme: 1 });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("文档没记主题时颜色可展开，选择后才应用默认主题的方案", async () => {
    mocks.applyTheme.mockImplementation(() => Promise.resolve(sceneWithRect()));
    await openEditor();
    const color = within(screen.getByRole("tabpanel")).getByRole("button", { name: "颜色" });
    fireEvent.click(color);
    const menu = await screen.findByRole("menu", { name: "颜色" });
    expect(mocks.applyTheme).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByRole("menuitem", { name: "深色" }));
    expect(lastThemeRequest()).toMatchObject({ theme: "default", scheme: 1 });
  });

  it("一键美化沿用：套当前主题的下一套（不带方案，引擎按文档当前方案取）", async () => {
    mocks.applyTheme.mockImplementation(() => Promise.resolve(sceneWithRect()));
    await openEditor({ id: "business", scheme: 1 });
    fireEvent.click(within(screen.getByRole("tabpanel")).getByRole("button", { name: "一键美化" }));
    expect(lastThemeRequest()).toMatchObject({ theme: "default" });
    expect(lastThemeRequest()?.scheme).toBeUndefined();
  });
});

// ---- 阴影与填充的种类扩展（内阴影 / 透视阴影、图案 / 纹理填充） ----
describe("阴影与填充的种类扩展：内阴影 / 透视阴影、图案 / 纹理", () => {
  /** 选中那个矩形的场景（可以在它上面再覆盖顶层字段）。 */
  const selected = (overrides: Record<string, unknown> = {}) =>
    sceneWithRect({ selection: selectionOfRect, ...overrides });

  /** 打开编辑器后可能用到的场景类命令（每条都回同一份场景）。 */
  const SCENE_COMMANDS = [
    "getScene",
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

  /** 新建文档并等场景到位（撤销按钮可用）。 */
  async function openEditorWith(overrides: Record<string, unknown> = {}) {
    const scene = () => Promise.resolve(sceneWithRect(overrides));
    mocks.newDocument.mockImplementation(scene);
    for (const name of SCENE_COMMANDS) {
      (mocks[name] as unknown as typeof mocks.newDocument).mockImplementation(scene);
    }
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  /** 场景里的矩形节点与页面 SVG。 */
  function canvasNodes(container: HTMLElement) {
    const item = container.querySelector('[data-element-id="e1"]');
    const svg = container.querySelector("svg[data-canvas='page']");
    if (!item || !svg) throw new Error("场景还没有渲染出来");
    return { item, svg };
  }

  /** 图案填充的渲染项片段（单元数据由引擎算好下发）。 */
  const brickPattern = {
    kind: "pattern",
    style: "brick",
    foreground: "#191919",
    background: "#fff8ef",
    width: 16,
    height: 8,
    shapes: [
      { d: "M0 0H16V8H0Z", stroke: null },
      { d: "M0 8H16", stroke: 1 },
    ],
  };

  /** 透视阴影的副本（矩阵、淡出端点与滤镜区域由引擎算好下发）。 */
  const perspectiveShadow = {
    matrix: "1 0 -0.36 0.45 27 36.5",
    x1: 0,
    y1: 80,
    x2: 40,
    y2: 80,
    region: { min_x: -10, min_y: 60, max_x: 60, max_y: 120 },
  };

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    window.localStorage.removeItem("editor.panel");
    window.localStorage.removeItem("editor.view");
    window.localStorage.removeItem("editor.style.lastUsed");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.quickStyleCatalog.mockImplementation(() => Promise.resolve(quickStyles));
    // 图案 / 纹理的样式目录：图案八种、纹理八种
    mocks.fillTileCatalog.mockImplementation(() =>
      Promise.resolve([
        ...[
          "diagonal",
          "reverse_diagonal",
          "cross_hatch",
          "horizontal",
          "vertical",
          "grid",
          "dots",
          "brick",
        ].map((style) => ({
          kind: "pattern",
          style,
          width: 8,
          height: 8,
          shapes: [{ d: "M0 0L8 8", stroke: 1 }],
        })),
        ...["weave", "basket", "linen", "grain", "wave", "honeycomb", "scales", "zigzag"].map(
          (style) => ({
            kind: "texture",
            style,
            width: 16,
            height: 16,
            shapes: [{ d: "M0 8H16", stroke: 1 }],
          }),
        ),
      ]),
    );
  });

  it("画布：内阴影画成内侧暗边、透视阴影垫一块压扁错开的剪影 + 淡出渐变、图案填充引用 <pattern>", async () => {
    const base = sceneWithRect();
    const items = [
      {
        ...base.items[0],
        fill: "#fff8ef",
        pattern: brickPattern,
        shadow: {
          color: "#000000",
          opacity: 0.4,
          blur: 8,
          offset_x: 3,
          offset_y: 3,
          shadow_kind: "inner",
        },
      },
      {
        ...base.items[0],
        id: "e2",
        x: 300,
        shadow: {
          color: "#000000",
          opacity: 0.3,
          blur: 6,
          offset_x: 3,
          offset_y: 3,
          shadow_kind: "perspective",
        },
        perspective: perspectiveShadow,
      },
    ];
    const { container } = await openEditorWith({ items, selection: selectionOfRect });
    const { item, svg } = canvasNodes(container);

    // 内阴影：内侧暗边的复合原语，没有向外投影那一步
    const inner = svg.querySelector("filter[id='canvas-shadow-e1']");
    expect(inner).not.toBeNull();
    expect(inner?.querySelector("feDropShadow")).toBeNull();
    expect(inner?.querySelector("feGaussianBlur")).toHaveAttribute("in", "SourceAlpha");
    expect(inner?.querySelector("feComposite[k3='-1']")).not.toBeNull();
    expect(inner?.querySelector("feFlood")).toHaveAttribute("flood-color", "#000000");

    // 图案：defs 里的单元（背景色矩形 + 前景色路径 / 描边），图形引用它
    const tile = svg.querySelector("pattern[id='canvas-pattern-e1']");
    expect(tile).not.toBeNull();
    expect(tile?.querySelector("rect")).toHaveAttribute("fill", "#fff8ef");
    expect(tile?.querySelector("path[fill='#191919']")).not.toBeNull();
    expect(tile?.querySelector("path[stroke='#191919']")).toHaveAttribute("stroke-width", "1");
    expect(item.querySelector("g[filter] path")).toHaveAttribute("fill", "url(#canvas-pattern-e1)");

    // 透视阴影：滤镜只做模糊、区域按绝对坐标给；副本套压扁错开的矩阵、用淡出渐变填描
    const cast = svg.querySelector("filter[id='canvas-shadow-e2']");
    expect(cast).toHaveAttribute("filterUnits", "userSpaceOnUse");
    expect(cast).toHaveAttribute("x", "-10");
    expect(cast).toHaveAttribute("height", "60");
    expect(cast?.querySelector("feGaussianBlur")).toHaveAttribute("stdDeviation", "3");
    const fade = svg.querySelector("linearGradient[id='canvas-fade-e2']");
    expect(fade).not.toBeNull();
    expect(fade?.querySelectorAll("stop")[0]).toHaveAttribute("stop-opacity", "0.3");
    expect(fade?.querySelectorAll("stop")[1]).toHaveAttribute("stop-opacity", "0");
    const e2 = container.querySelector('[data-element-id="e2"]');
    const copy = e2?.querySelector(
      "g[filter='url(#canvas-shadow-e2)'] > g[transform='matrix(1 0 -0.36 0.45 27 36.5)']",
    );
    expect(copy).not.toBeNull();
    expect(copy?.querySelector("path")).toHaveAttribute("fill", "url(#canvas-fade-e2)");
    expect(copy?.querySelector("path")).toHaveAttribute("stroke", "url(#canvas-fade-e2)");
    // 图形本身不再包一层滤镜（滤镜用在副本上）：直接挂在元素组下面
    expect(e2?.querySelector(":scope > path")).not.toBeNull();
  });

  it("功能区阴影菜单：内阴影 / 透视阴影可点，换种类保留参数", async () => {
    await openEditorWith(selected());
    fireEvent.click(screen.getByRole("button", { name: "阴影：更多选项" }));
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "阴影" })).getByRole("button", {
        name: "内阴影",
      }),
    );
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        shadow: {
          kind: "set",
          color: "#000000",
          opacity: 0.3,
          blur: 6,
          offset_x: 3,
          offset_y: 3,
          shadow_kind: "inner",
        },
      }),
    );

    // 再开菜单换成透视阴影：仍是同一套参数
    fireEvent.click(screen.getByRole("button", { name: "阴影：更多选项" }));
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "阴影" })).getByRole("button", {
        name: "透视阴影",
      }),
    );
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        shadow: expect.objectContaining({ kind: "set", shadow_kind: "perspective" }),
      }),
    );
  });

  it("样式面板：填充四分段 + 图案样式网格、阴影种类切换与距离 / 角度参数", async () => {
    const base = sceneWithRect();
    const items = [
      {
        ...base.items[0],
        fill: "#fff8ef",
        pattern: brickPattern,
        shadow: {
          color: "#000000",
          opacity: 0.4,
          blur: 8,
          offset_x: 3,
          offset_y: 3,
          shadow_kind: "inner",
        },
      },
    ];
    const { unmount } = await openEditorWith({ items, selection: selectionOfRect });
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    // 六种填充，当前是图案
    const kinds = screen.getByRole("group", { name: "填充类型" });
    expect(within(kinds).getAllByRole("button")).toHaveLength(6);
    expect(within(kinds).getByRole("button", { name: "图案填充" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // 图案样式网格：列出八种图案，点了换样式的请求体对
    const grid = await screen.findByRole("radiogroup", { name: "图案样式" });
    expect(within(grid).getAllByRole("radio")).toHaveLength(8);
    expect(within(grid).getByRole("radio", { name: "砖纹" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(grid).getByRole("radio", { name: "斜线" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        fill: expect.objectContaining({
          kind: "pattern",
          color: "#191919",
          tile: { style: "diagonal", background: "#fff8ef" },
        }),
      }),
    );

    // 阴影页签：当前是内阴影，参数是距离 + 角度（不是 X / Y 偏移）
    fireEvent.click(screen.getByRole("tab", { name: "阴影" }));
    expect(screen.getByRole("radiogroup", { name: "阴影位置" })).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: "内阴影" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("textbox", { name: "距离" })).toHaveValue("4.24");
    expect(screen.getByRole("textbox", { name: "角度" })).toHaveValue("45");
    expect(screen.queryByRole("textbox", { name: "X 偏移" })).toBeNull();
    // 换成透视阴影：只改种类，颜色 / 模糊 / 偏移都留着
    fireEvent.click(screen.getByRole("radio", { name: "透视阴影" }));
    expect(mocks.setElementStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({
        shadow: {
          kind: "set",
          color: "#000000",
          opacity: 0.4,
          blur: 8,
          offset_x: 3,
          offset_y: 3,
          shadow_kind: "perspective",
        },
      }),
    );
    unmount();
  });
});

// ---- mermaid ----
describe("Mermaid绘图", () => {
  /** 预览页替身：一张小纸、一个矩形与一段文字。 */
  const previewPage = () => ({
    index: 0,
    id: "m-preview",
    name: "",
    width: 240,
    height: 140,
    background: null,
    items: [
      {
        id: "m1",
        kind: "shape",
        x: 20,
        y: 20,
        width: 100,
        height: 40,
        rotation: 0,
        flip_h: false,
        flip_v: false,
        path: "M0 0 H100 V40 H0 Z",
        marker_path: null,
        detail_path: null,
        fill: "#ffffff",
        stroke: "#191919",
        stroke_width: 1,
        stroke_dasharray: null,
        shadow: null,
        shape: "rectangle",
        connector_kind: null,
        begin_arrow: null,
        end_arrow: null,
        text: [
          {
            content: "开始",
            x: 50,
            y: 20,
            width: 20,
            baseline_shift: 0,
            highlight: null,
            style: {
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
          },
        ],
        raw_text: "开始",
        ends: [],
      },
    ],
  });
  /** 解析结果替身（结构按契约，测试只关心 issues / preview 两个字）。 */
  const parseResult = (overrides: Record<string, unknown> = {}) =>
    ({ issues: [], preview: previewPage(), ...overrides }) as unknown as MermaidParseResult;
  const insertPayload = (call: number) =>
    mocks.mermaidInsert.mock.calls[call][0] as MermaidInsertRequest;

  /** 新建文档、切到插入选项卡、打开对话框。 */
  async function openMermaid() {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    fireEvent.click(screen.getByRole("button", { name: "Mermaid绘图" }));
    return screen.findByRole("dialog", { name: "Mermaid绘图" });
  }

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.getAppInfo.mockImplementation(() =>
      Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" }),
    );
    mocks.newDocument.mockImplementation(() => Promise.resolve(sceneWithRect()));
    mocks.getScene.mockImplementation(() => Promise.resolve(sceneWithRect()));
    mocks.quickStyleCatalog.mockImplementation(() => Promise.resolve(quickStyles));
    mocks.mermaidParse.mockImplementation(() => Promise.resolve(parseResult()));
    mocks.mermaidInsert.mockImplementation(() => Promise.resolve(sceneWithRect()));
  });

  it("打开对话框 → 有示例代码 → 调了解析 → 点插入调了插入命令并关闭", async () => {
    const dialog = await openMermaid();
    const code = within(dialog).getByRole("textbox", {
      name: "Mermaid 代码",
    }) as HTMLTextAreaElement;
    // 打开时预置了示例流程图（不是空框）
    expect(code.value).toContain("flowchart TD");
    // 输入停下后去解析（带的是框里的代码）
    await waitFor(() => expect(mocks.mermaidParse).toHaveBeenCalledTimes(1));
    expect(mocks.mermaidParse).toHaveBeenCalledWith({ code: code.value });
    // 预览按渲染项画出来：纸面 + 一个形状
    await waitFor(() => expect(dialog.querySelector("svg[role='img'] path")).not.toBeNull());
    const insert = within(dialog).getByRole("button", { name: "插入" });
    await waitFor(() => expect(insert).toBeEnabled());
    fireEvent.click(insert);
    await waitFor(() => expect(mocks.mermaidInsert).toHaveBeenCalledTimes(1));
    const payload = insertPayload(0);
    expect(payload.code).toBe(code.value);
    // 图的中心落在当前可视区（页面坐标）里；缩放照当前视口带上去
    // （落点精确到页面中心由引擎的单测覆盖，jsdom 里视口尺寸随别的用例的替身而变）
    const at = payload.at as { x: number; y: number };
    expect(at).toBeDefined();
    expect(at.x).toBeGreaterThanOrEqual(0);
    expect(at.y).toBeGreaterThanOrEqual(0);
    expect(at.x).toBeLessThanOrEqual(842);
    expect(at.y).toBeLessThanOrEqual(595);
    expect(payload.zoom).toBeGreaterThan(0);
    // 插入后对话框关闭，场景重新拉了一次
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(mocks.getScene).toHaveBeenCalled();
  });

  it("解析错误显示在对话框里，插入禁用；改好之后又能插入", async () => {
    mocks.mermaidParse.mockImplementation(() =>
      Promise.resolve(
        parseResult({
          issues: [{ line: 3, message: "无法识别的语句「A -> B」" }],
          preview: null,
        }),
      ),
    );
    const dialog = await openMermaid();
    const alert = await within(dialog).findByRole("alert");
    expect(alert).toHaveTextContent("第 3 行：无法识别的语句「A -> B」");
    const insert = within(dialog).getByRole("button", { name: "插入" });
    expect(insert).toBeDisabled();
    expect(dialog.querySelector("svg[role='img']")).toBeNull();
    // 插入没被调用
    expect(mocks.mermaidInsert).not.toHaveBeenCalled();

    const field = within(dialog).getByRole("textbox", {
      name: "Mermaid 代码",
    }) as HTMLTextAreaElement;
    fireEvent.click(within(alert).getByRole("button"));
    expect(field).toHaveFocus();
    expect(field.value.slice(field.selectionStart, field.selectionEnd)).toBe(
      field.value.split("\n")[2],
    );
    // 改好代码：下一次解析通过，问题消失、插入可用
    mocks.mermaidParse.mockImplementation(() => Promise.resolve(parseResult()));
    const code = within(dialog).getByRole("textbox", { name: "Mermaid 代码" });
    fireEvent.change(code, { target: { value: "flowchart TD\n  A --> B\n" } });
    await waitFor(() => expect(within(dialog).queryByRole("alert")).toBeNull());
    await waitFor(() => expect(insert).toBeEnabled());
    fireEvent.click(insert);
    await waitFor(() => expect(mocks.mermaidInsert).toHaveBeenCalledTimes(1));
    expect(insertPayload(0).code).toContain("A --> B");
  });

  it("取消关闭对话框，代码留着（再打开还是刚才的内容）", async () => {
    const dialog = await openMermaid();
    const code = within(dialog).getByRole("textbox", { name: "Mermaid 代码" });
    fireEvent.change(code, { target: { value: "flowchart LR\n  X --> Y\n" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    fireEvent.click(screen.getByRole("button", { name: "Mermaid绘图" }));
    const again = await screen.findByRole("dialog", { name: "Mermaid绘图" });
    expect(within(again).getByRole("textbox", { name: "Mermaid 代码" })).toHaveValue(
      "flowchart LR\n  X --> Y\n",
    );
    await waitFor(() =>
      expect(mocks.mermaidParse).toHaveBeenCalledWith({ code: "flowchart LR\n  X --> Y\n" }),
    );
    expect(mocks.mermaidInsert).not.toHaveBeenCalled();
  });
});

// ---- 插入表格 ----

describe("插入表格", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
  });

  /** 新建文档并切到「插入」选项卡（画布量不出尺寸，落点按页面中心算）。 */
  async function openInsertTab() {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
  }

  it("网格点选：按每列 90pt、每行 36pt 放到页面中心，带上当前主题", async () => {
    await openInsertTab();
    fireEvent.click(screen.getByRole("button", { name: "表格" }));
    const menu = await screen.findByRole("menu", { name: "表格" });
    fireEvent.click(within(menu).getByRole("button", { name: "3 × 2" }));
    expect(mocks.tableInsert).toHaveBeenLastCalledWith({
      rows: 3,
      cols: 2,
      header: false,
      // 842 × 595 的页面中心：421 - 180/2、297.5 - 108/2（取整）
      x: 331,
      y: 244,
      width: 180,
      height: 108,
      theme: "default",
      zoom: 1,
    });
  });

  it("对话框：勾表头后按填入的行列数插入", async () => {
    await openInsertTab();
    fireEvent.click(screen.getByRole("button", { name: "表格" }));
    const menu = await screen.findByRole("menu", { name: "表格" });
    fireEvent.click(within(menu).getByRole("button", { name: "插入表格选项…" }));
    const dialog = await screen.findByRole("dialog", { name: "插入表格" });
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "行数" }), {
      target: { value: "2" },
    });
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "列数" }), {
      target: { value: "4" },
    });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "包含表头行" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "插入" }));
    expect(mocks.tableInsert).toHaveBeenLastCalledWith({
      rows: 2,
      cols: 4,
      header: true,
      x: 241,
      y: 262,
      width: 360,
      height: 72,
      theme: "default",
      zoom: 1,
    });
  });
});

// ---- 超链接与注释 ----
describe("元素超链接与注释", () => {
  const selectedScene = () => sceneWithRect({ selection: selectionOfRect });

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    vi.clearAllMocks();
    mocks.newDocument.mockImplementation(() => Promise.resolve(selectedScene()));
    mocks.getScene.mockImplementation(() => Promise.resolve(selectedScene()));
    mocks.elementLinkSet.mockImplementation(() => Promise.resolve(selectedScene()));
    mocks.elementNoteSet.mockImplementation(() => Promise.resolve(selectedScene()));
  });

  async function openEditor() {
    const view = render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
    return view;
  }

  it("「插入 → 其他」的超链接 / 注释：打开对话框，确定后发命令并重取场景", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));

    const linkButton = screen.getByRole("button", { name: "超链接" });
    expect(linkButton).toBeEnabled();
    fireEvent.click(linkButton);
    expect(screen.getByRole("dialog", { name: "超链接" })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("链接地址"), {
      target: { value: "https://example.com/guide" },
    });
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(mocks.elementLinkSet).toHaveBeenCalledWith({
        link: "https://example.com/guide",
        zoom: 1,
      }),
    );
    await waitFor(() =>
      expect(screen.queryByRole("dialog", { name: "超链接" })).not.toBeInTheDocument(),
    );

    fireEvent.click(screen.getByRole("button", { name: "注释" }));
    const editor = screen.getByLabelText("注释内容");
    editor.textContent = "评审前先看这一段";
    fireEvent.input(editor);
    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(mocks.elementNoteSet).toHaveBeenCalledWith({
        id: "e1",
        note: "评审前先看这一段",
        zoom: 1,
      }),
    );
  });

  it("Cmd / Ctrl + 点击带链接的元素：打开链接；不带修饰键不打开", async () => {
    const base = sceneWithRect({ selection: selectionOfRect });
    const linked = { ...base, items: [{ ...base.items[0], link: "https://example.com/x" }] };
    mocks.newDocument.mockImplementation(() => Promise.resolve(linked));
    mocks.getScene.mockImplementation(() => Promise.resolve(linked));
    const { container } = await openEditor();
    const item = container.querySelector('[data-element-id="e1"]');
    if (!item) throw new Error("场景还没有渲染出来");
    fireEvent.pointerDown(item, {
      button: 0,
      buttons: 1,
      metaKey: true,
      clientX: 160,
      clientY: 140,
      pointerId: 5,
    });
    await waitFor(() =>
      expect(mocks.linkOpen).toHaveBeenCalledWith({ url: "https://example.com/x" }),
    );
    // 不按修饰键：照常拾取 / 拖动，不打开链接
    mocks.linkOpen.mockClear();
    fireEvent.pointerDown(item, {
      button: 0,
      buttons: 1,
      clientX: 160,
      clientY: 140,
      pointerId: 5,
    });
    expect(mocks.linkOpen).not.toHaveBeenCalled();
  });

  it("图形右键菜单里有「超链接…」「注释…」，点了打开对应的对话框", async () => {
    const { container } = await openEditor();
    const item = container.querySelector('[data-element-id="e1"]');
    if (!item) throw new Error("场景还没有渲染出来");
    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 9,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 140 });
    const menu = await screen.findByRole("menu", { name: "图形菜单" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "超链接…" }));
    expect(screen.getByRole("dialog", { name: "超链接" })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "超链接" })).not.toBeInTheDocument();

    fireEvent.pointerDown(item, {
      button: 2,
      buttons: 2,
      clientX: 160,
      clientY: 140,
      pointerId: 9,
    });
    fireEvent.contextMenu(item, { clientX: 160, clientY: 140 });
    const again = await screen.findByRole("menu", { name: "图形菜单" });
    fireEvent.click(within(again).getByRole("menuitem", { name: "注释…" }));
    expect(screen.getByRole("dialog", { name: "插入注释" })).toBeInTheDocument();
  });
});
