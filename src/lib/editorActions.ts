import { createContext, useContext } from "react";

import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { ClipboardAction } from "@/lib/types/bindings/ClipboardAction";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import type { StencilImportReport } from "@/lib/types/bindings/StencilImportReport";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/** 样式请求去掉视口缩放：缩放是编辑器的状态，由它在转发时补上。 */
export type StyleChange = Omit<StyleRequest, "zoom">;

/** 画布工具：选择（默认）/ 文本（点一下放一个文本框）/ 连接线（拖一条线）。 */
export type Tool = "select" | "text" | "connector";

/** 画布的显示开关（视图选项卡的「显示」组）。 */
export interface ViewSettings {
  ruler: boolean;
  /** 参考线：吸附命中时画出的对齐线。这个开关同时管吸不吸附——关掉后拖动不再吸附
   *  （手势帧带 `snap: false`），按住 Alt 可以临时不吸。 */
  guides: boolean;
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
}

/** 显示开关的默认值：除网格线外都开着（与参考软件的默认一致）。 */
export const DEFAULT_VIEW: ViewSettings = {
  ruler: true,
  guides: true,
  grid: false,
  pageBreak: true,
  margins: true,
  actionButton: true,
  quickLink: true,
  background: false,
};

/** 记到本地的显示开关；背景视图是临时状态，不记。 */
export const PERSISTED_VIEW = [
  "ruler",
  "guides",
  "grid",
  "pageBreak",
  "margins",
  "actionButton",
  "quickLink",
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
  clipboard: (action: ClipboardAction) => void;
  /** 对当前选择集改样式（为 null 的字段不改）。 */
  setStyle: (req: StyleChange) => void;
  /** 对当前选择集里带文字的元素改文字样式。 */
  setTextStyle: (patch: TextStylePatch) => void;
  /** 在页面中心插入一个文本框。 */
  insertText: () => void;
  /** 插入空白页（插到当前页之后并切过去）。 */
  addPage: () => void;
  /** 对当前页做页面设置（尺寸 / 背景色）。 */
  page: (action: PageAction) => void;
  /** 格式刷：把 `source` 的样式套到 `targets`。 */
  copyStyle: (source: string, targets: string[]) => void;
  /** 内置主题目录（会话建立时取一次，顺序即界面上的展示顺序）。 */
  themes: ThemeSummary[];
  /** 当前页最近套用的主题；null 表示没套过，或套过之后换了文档 / 页面。 */
  theme: string | null;
  /** 给当前页套用内置主题（按 id）。 */
  applyTheme: (theme: string) => void;
  /** 内置符号目录（会话建立时取一次）：符号库面板、替换形状菜单照它画缩略图。 */
  symbols: SymbolGroup[];
  /** 插入一个符号（目录里的标识：内置形状名，或 `包/符号`）：放到可视区正中的空位上（引擎负责级联错开）。 */
  insertSymbol: (id: string) => void;
  /**
   * 导入一个符号包（文件的 JSON 文本）：引擎校验、存进符号包目录、登进符号库，面板与「形状」菜单
   * 随即有它。成功返回导入结果；包有问题时抛出，消息可直接展示。
   */
  importSymbolPack: (json: string) => Promise<StencilImportReport>;
  /** 符号库面板里显示的分类（标识）。 */
  libraryCategories: string[];
  setLibraryCategories: (categories: string[]) => void;
  /** 系统字体族；第一次打开字体列表时才取，取到之前是空数组。 */
  fonts: string[];
  loadFonts: () => void;
  /** 画布的显示开关；改了会记到本地（背景视图除外）。 */
  view: ViewSettings;
  setView: (patch: Partial<ViewSettings>) => void;
  /** 打开 / 收起右侧面板。 */
  openPanel: (panel: "style" | "guide" | null) => void;
  /** 幻灯片演示：从首页开始 / 从当前页开始（放到最后一页）/ 只预览当前页。 */
  present: (mode: "first" | "current" | "preview") => void;
  /** 自定义幻灯片：打开「勾选要演示的页面」对话框。 */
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
}

const noop = () => undefined;

/** 没有编辑器时的占位（单独渲染功能区 / 面板时用）：所有动作都是空操作。 */
const EMPTY_ACTIONS: EditorActions = {
  scene: null,
  tool: "select",
  setTool: noop,
  arrange: noop,
  clipboard: noop,
  setStyle: noop,
  setTextStyle: noop,
  insertText: noop,
  addPage: noop,
  page: noop,
  copyStyle: noop,
  themes: [],
  theme: null,
  applyTheme: noop,
  symbols: [],
  insertSymbol: noop,
  importSymbolPack: () => Promise.reject(new Error("没有打开的编辑器")),
  libraryCategories: [],
  setLibraryCategories: noop,
  fonts: [],
  loadFonts: noop,
  view: DEFAULT_VIEW,
  setView: noop,
  openPanel: noop,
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
    ...patch,
  };
}

/** 线条的字段级补丁：没给的字段为 null（不改）。 */
export function strokePatch(patch: Partial<StrokePatch>): StrokePatch {
  return {
    color: patch.color ?? null,
    width: patch.width ?? null,
    dash: patch.dash ?? null,
  };
}

/** 文字样式的字段级补丁：没给的字段为 null（不改）。 */
export function textStylePatch(patch: Partial<TextStylePatch>): TextStylePatch {
  return {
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
