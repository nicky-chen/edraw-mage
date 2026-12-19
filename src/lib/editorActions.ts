import { createContext, useContext } from "react";

import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { ClipboardAction } from "@/lib/types/bindings/ClipboardAction";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";
import type { SymbolCategory } from "@/lib/types/bindings/SymbolCategory";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";

/** 样式请求去掉视口缩放：缩放是编辑器的状态，由它在转发时补上。 */
export type StyleChange = Omit<StyleRequest, "zoom">;

/** 画布工具：选择（默认）/ 文本（点一下放一个文本框）/ 连接线（拖一条线）。 */
export type Tool = "select" | "text" | "connector";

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
  /** 插入一个内置符号：放到页面中心的空位上（引擎负责级联错开）。 */
  insertSymbol: (id: ShapeKind) => void;
  /** 符号库面板里显示的分类。 */
  libraryCategories: SymbolCategory[];
  setLibraryCategories: (categories: SymbolCategory[]) => void;
  /** 系统字体族；第一次打开字体列表时才取，取到之前是空数组。 */
  fonts: string[];
  loadFonts: () => void;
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
  libraryCategories: [],
  setLibraryCategories: noop,
  fonts: [],
  loadFonts: noop,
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
  };
}
