import { vi } from "vitest";

import documentColors from "@/lib/documentColors.json";
import { DEFAULT_VIEW, type EditorActions } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/**
 * 功能区测试共用的替身：每个动作都是 `vi.fn`，场景是「一页 + 一个带文字的矩形」。
 * 新页面默认开着自动扩展（与引擎一致）。
 */
// 文档色（填充 / 线条 / 文字）取自文档色板：替身里不写色值
const [white, ink] = documentColors.palette;

export function testScene(overrides: Record<string, unknown> = {}): SceneDto {
  const page = {
    id: "p1",
    name: "页面-1",
    index: 0,
    width: 842,
    height: 595,
    background: null,
    auto_expand: true,
  };
  const style = {
    font_family: "Microsoft YaHei",
    font_size: 10,
    color: ink,
    bold: false,
    italic: false,
    underline: false,
    align: "center",
    v_align: "middle",
    line_height: 1,
    list: "none",
    script: "none",
    highlight: null,
  };
  return {
    doc: {
      id: "d1",
      title: "未命名文档",
      page_count: 1,
      active_page: 0,
      can_undo: true,
      can_redo: false,
      dirty: false,
    },
    page,
    items: [
      {
        id: "e1",
        kind: "shape",
        x: 100,
        y: 100,
        width: 120,
        height: 80,
        text_box: { min_x: 0, min_y: 0, max_x: 120, max_y: 80 },
        rotation: 0,
        flip_h: false,
        flip_v: false,
        path: "M0 0 H120 V80 H0 Z",
        marker_path: null,
        fill: white,
        stroke: ink,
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
        raw_text: "开始节点",
        ends: [],
      },
    ],
    selection: null,
    marquee: null,
    guides: [],
    pages: [page],
    glue_points: [],
    waypoints: [],
    text_defaults: style,
    content_bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
    ...overrides,
  } as unknown as SceneDto;
}

const TEST_THEMES: ThemeSummary[] = [
  {
    id: "business",
    fills: [documentColors.palette[5]],
    line: ink,
    text: ink,
    connector: ink,
    colors: [],
    schemes: [
      {
        id: "light",
        fills: [documentColors.palette[5]],
        line: ink,
        text: ink,
        connector: ink,
        colors: [],
      },
      {
        id: "dark",
        fills: [documentColors.palette[1]],
        line: documentColors.palette[0],
        text: documentColors.palette[0],
        connector: documentColors.palette[0],
        colors: [],
      },
    ],
  },
  {
    id: "violet",
    fills: [documentColors.palette[18]],
    line: documentColors.palette[2],
    text: ink,
    connector: documentColors.palette[2],
    colors: [],
    schemes: [
      {
        id: "light",
        fills: [documentColors.palette[18]],
        line: documentColors.palette[2],
        text: ink,
        connector: documentColors.palette[2],
        colors: [],
      },
      {
        id: "dark",
        fills: [documentColors.palette[1]],
        line: documentColors.palette[0],
        text: documentColors.palette[0],
        connector: documentColors.palette[0],
        colors: [],
      },
    ],
  },
  {
    id: "warm",
    fills: [documentColors.palette[13]],
    line: documentColors.palette[15],
    text: ink,
    connector: documentColors.palette[15],
    colors: [],
    schemes: [
      {
        id: "light",
        fills: [documentColors.palette[13]],
        line: documentColors.palette[15],
        text: ink,
        connector: documentColors.palette[15],
        colors: [],
      },
      {
        id: "dark",
        fills: [documentColors.palette[1]],
        line: documentColors.palette[0],
        text: documentColors.palette[0],
        connector: documentColors.palette[0],
        colors: [],
      },
    ],
  },
];

/** 符号目录替身：基本形状两个、标题栏与容器一个。 */
const TEST_SYMBOLS: SymbolGroup[] = [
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
      {
        id: "ellipse",
        name: "",
        width: 100,
        height: 60,
        path: "M50 0 A50 30 0 1 0 50 60 A50 30 0 1 0 50 0 Z",
        details: "",
        filled: true,
      },
    ],
  },
  {
    category: "frame",
    name: "",
    symbols: [
      {
        id: "container",
        name: "",
        width: 160,
        height: 100,
        path: "M0 0 H160 V100 H0 Z",
        details: "M0 24 H160",
        filled: false,
      },
    ],
  },
];

type Spy = ReturnType<typeof vi.fn>;
export type TestActions = EditorActions & Record<string, Spy>;

/** 动作替身：`EditorActions` 的每个函数都是 `vi.fn`，`overrides` 覆盖个别字段。 */
export function makeActions(overrides: Record<string, unknown> = {}): TestActions {
  const actions: Record<string, unknown> = {
    scene: testScene(),
    tool: "select",
    nestedPick: false,
    keepOriginals: false,
    themes: TEST_THEMES,
    theme: "business",
    themeScheme: 0,
    symbols: TEST_SYMBOLS,
    catalogState: "ready",
    importSymbolPack: vi.fn(),
    libraryCategories: [],
    fonts: [],
    fontsLoading: false,
    view: DEFAULT_VIEW,
    zoom: 1,
    formatBrush: null,
    freehandConnector: false,
    sketchRecognize: false,
    setThemePreview: vi.fn(),
    pageStats: vi.fn(() => Promise.resolve([])),
    // 自定义放映方案：默认一份都没有（视图选项卡的下拉不出现）
    slideshows: [],
    // 样式面板的页签、上次使用的填充 / 线条 / 阴影、主题配色与快速样式（引擎随主题下发）、锁定纵横比
    styleTab: "fill",
    lastUsed: { fill: null, stroke: null, shadow: null },
    themeColors: [],
    themeFills: TEST_THEMES[0].fills,
    themeLine: TEST_THEMES[0].line,
    quickStyles: null,
    keepRatio: false,
    // 专注模式、页面导航小窗（状态栏 / 视图选项卡的开关）
    focusMode: false,
    canRestoreView: false,
    pageNav: false,
    pagePreview: false,
    layers: [],
    currentLayer: null,
    rulerUnit: "mm",
    ...overrides,
  };
  for (const name of Object.keys(ACTION_NAMES)) {
    if (!(name in actions)) actions[name] = vi.fn();
  }
  return actions as unknown as TestActions;
}

/** `EditorActions` 里全部函数字段的名字：没在 `makeActions` 里给值的都补成 `vi.fn`。 */
const ACTION_NAMES: Record<string, true> = {
  setTool: true,
  setDrawTool: true,
  selectAll: true,
  selectByKind: true,
  openSelectByKind: true,
  setConnectorKind: true,
  setRepeatTool: true,
  saveSelectionAsSymbol: true,
  arrange: true,
  clipboard: true,
  setStyle: true,
  setTextStyle: true,
  insertTable: true,
  setRulerUnit: true,
  addPage: true,
  page: true,
  copyStyle: true,
  applyTheme: true,
  insertSymbol: true,
  setLibraryCategories: true,
  loadFonts: true,
  setView: true,
  setNestedPick: true,
  openPanel: true,
  present: true,
  openCustomSlideshow: true,
  presentSlideshow: true,
  setZoom: true,
  zoomOut: true,
  zoomIn: true,
  fitPage: true,
  fitWidth: true,
  armFormatBrush: true,
  cancelFormatBrush: true,
  selectRibbonTab: true,
  openLibraryDialog: true,
  openFindReplace: true,
  newDocument: true,
  closeDocument: true,
  openDocument: true,
  insertSymbolChar: true,
  openStyleTab: true,
  rememberLastUsed: true,
  setKeepRatio: true,
  // 右键菜单 / 状态栏那一批
  setPageNav: true,
  // Mermaid 绘图
  openMermaid: true,
  setFocusMode: true,
  pasteAt: true,
  remove: true,
  editText: true,
  undo: true,
  redo: true,
  selectNone: true,
  recenterView: true,
  insertImage: true,
  replaceImage: true,
  openLayers: true,
  layerAction: true,
  moveToLayer: true,
  setFreehandConnector: true,
  editPorts: true,
  openExport: true,
  exportImage: true,
  print: true,
  // 页面装饰（设计 → 背景）的两个对话框入口
  openFrameTitle: true,
  openWatermark: true,
  openQrCode: true,
  openLink: true,
  openLinkDialog: true,
  openNoteDialog: true,
  openTooltipDialog: true,
  openCsvDiagram: true,
  cropImage: true,
  navBack: true,
  navForward: true,
  setReadOnly: true,
  openLayout: true,
  insertTemplate: true,
  openMaterials: true,
  openFlowSettings: true,
  openGridSetup: true,
  togglePagePreview: true,
  saveStyleDefault: true,
  openTimeline: true,
  openLinkMapping: true,
  openFormula: true,
  openVectorText: true,
  openAttachments: true,
  openMap: true,
  toggleVerticalText: true,
  toggleComments: true,
  newLibrary: true,
  toggleSymbolSheet: true,
  openVertical: true,
  editEmbeddedImage: true,
  openCapture: true,
  openSpelling: true,
  openSmartShape: true,
  frameView: true,
  openOutline: true,
  editTimeline: true,
  searchLibrary: true,
  openThemeStudio: true,
  openColorReplacement: true,
  openFloor: true,
  transferPage: true,
  savePage: true,
  openPrecision: true,
  retryCatalog: true,
  openZoomDialog: true,
  setKeepOriginals: true,
  chooseBackgroundImage: true,
  chooseFillImage: true,
};

/** 替身里全部函数的调用次数之和：点了一个控件，它没长就是没接任何动作。 */
export function callCount(actions: TestActions): number {
  return Object.values(actions)
    .filter((value): value is Spy => typeof value === "function" && "mock" in value)
    .reduce((sum, spy) => sum + spy.mock.calls.length, 0);
}
