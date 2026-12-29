import { FORMAT_KEYS, type FormatShortcutField } from "./shortcuts";
import type { PrecisionTool } from "@/lib/types/bindings/PrecisionTool";
import type { TreeScope } from "@/lib/types/bindings/TreeScope";
import { allowsStyle, selectionCaps } from "./selectionCaps";
import { GRID_DEFAULTS } from "./gridSettings";
import type { StyleDefaultRequest } from "@/lib/types/bindings/StyleDefaultRequest";
import type { TemplateInsertRequest } from "@/lib/types/bindings/TemplateInsertRequest";
import type { TextInsertRequest } from "@/lib/types/bindings/TextInsertRequest";
import { createContext, useContext } from "react";

import type { ImagePick } from "@/lib/imageAssets";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { AutoFit } from "@/lib/types/bindings/AutoFit";
import type { ClipboardAction } from "@/lib/types/bindings/ClipboardAction";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { ElementKindTag } from "@/lib/types/bindings/ElementKindTag";
import type { LayerIdRequest } from "@/lib/types/bindings/LayerIdRequest";
import type { LayerOrder } from "@/lib/types/bindings/LayerOrder";
import type { LayerSummary } from "@/lib/types/bindings/LayerSummary";
import type { LinkAction } from "@/lib/types/bindings/LinkAction";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { Point } from "@/lib/types/bindings/Point";
import type { PageStats } from "@/lib/types/bindings/PageStats";
import type { PortsAction } from "@/lib/types/bindings/PortsAction";
import { readRulerUnit, writeRulerUnit, type RulerUnit } from "@/lib/rulerUnits";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import type { StencilImportReport } from "@/lib/types/bindings/StencilImportReport";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";
import type { SlideshowSummary } from "@/lib/types/bindings/SlideshowSummary";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { QuickStyleCatalog } from "@/lib/types/bindings/QuickStyleCatalog";
import type { ThemeExtras } from "@/lib/types/bindings/ThemeExtras";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import type { ExportKind, ImageExportOptions } from "@/lib/export";

/** 样式请求去掉视口缩放：缩放是编辑器的状态，由它在转发时补上。 */
export type StyleChange = Omit<StyleRequest, "zoom">;

/** 画布工具：选择（默认）/ 绘图（「形状」工具：拖出矩形、椭圆或画一条线）/ 文本（点一下或拖出一个文本框）/
 *  连接线（拖一条线，可以是自由曲线）/ 连接点（给图形加 / 拖 / 删自定义连接点）/
 *  橡皮擦（拖一条路径划掉元素）/ 油漆桶（点封闭面填一块同形多边形）。 */
export type Tool =
  | "select"
  | "laneDivider"
  | "lasso"
  | "draw"
  | "text"
  | "connector"
  | "ports"
  | "textFrame"
  | "shapeText"
  | "textAdjust"
  | "penTool"
  | "moveAnchor"
  | "addAnchor"
  | "deleteAnchor"
  | "convertAnchor"
  | "eraser"
  | "bucket";

/** 「形状」工具当前画的东西；`line` 是线条工具（用不带箭头的直线承载）。 */
export type DrawingShape =
  "rectangle" | "ellipse" | "rounded_rectangle" | "pentagon" | "star5" | "quarter_arc" | "spiral";
export type DrawTool = DrawingShape | "line" | "bezier" | "pencil";

/** 元素种类（「按类型选择」用）：与渲染项的 `kind` 同一组取值。 */
export type ElementKind = ElementKindTag;

/** 文字块属性的补丁（自动换行 / 文本框大小随文字走）；为 null 的不改。 */
interface TextPropsPatch {
  wrap?: boolean | null;
  auto_fit?: AutoFit | null;
}

/** 「选择性粘贴」里可选的格式：图形数据、图片和纯文本（粘成文本框）。 */
export type PasteFormat = "elements" | "text" | "image";

/**
 * 图层操作（去掉缩放：缩放是编辑器的状态，由编辑器在转发时补上）。每一项都是一步撤销。
 * 图层标识 `null` 是默认层；图层顺序就是显示层级（后面的盖住前面的），默认层始终在最下面。
 */
export type LayerAction =
  /** 新建图层（放在最上面并设为当前层）；不给名字引擎起「图层-N」。 */
  | { kind: "add"; name?: string }
  /** 删除图层，未指定目标时移至默认层。 */
  | ({ kind: "remove"; id: string | null } & Pick<LayerIdRequest, "destination" | "delete_count">)
  /** 改名：默认层没有名字可改（引擎会报错）。 */
  | { kind: "rename"; id: string; name: string }
  /** 上移 / 下移 / 挪到某个位置：「上」是盖住别的层的那一头。 */
  | { kind: "reorder"; id: string; order: LayerOrder }
  /** 改某一层的可见 / 锁定，或把它设为当前层（没给的项不改）；`view_only` 只在编辑画布隐藏 / 恢复
   *  这一层（会话级，不改文档、不入撤销、不落库）。 */
  | {
      kind: "set";
      id: string | null;
      visible?: boolean;
      locked?: boolean;
      active?: boolean;
      printable?: boolean;
      view_only?: boolean;
    }
  /** 把元素移到某一层（落在新层的最上面）；不给 `ids` 就是当前选择集。 */
  | { kind: "move_elements"; layer: string | null; ids?: string[] };

/**
 * 功能区里有内容的选项卡（标识与语言包的 `tabs.*` 一致）。入口要把用户带到某个选项卡时用它——
 * 比如「背景视图」把功能区切到「设计」，页面设置与背景颜色都在那里。
 */
export type RibbonTabId = "home" | "insert" | "design" | "view" | "symbols" | "advanced" | "ai";
/** 样式面板的三个页签：填充 / 线条 / 阴影。 */
export type StyleTab = "fill" | "line" | "shadow";
export const STYLE_TABS: readonly StyleTab[] = ["fill", "line", "shadow"];

/**
 * 「上次使用的值」：填充 / 线条 / 阴影三个分离按钮的主区一键套用它。记在本地，下次打开还在；
 * 没用过的那项是 null，主区退回当前主题的第一个填充色 / 线条色 / 第一个阴影预置。
 */
export interface LastUsedStyle {
  fill: Fill | null;
  stroke: StrokePatch | null;
  shadow: ShadowPatch | null;
}

const EMPTY_LAST_USED: LastUsedStyle = { fill: null, stroke: null, shadow: null };

/** 画布的显示开关（视图选项卡的「显示」组）。 */
export interface ViewSettings {
  ruler: boolean;
  /** 隐藏参考线时，标尺线不参与吸附。图形之间的吸附仍由 `snap` 单独控制。 */
  guides: boolean;
  /** 粘附：拖动时吸到参考线 / 邻居上。关掉后拖动不再吸附（手势帧带 `snap: false`），
   *  按住 Alt 可以临时不吸。 */
  snap: boolean;
  grid: boolean;
  /** 分页符：内容伸出页面时，把邻接的「页」用虚线框画出来。 */
  pageBreak: boolean;
  /** 页边距线。 */
  margins: boolean;
  /** 动作按钮：悬浮到图形上时的四向「+」。 */
  actionButton: boolean;
  /** 极速连接：悬浮到图形上就显示胶点，不用先选中就能拉连接线。 */
  quickLink: boolean;
  /** 背景视图：淡化页面内容，只看页面背景（临时的，不记到本地）。 */
  background: boolean;
  gridAuto: boolean;
  gridNumbers: typeof GRID_DEFAULTS;
  noteDisplay: "icon" | "expand" | "hide";
  nativeCanvas?: boolean;
  pinLaneTitles?: boolean;
  containsOnly?: boolean;
  highlightFlow?: boolean;
  fullFlow?: boolean;
  animateFlow?: boolean;
  flowOptions?: import("./flowOptions").FlowOptions;
  canvasQuickTools: boolean;
}

/** 显示开关的默认值：除网格线外都开着（与参考软件的默认一致）。 */
export const DEFAULT_VIEW: ViewSettings = {
  ruler: true,
  guides: true,
  snap: true,
  grid: false,
  pageBreak: true,
  margins: true,
  actionButton: true,
  quickLink: true,
  background: false,
  gridAuto: true,
  gridNumbers: GRID_DEFAULTS,
  noteDisplay: "icon",
  nativeCanvas: true,
  pinLaneTitles: false,
  canvasQuickTools: true,
};

/** 记到本地的显示开关；背景视图是临时状态，不记。 */
export const PERSISTED_VIEW = [
  "ruler",
  "guides",
  "snap",
  "grid",
  "pageBreak",
  "margins",
  "actionButton",
  "quickLink",
  "gridAuto",
  "nativeCanvas",
  "pinLaneTitles",
  "canvasQuickTools",
  "containsOnly",
  "highlightFlow",
  "fullFlow",
  "animateFlow",
] as const satisfies readonly (keyof ViewSettings)[];

/**
 * 功能区与面板能对编辑器做的动作。契约放在 lib：ribbon / panels 只依赖它，
 * 实现由 editor 模块在渲染时提供（架构策略里 ribbon、panels 不能反向依赖 editor）。
 */
export interface EditorActions {
  /** 当前场景；没打开文档时为 null。 */
  scene: SceneDto | null;
  tool: Tool;
  setTool: (tool: Tool) => void;
  /** 对当前选择集做排列类操作。 */
  arrange: (action: ArrangeAction) => void;
  /** 剪贴板：复制 / 剪切 / 粘贴 / 再制。 */
  clipboard: (action: ClipboardAction) => void;
  /** 「粘贴到此处」：把剪贴板内容的包围盒中心放到 `at`（文档坐标）。 */
  pasteAt: (at: Point) => void;
  /** 删除当前选择集。 */
  remove: () => void;
  /** 进入文字编辑：编辑唯一选中的元素。 */
  editText: () => void;
  undo: () => void;
  redo: () => void;
  /** 取消选择。 */
  selectNone: () => void;
  /** 视图回到居中：平移归零。 */
  recenterView: () => void;
  /** 专注模式：画布和浮动工具（功能区、左栏、面板、状态栏都不画），Esc 退出。 */
  focusMode: boolean;
  setFocusMode: (on: boolean) => void;
  /** 页面导航器（画布右下角的小窗）：开着时在里面拖动就平移视图。 */
  pageNav: boolean;
  setPageNav: (on: boolean) => void;
  /** 对当前选择集改样式（为 null 的字段不改）。 */
  setStyle: (req: StyleChange) => void;
  /** 对当前选择集里带文字的元素改文字样式。 */
  setTextStyle: (patch: TextStylePatch) => void;
  /** 插入一个带预置文字样式的文本框（左栏「文字」面板）：按 `size` 放到可视区正中并直接进入编辑，
   *  样式与插入是同一步撤销。 */
  insertStyledText: (
    style: TextStylePatch,
    size: { width: number; height: number },
    at?: Point,
  ) => void;
  /** 插入空白页（插到当前页之后并切过去）。 */
  addPage: () => void;
  /** 对当前页做页面设置（尺寸 / 背景色 / 复制 / 移动…）。 */
  page: (action: PageAction) => void;
  /** 格式刷：把 `source` 的样式套到 `targets`。 */
  copyStyle: (source: string, targets: string[]) => void;
  /** 内置主题目录（会话建立时取一次，顺序即界面上的展示顺序）。 */
  themes: ThemeSummary[];
  /** 当前页最近套用的主题，连同它所在的文档与页面（给画廊 / 主题面板标出「当前」）。 */
  theme: string | null;
  /** 给当前页套用内置主题（按 id）。`scheme` 是配色方案下标：不给就沿用文档当前记的方案
   *  （换了主题用第 0 组）——「颜色」菜单选方案时带下标，画廊与「一键美化」不带。 */
  applyTheme: (theme: string, scheme?: number, extras?: ThemeExtras) => void;
  /** 内置符号目录（会话建立时取一次）：符号库面板、替换形状菜单照它画缩略图。 */
  symbols: SymbolGroup[];
  /** 插入一个符号（目录里的标识：内置形状名，或 `包/符号`）：放到可视区正中的空位上（引擎负责级联错开）。 */
  insertSymbol: (id: string) => void;
  /**
   * 导入一个符号包（文件的 JSON 文本）：引擎校验、存进符号包目录、登进符号库，面板与「形状」菜单
   * 随即有它。成功返回导入结果；包有问题时抛出，消息可直接展示。
   */
  importSymbolPack: (json: string) => Promise<StencilImportReport>;
  /** 把一个符号插到页面坐标 (x, y)：符号的中心落在那里（从符号库拖到画布上松开时用）。
   *  不限找空位的范围（`within` 为 null）。 */
  insertSymbolAt: (shape: ShapeKind, stencil: string | null, x: number, y: number) => void;
  /** 打开「存为符号」对话框：把当前唯一选中的图形存进「我的库」（符号库面板与画布右键菜单共用）。 */
  saveSelectionAsSymbol: (library?: string) => void;
  /** 执行「存为符号」：把当前选中的图形以这个名称存进「我的库」（同名替换），成功后目录随即有它。
   *  失败时抛出，消息可直接展示。 */
  saveSymbol: (name: string) => Promise<void>;
  /** 从「我的库」里删掉一个符号（`my_library/<符号>`）。失败时抛出，消息可直接展示。 */
  removeLibrarySymbol: (symbol: string) => Promise<void>;
  /** 符号库面板里显示的分类（标识）。 */
  libraryCategories: string[];
  setLibraryCategories: (categories: string[]) => void;
  /** 系统字体族；第一次打开字体列表时才取，取到之前是空数组。 */
  fonts: string[];
  loadFonts: () => void;
  /** 画布的显示开关；改了会记到本地（背景视图除外）。 */
  view: ViewSettings;
  setView: (patch: Partial<ViewSettings>) => void;
  /** 打开 / 收起右侧面板（样式 / 操作指南；标识与 `panels/RightRail` 的 `PanelId` 一致）。 */
  openPanel: (panel: "style" | "guide" | "slides" | "properties" | null) => void;
  /** 样式面板当前所在的页签。 */
  styleTab: StyleTab;
  /** 打开右侧样式面板并落到指定的页签（功能区弹层底部的「填充选项…」走这里）。 */
  openStyleTab: (tab: StyleTab) => void;
  /** 上次使用的填充 / 线条 / 阴影（记在本地）；null 表示还没用过。 */
  lastUsed: LastUsedStyle;
  /** 记下这次用过的值（只给要记的那几项）。 */
  rememberLastUsed: (patch: Partial<LastUsedStyle>) => void;
  /** 当前主题的「主题颜色」：引擎下发，按基准色分组、每组 5 档（亮 → 暗）。没套主题时是默认主题的。 */
  themeColors: readonly string[];
  /** 当前主题的填充取色序列（浅 → 深）；第一个是「上次使用的填充」还没有时主体套用的颜色。 */
  themeFills: readonly string[];
  /** 当前主题的线条色：「上次使用的线条」还没有时主体套用的颜色。 */
  themeLine: string;
  /** 当前主题的快速样式（图形 / 连接线 / 文本框三类）；还没取到时为 null。 */
  quickStyles: QuickStyleCatalog | null;
  /** 「大小」里锁定纵横比的开关（记在本地）。 */
  keepRatio: boolean;
  setKeepRatio: (value: boolean) => void;
  /** 幻灯片演示：从首页开始 / 从当前页开始（放到最后一页）/ 只预览当前页。 */
  present: (mode: "first" | "current" | "preview") => void;
  /** 自定义幻灯片：打开「自定义放映方案」对话框（管理保存过的方案，也可以临时勾选页面直接放映）。 */
  openCustomSlideshow: () => void;
  /** 当前缩放（1 = 100%），限制在 10%–400%。 */
  zoom: number;
  setZoom: (zoom: number) => void;
  /** 缩小 / 放大一步（按比例，到范围边界就停）。 */
  zoomOut: () => void;
  zoomIn: () => void;
  /** 整页适配：让整页带留白放进视口。 */
  fitPage: () => void;
  /** 页宽适配：让页面宽度带左右留白放进视口。 */
  fitWidth: () => void;
  /** 格式刷：已吸取样式的源元素；null 表示没在格式刷状态。 */
  formatBrush: string | null;
  /** 吸取当前唯一选中元素的样式，进入格式刷状态。 */
  armFormatBrush: () => void;
  cancelFormatBrush: () => void;
  /** 切换功能区的当前选项卡（入口要把用户带到某个选项卡时用）。 */
  selectRibbonTab: (tab: RibbonTabId) => void;
  /** 打开符号库目录对话框（左侧符号库面板的「管理」「更多符号」开的也是它）。 */
  openLibraryDialog: () => void;
  /** 打开「查找和替换」对话框（高级选项卡 / Cmd / Ctrl + F）。 */
  openFindReplace: () => void;
  /** 新建空白文档：与标题栏「+」、首页「新建」是同一个动作。 */
  newDocument: () => void;
  /** 关闭当前文档：与文档标签上的关闭是同一个动作。 */
  closeDocument: () => void;
  /** 形状统计：每一页的图形 / 连接线 / 文本框个数（只读）。 */
  pageStats: () => Promise<PageStats[]>;
  /**
   * 插入一个特殊字符（「字体符号」）：正在编辑文字就插进编辑框的光标处（随后照常提交），
   * 没在编辑就新建一个文本框并写入它。
   */
  insertSymbolChar: (char: string) => void;
  /** 全选当前页的未锁定元素（成组的按整组选）。 */
  selectAll: () => void;
  /** 按类型选择：选中当前页上指定种类的未锁定元素（成组的按整组选）。 */
  selectByKind: (kinds: ElementKind[], layers?: (string | null)[], scope?: TreeScope) => void;
  /** 打开「按类型选择」对话框（勾选种类，确定后调 `selectByKind`）。 */
  openSelectByKind: () => void;
  /** 嵌套选择：点组成员 / 框到组成员只选成员，不扩成整组。 */
  nestedPick: boolean;
  setNestedPick: (nested: boolean) => void;
  /** 「形状」工具当前用的绘图工具；选一个就切到绘图工具。 */
  drawTool: DrawTool;
  setDrawTool: (tool: DrawTool) => void;
  /** 连接线工具当前的线型；选一种就切到连接线工具。 */
  connectorKind: ConnectorKind;
  setConnectorKind: (kind: ConnectorKind) => void;
  /** 重复当前工具：开着时画完一个图形 / 一条线 / 一个文本框后不回选择工具（F4 切换）。 */
  repeatTool: boolean;
  setRepeatTool: (repeat: boolean) => void;
  /** 新画的连接线自动避障（没选中连接线时的默认值；选中了连接线时改那几条，走 `setStyle`）。 */
  avoidObstacles: boolean;
  setAvoidObstacles: (avoid: boolean) => void;
  /** 改选中元素的文字块属性（自动换行 / 文本框大小随文字走）；为 null 的不改。 */
  setTextProps: (patch: TextPropsPatch) => void;
  /** 格式刷锁定（双击按钮）：套用一次后不收，接着套到后面选中的元素上；Esc 或再点按钮解除。 */
  formatBrushLocked: boolean;
  lockFormatBrush: () => void;
  /** 打开「选择性粘贴」对话框：列出剪贴板现有内容能粘成的格式。 */
  openPasteSpecial: () => void;
  /** 选择性粘贴：按给定格式粘贴（图形数据走与「粘贴」同一条路，纯文本粘成文本框）。 */
  pasteSpecial: (format: PasteFormat) => void;
  /** 打开「打开」对话框：列出库里的全部文档，点一份就打开或切过去（「文件」弹层的「打开」）。
   *  没接对话框时为 null，那一项禁用。 */
  openDocument: (() => void) | null;
  /**
   * 插入图片。不给 `pick` 就先选文件（桌面端开系统的文件对话框，浏览器里开文件选择框）；给了直接用它
   * （拖进画布的文件、拖进窗口的文件路径，一次可以有好几张）。`at` 是图片中心的页面坐标，不给就是
   * 可视区正中。图片画多大由引擎按像素尺寸定（比可视区大就等比缩到装得下）。
   */
  insertImage: (pick?: ImagePick | ImagePick[], at?: Point) => void;
  /** 换掉一张图片的内容（图片工具条、样式面板的「替换图片」）：位置、尺寸、旋转、边框与阴影都不动。 */
  replaceImage: (id: string, pick?: ImagePick) => void;
  /** 打开「图层」对话框（视图选项卡的「图层」）：非模态的浮窗，开着的时候画布照常可用。 */
  openLayers: () => void;
  /** 当前页的图层（自下而上，第一个永远是默认层）。 */
  layers: LayerSummary[];
  /** 当前层（新插入的元素进这一层）；null 是默认层。 */
  currentLayer: string | null;
  /**
   * 图层操作（新建 / 删除 / 改名 / 上移下移 / 显示、锁定与设为当前层 / 把选中的元素移到某一层）：
   * 每个操作是一步撤销，成功返回新场景；失败时抛出，消息可直接展示。
   */
  layerAction: (action: LayerAction) => Promise<SceneDto | null>;
  /** 连接线工具接下来画的是不是自由曲线：「开始」选项卡的「自由曲线」开关，会话内状态（不落库）。 */
  freehandConnector: boolean;
  setFreehandConnector: (on: boolean) => void;
  /** 连接点工具的修改（加 / 移动 / 删除 / 重置），每种各是一步撤销。 */
  editPorts: (action: PortsAction) => void;
  /**
   * 导出：`image` 打开「导出为图片」的选项浮层；`pdf` / `svg` 直接走保存流程
   * （桌面端弹「另存为」，浏览器下载）。
   */
  openExport: (kind: ExportKind, scope?: "current" | "selection" | "settings") => void;
  /**
   * 按选项导出图片（范围 / 清晰度 / 透明背景），`onProgress` 报进度（已完成的页数、总页数）。
   * 返回保存的文件数；0 是用户取消。失败时抛出，消息可直接展示。
   */
  exportImage: (
    options: ImageExportOptions,
    onProgress?: (done: number, total: number) => void,
  ) => Promise<number>;
  /** 打印：每页一张纸，纸张尺寸跟随页面尺寸。 */
  print: () => void;
  /** 当前文档保存过的自定义放映方案（标识、名字、此刻要播放的页面下标），按保存先后；
   *  随场景下发，没有方案时是空数组。 */
  slideshows: SlideshowSummary[];
  /** 按一套保存过的方案放映（`pages` 是方案里要播放的页面下标，按顺序）。 */
  presentSlideshow: (pages: number[]) => void;
  /** 文档记住的当前配色方案下标（`theme` 为 null 时无意义，按 0 算）。 */
  themeScheme: number;
  /** 打开「边框和标题选项」对话框（当前页的边框与标题；改动即时生效、整段算一步撤销）。 */
  openFrameTitle: () => void;
  /** 打开「自定义水印」对话框（当前页的文字水印；改动即时生效、整段算一步撤销）。 */
  openWatermark: () => void;
  /** 打开「Mermaid绘图」对话框（插入 → 插图 → Mermaid绘图）：左边写代码、右边预览，插入后是可编辑的原生图形。 */
  openMermaid: () => void;
  /**
   * 插入表格：`rows × cols` 个矩形单元格（同一组），放到可视区正中，默认每列 90pt、每行 36pt。
   * 插入后整组选中，整张表是一步撤销；`header` 为真时第 0 行加粗、填主题浅底。
   */
  insertTable: (rows: number, cols: number, header: boolean, at?: Point) => void;
  /** 打开「插入二维码」对话框（插入 → 插图 → 二维码）。 */
  openQrCode: () => void;
  /** 打开一个链接（交给系统的默认浏览器）；带动作时先执行动作（显示图层 / 折叠组），失败时走编辑器的错误横幅。 */
  openLink: (url: string, actions?: LinkAction[]) => void;
  /** 打开「超链接」对话框（右键菜单与「插入 → 其他」共用）：预填当前选择集现有的链接。 */
  openLinkDialog: () => void;
  /** 打开「注释」对话框（右键菜单与「插入 → 其他」共用）：作用于最后选中的元素。 */
  openNoteDialog: () => void;
  /** 标尺单位（看图的习惯，记在本地）：设计 → 页面设置的「单位」与标尺左上角共用。 */
  rulerUnit: RulerUnit;
  setRulerUnit: (unit: RulerUnit) => void;
  openLayout: () => void;
  openMaterials: (
    pane: "template" | "chart" | "image" | "icon" | "sticker" | "timeline" | "echarts",
  ) => void;
  insertTemplate: (
    id: string,
    at?: Point,
    values?: TemplateInsertRequest["values"],
    timelineCount?: TemplateInsertRequest["timeline_count"],
  ) => void;
  textDefaults?: Pick<TextInsertRequest, "wrap" | "auto_fit" | "style">;
  setTextDefaults?: (next: Pick<TextInsertRequest, "wrap" | "auto_fit" | "style">) => void;
  saveStyleDefault: (request: StyleDefaultRequest) => Promise<boolean>;
  fontsLoading: boolean;
  openFlowSettings: () => void;
  openGridSetup: () => void;
  pagePreview: boolean;
  togglePagePreview: () => void;
  openTimeline: () => void;
  openLinkMapping: () => void;
  openFormula: () => void;
  /** 打开矢量文本输入窗口。 */
  openVectorText: () => void;
  openAttachments: (id?: string) => void;
  openMap: () => void;
  verticalTextActive?: boolean;
  toggleVerticalText: () => void;
  commentsOpen?: boolean;
  toggleComments: () => void;
  newLibrary: () => void;
  symbolSheetOpen?: boolean;
  toggleSymbolSheet: () => void;
  shapeDataOpen?: boolean;
  openVertical: () => void;
  editEmbeddedImage: (id: string, href?: string | null) => boolean;
  openCapture: (fromFile?: boolean) => void;
  openSpelling: () => void;
  openSmartShape: () => void;
  frameView: (target: "selection" | "content" | "previous") => void;
  canRestoreView: boolean;
  openOutline: () => void;
  editTimeline: () => void;
  searchLibrary: (query: string) => void;
  openThemeStudio: (personal?: boolean) => void;
  openColorReplacement: () => void;
  openFloor: () => void;
  transferPage: (id: string) => void;
  savePage: (id: string) => void;
  openPrecision: (tool: PrecisionTool, at?: Point) => void;
  catalogState: "loading" | "ready" | "failed";
  retryCatalog: () => void;
  openZoomDialog: () => void;
  moveToLayer: (layer: string | null, ids: string[]) => void;
  keepOriginals: boolean;
  setKeepOriginals: (keep: boolean) => void;
  chooseBackgroundImage: () => void;
  chooseFillImage: (fill: Fill) => void;
  /** 打开「悬停提示」对话框（作用于最后选中的元素）。 */
  openTooltipDialog: () => void;
  /** 打开「CSV 转成图」对话框。 */
  openCsvDiagram: () => void;
  /** 进入图片的裁剪模式（非破坏裁剪：拖手柄改裁剪区，Enter 应用、Esc 还原）。 */
  cropImage: (id: string) => void;
  /** 页面导航：后退 / 前进到上一页 / 下一页（跨页跳转，含页面链接）。 */
  navBack: () => void;
  navForward: () => void;
  /** 只读查看模式：开着时只能选择、缩放平移、切页与放映；换文档恢复可写。 */
  setReadOnly: (on: boolean) => void;
  /** 「手绘识别」：铅笔（自由曲线）收尾先试识别成直线 / 箭头 / 矩形 / 椭圆 / 菱形 / 三角形；会话内状态（不落库）。 */
  sketchRecognize: boolean;
  setSketchRecognize: (on: boolean) => void;
  /** 主题画廊 / 配色方案的悬停预览：给定时画布暂时盖上按该主题（与方案）渲染的当前页，`null` 收起。 */
  setThemePreview: (preview: { theme: string; scheme: number } | null) => void;
  /** 推挤移动：拖动时把被新外框压到的其他元素沿重叠较小的轴推开（默认关，记在本地）。 */
  springMove: boolean;
  setSpringMove: (on: boolean) => void;
  /** 组钻取：进入某个组（只看 / 只改组内成员与组内连接线）或退出（`null`）。 */
  viewDrill: (group: string | null) => void;
}

const noop = () => undefined;

/** 没有编辑器时的占位（单独渲染功能区 / 面板时用）：所有动作都是空操作。 */
const EMPTY_ACTIONS: EditorActions = {
  scene: null,
  tool: "select",
  setTool: noop,
  arrange: noop,
  clipboard: noop,
  pasteAt: noop,
  remove: noop,
  editText: noop,
  undo: noop,
  redo: noop,
  selectNone: noop,
  recenterView: noop,
  focusMode: false,
  setFocusMode: noop,
  pageNav: false,
  setPageNav: noop,
  setStyle: noop,
  setTextStyle: noop,
  insertStyledText: noop,
  addPage: noop,
  page: noop,
  copyStyle: noop,
  themes: [],
  theme: null,
  applyTheme: noop,
  symbols: [],
  insertSymbol: noop,
  importSymbolPack: () => Promise.reject(new Error("没有打开的编辑器")),
  insertSymbolAt: noop,
  saveSelectionAsSymbol: noop,
  saveSymbol: () => Promise.reject(new Error("没有打开的编辑器")),
  removeLibrarySymbol: () => Promise.reject(new Error("没有打开的编辑器")),
  libraryCategories: [],
  setLibraryCategories: noop,
  fonts: [],
  loadFonts: noop,
  view: DEFAULT_VIEW,
  setView: noop,
  openPanel: noop,
  styleTab: "fill",
  openStyleTab: noop,
  lastUsed: EMPTY_LAST_USED,
  rememberLastUsed: noop,
  themeColors: [],
  themeFills: [],
  themeLine: "",
  quickStyles: null,
  keepRatio: false,
  setKeepRatio: noop,
  present: noop,
  openCustomSlideshow: noop,
  zoom: 1,
  setZoom: noop,
  zoomOut: noop,
  zoomIn: noop,
  fitPage: noop,
  fitWidth: noop,
  formatBrush: null,
  armFormatBrush: noop,
  cancelFormatBrush: noop,
  selectRibbonTab: noop,
  openLibraryDialog: noop,
  openFindReplace: noop,
  newDocument: noop,
  closeDocument: noop,
  pageStats: () => Promise.resolve([]),
  insertSymbolChar: noop,
  selectAll: noop,
  selectByKind: noop,
  openSelectByKind: noop,
  nestedPick: false,
  setNestedPick: noop,
  drawTool: "rectangle",
  setDrawTool: noop,
  connectorKind: "orthogonal",
  setConnectorKind: noop,
  repeatTool: false,
  setRepeatTool: noop,
  avoidObstacles: true,
  setAvoidObstacles: noop,
  setTextProps: noop,
  formatBrushLocked: false,
  lockFormatBrush: noop,
  openPasteSpecial: noop,
  pasteSpecial: noop,
  openDocument: null,
  insertImage: noop,
  replaceImage: noop,
  openLayers: noop,
  layers: [],
  currentLayer: null,
  layerAction: () => Promise.reject(new Error("没有打开的编辑器")),
  freehandConnector: false,
  setFreehandConnector: noop,
  editPorts: noop,
  openExport: noop,
  exportImage: () => Promise.reject(new Error("没有打开的编辑器")),
  print: noop,
  slideshows: [],
  presentSlideshow: noop,
  themeScheme: 0,
  openFrameTitle: noop,
  openWatermark: noop,
  openMermaid: noop,
  insertTable: noop,
  openQrCode: noop,
  openLink: noop,
  openLinkDialog: noop,
  openNoteDialog: noop,
  rulerUnit: readRulerUnit(),
  setRulerUnit: writeRulerUnit,
  openLayout: noop,
  openMaterials: noop,
  insertTemplate: noop,
  textDefaults: {},
  setTextDefaults: noop,
  saveStyleDefault: async () => false,
  fontsLoading: false,
  openFlowSettings: noop,
  openGridSetup: noop,
  pagePreview: false,
  togglePagePreview: noop,
  openTimeline: noop,
  openLinkMapping: noop,
  openFormula: noop,
  openVectorText: noop,
  openAttachments: noop,
  openMap: noop,
  toggleVerticalText: noop,
  toggleComments: noop,
  newLibrary: noop,
  toggleSymbolSheet: noop,
  openVertical: noop,
  editEmbeddedImage: () => false,
  openCapture: noop,
  openSpelling: noop,
  openSmartShape: noop,
  frameView: noop,
  canRestoreView: false,
  openOutline: noop,
  editTimeline: noop,
  searchLibrary: noop,
  openThemeStudio: noop,
  openColorReplacement: noop,
  openFloor: noop,
  transferPage: noop,
  savePage: noop,
  openPrecision: noop,
  catalogState: "ready",
  retryCatalog: noop,
  openZoomDialog: noop,
  moveToLayer: noop,
  keepOriginals: false,
  setKeepOriginals: noop,
  chooseBackgroundImage: noop,
  chooseFillImage: noop,
  openTooltipDialog: noop,
  openCsvDiagram: noop,
  cropImage: noop,
  navBack: noop,
  navForward: noop,
  setReadOnly: noop,
  sketchRecognize: false,
  setSketchRecognize: noop,
  setThemePreview: noop,
  springMove: false,
  setSpringMove: noop,
  viewDrill: noop,
};

export const EditorActionsContext = createContext<EditorActions>(EMPTY_ACTIONS);

/** 取当前编辑器动作。 */
export function useEditorActions(): EditorActions {
  return useContext(EditorActionsContext);
}

/** 把零散的样式改动补齐成完整请求（没给的字段为 null = 不改）。 */
export function styleChange(patch: Partial<StyleChange>): StyleChange {
  return {
    fill: null,
    stroke: null,
    begin_arrow: null,
    end_arrow: null,
    connector_kind: null,
    shadow: null,
    // 文字色是可选字段：不带就是不改（带了 null 也不改）
    ...(patch.text_color === undefined ? {} : { text_color: patch.text_color }),
    ...patch,
  };
}

/** 线条的字段级补丁：没给的字段为 null（不改）。透明度是可选字段，没给就不带。 */
export function strokePatch(patch: Partial<StrokePatch>): StrokePatch {
  return {
    color: patch.color ?? null,
    width: patch.width ?? null,
    dash: patch.dash ?? null,
    ...(patch.compound !== undefined ? { compound: patch.compound } : {}),
    ...(patch.line_gradient ? { line_gradient: patch.line_gradient } : {}),
    ...(patch.clear_line_gradient ? { clear_line_gradient: true } : {}),
    ...(patch.line_gradient_angle !== undefined
      ? { line_gradient_angle: patch.line_gradient_angle }
      : {}),
    ...(patch.line_gradient_to !== undefined ? { line_gradient_to: patch.line_gradient_to } : {}),
    ...(patch.line_cap !== undefined ? { line_cap: patch.line_cap } : {}),
    ...(patch.arrow_scale !== undefined ? { arrow_scale: patch.arrow_scale } : {}),
    ...(patch.begin_arrow_scale !== undefined
      ? { begin_arrow_scale: patch.begin_arrow_scale }
      : {}),
    ...(patch.corner_radius !== undefined ? { corner_radius: patch.corner_radius } : {}),
    ...(patch.sketch !== undefined ? { sketch: patch.sketch } : {}),
    ...(patch.end_arrow_scale !== undefined ? { end_arrow_scale: patch.end_arrow_scale } : {}),
    ...(patch.opacity !== undefined ? { opacity: patch.opacity } : {}),
  };
}

/** 文字样式的字段级补丁：没给的字段为 null（不改）。 */
export function textStylePatch(patch: Partial<TextStylePatch>): TextStylePatch {
  return {
    ...patch,
    font_family: patch.font_family ?? null,
    font_size: patch.font_size ?? null,
    color: patch.color ?? null,
    bold: patch.bold ?? null,
    italic: patch.italic ?? null,
    underline: patch.underline ?? null,
    align: patch.align ?? null,
    v_align: patch.v_align ?? null,
    line_height: patch.line_height ?? null,
    list: patch.list ?? null,
    script: patch.script ?? null,
    highlight: patch.highlight ?? null,
  };
}

/** 空选区的预设只覆盖实际调整过的字段。false、0 和显式清除高光都要保留。 */
function changedTextFields(patch: Partial<TextStylePatch>) {
  return Object.fromEntries(Object.entries(patch).filter(([, value]) => value != null));
}

export function mergeTextPreset(
  previous: TextStylePatch | undefined,
  patch: Partial<TextStylePatch>,
) {
  return textStylePatch({ ...previous, ...changedTextFields(patch) });
}

/** 仅用于预设的工具栏回显。实际插入时由引擎按当时的文档默认值应用补丁。 */
export function textPresetPreview(base: TextStyle, patch?: TextStylePatch): TextStyle {
  if (!patch) return base;
  const { highlight, ...fields } = patch;
  return {
    ...base,
    ...changedTextFields(fields),
    highlight: highlight ? highlight.color : base.highlight,
  };
}

/**
 * 选中元素的文字样式（按选中顺序）：取渲染项自带的 `text_style`——元素设了样式还没输入
 * 文字时也给；没有时退回第一行的样式（旧场景数据）。图片不参与文字格式，其他缺少文字样式的元素返回 `undefined`。
 */
export function selectionTextStyles(scene: SceneDto | null): Array<TextStyle | undefined> {
  const { items, count } = selectionCaps(scene);
  const editable = items.filter((item) => allowsStyle(item, count, "text"));
  // 全部只读时仍显示原值，混选时只回显修改能生效的部分。
  const targets = editable.length ? editable : items.filter((item) => item.kind !== "image");
  return targets.map((item) => item.text_style ?? item.text[0]?.style);
}

/**
 * 全部选中元素都满足才算开（多选的混合态不亮）；没有选中任何元素为假。
 * 切换样式时的目标值就用它的反面：混合态按一下全开，再按一下全关。
 */
export function everyTextStyle(
  styles: Array<TextStyle | undefined>,
  predicate: (style: TextStyle) => boolean,
): boolean {
  return styles.length > 0 && styles.every((style) => style !== undefined && predicate(style));
}

const FORMAT_SHORTCUT_FIELDS = new Map(
  (Object.keys(FORMAT_KEYS) as FormatShortcutField[]).map((id) => [FORMAT_KEYS[id] as string, id]),
);

/**
 * 这个按键事件是不是文字格式快捷键：Cmd 或 Ctrl 加 B / I / U，不带 Shift / Alt。
 * 是的话返回它改的字段。
 */
export function formatShortcutField(event: {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): FormatShortcutField | undefined {
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return undefined;
  return FORMAT_SHORTCUT_FIELDS.get(event.key.toLowerCase());
}

/** 文字格式开关的补丁：只带一个字段，设成目标值（其余字段不改）。 */
export function formatToggle(field: FormatShortcutField, on: boolean): TextStylePatch {
  return textStylePatch(
    field === "bold" ? { bold: on } : field === "italic" ? { italic: on } : { underline: on },
  );
}
