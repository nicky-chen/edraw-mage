import { dropFrameUrl } from "@/lib/dropFrame";
import { HelpDialogContext } from "@/ribbon/HelpMenu";
import { useMacMenu } from "./useMacMenu";
import { TableInsertDialog } from "@/ribbon/TablePicker";
import { ZoomDialog } from "./ZoomDialog";
import { rememberTemplate } from "@/lib/templateLists";
import { cycleShape } from "@/lib/shapeCycle";
import type { LinkClick } from "@/lib/types/bindings/LinkClick";
import type { HistoryTop } from "@/lib/types/bindings/HistoryTop";
import type { Point } from "@/lib/types/bindings/Point";
import type { PrecisionTool } from "@/lib/types/bindings/PrecisionTool";
import { isTauri } from "@tauri-apps/api/core";
import { ProjectContext } from "@/components/Projects";
import { RailDialog, readRails, saveRails, type RailSide } from "./RailDialog";
import { StructureProvider, TimelineDirection, TimelineEvents } from "./StructureTools";
import { LockedSelectionToolbar } from "./SelectionToolbar";
import { FormatToolbar } from "./FormatToolbar";
import { ToolbarViewport, type ToolbarPlacement } from "./ToolbarFrame";
import { readFlowOptions } from "@/lib/flowOptions";
import { FocusOverlays } from "./FocusOverlays";
import { FlowSettingsDialog } from "@/ribbon/FlowSettings";
import { SelectionFilter, PageInspector, usePageFlow } from "./SelectionFeedback";
import { alwaysOpenLibraries, rememberSymbol } from "@/lib/symbolDiscovery";
import { preferences } from "@/preferences";
import { branchShortcut } from "@/lib/shortcuts";
import type { BranchAction } from "@/lib/types/bindings/BranchAction";
import { TableTools } from "./TableTools";
import { DiagramTools, SmartShapeTools, PhotoMenu, TimelineIconMenu } from "./DiagramTools";
import { defaultGroups, nextShape, workspaceLibrary } from "@/lib/templateWorkspace";
import { cn } from "@/lib/utils";
import { pageTarget } from "@/lib/linkRules";
import type { LinkEntry } from "@/lib/types/bindings/LinkEntry";
import { ShapeDataPanel } from "./ShapeDataPanel";
import { SlidesPanel } from "./SlidesPanel";
import { PagePreviewStrip } from "./PagePreviewStrip";
import { PreviewPaper } from "@/rendering/PreviewPaper";
import { SectionDialog, type SectionDialogState } from "./SectionDialog";
import { type ThemePreviewSelection } from "@/lib/themePreview";
import { readGridNumbers } from "@/lib/gridSettings";
import { GridSetupDialog } from "@/ribbon/GridSetup";
import { AiContext, AiWorkspace } from "@/components/LocalAi";
import {
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useTranslation } from "react-i18next";

import { imageFrame, pickFrame } from "@/lib/screenCapture";
import { FindReplaceDialog, type ReplaceRequest } from "@/ribbon/FindReplaceDialog";
import { BookDialog, ExportImageDialog } from "@/ribbon/ExportMenu";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { Ribbon } from "@/ribbon/Ribbon";
import {
  viewDrill as viewDrillRequest,
  shapeDataSet,
  docStats,
  mermaidInsert,
  mermaidParse,
  previewTheme,
  scratchPut,
  textFind,
  textReplace,
} from "@/lib/ipc";
import {
  exportErrorMessage,
  saveOriginalImage,
  exportImages,
  exportPdfFile,
  type ExportKind,
  type ExportContext,
  type ImageExportOptions,
} from "@/lib/export";
import { LibraryDialog } from "@/library/LibraryDialog";
import { LibraryPane, type SymbolShelfState } from "@/library/LibraryPane";
import { SaveSymbolDialog } from "@/library/SaveSymbolDialog";
import { TextPane, type TextShelfState } from "@/library/TextPane";
import { RightRail, type PanelId } from "@/panels/RightRail";
import { CommentsPanel } from "@/panels/CommentsPanel";
import { LayersDialog } from "@/panels/LayersDialog";
import { GuidePanel, StylePanel } from "@/panels/panels";
import { PasteSpecialDialog, type PasteSpecialDialogState } from "@/components/PasteSpecialDialog";
import { SelectByKindDialog } from "@/components/SelectByKindDialog";

import {
  DEFAULT_VIEW,
  EditorActionsContext,
  PERSISTED_VIEW,
  everyTextStyle,
  formatShortcutField,
  formatToggle,
  mergeTextPreset,
  selectionTextStyles,
  textStylePatch,
  type DrawTool,
  type EditorActions,
  type LastUsedStyle,
  type PasteFormat,
  type LayerAction,
  type RibbonTabId,
  type StyleTab,
  type Tool,
  type ViewSettings,
} from "@/lib/editorActions";
import { ImageBatch } from "./ImageBatch";
import { selectedShadow } from "@/lib/shadowKinds";
import {
  allowsStyle,
  canEditText,
  clipboardCaps,
  editableImages,
  selectionCaps,
  verticalTextCaps,
} from "@/lib/selectionCaps";
import { tableSize } from "@/lib/tableSizes";
import { outlineInsert, tableInsert } from "@/lib/ipc";
import { dispatchPaste } from "@/lib/pasteDispatch";
import { extractHtml, hasRichImage } from "@/lib/htmlPaste";
import { undoHintOf, type UndoHint } from "@/lib/undoHint";
import { UndoHintBar } from "./UndoHintBar";
import { TooltipDialog } from "./TooltipDialog";
import { CsvDiagramDialog } from "./CsvDiagramDialog";
import { lastUsedOrTheme, parseLastUsedStyle } from "@/lib/styleOptions";
import { activeScheme } from "@/lib/themeScheme";
import {
  arrangeShortcut,
  canArrange,
  movementTarget,
  resolveArrangeCommand,
} from "@/lib/arrangeCommands";
import type { QuickStyleCatalog } from "@/lib/types/bindings/QuickStyleCatalog";
import {
  clipboardExport,
  clipboardImport,
  elementLinkSet,
  elementNoteSet,
  elementTooltipSet,
  elementAttachmentsSet,
  insertText as insertTextRequest,
  linkOpen,
  quickStyleCatalog,
  selectByKind,
  setTextStyleOf,
  libraryEdit,
  symbolRemove,
  symbolSave,
} from "@/lib/ipc";
import {
  copyEngineClipboardToSystem,
  readSystemClipboard,
  pastedContent,
  type SystemClipboardContent,
} from "@/lib/systemClipboard";
import { runLayerAction } from "@/lib/layers";
import { MY_LIBRARY_CATEGORY, splitSymbolId, industryGroup } from "@/lib/symbolNames";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { ConnectorKind } from "@/lib/types/bindings/ConnectorKind";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";

import type { TextHit } from "@/lib/types/bindings/TextHit";
import type { SurfaceStatus } from "@/rendering/SceneSurface";
import { CanvasQuickTools } from "./CanvasQuickTools";
import { GuideDialog } from "./GuideDialog";
import { CanvasStage } from "./CanvasStage";
import { usePageTarget } from "./usePageTarget";
import { useImageActions } from "./imageActions";
import { CustomSlideshow } from "./CustomSlideshow";
import { readQrSpec, type QrSpec } from "./qrSpec";
import { QrCodeDialog } from "./QrCodeDialog";
import { useQrCodeInsert } from "./qrCodeActions";
import { ErrorBanner } from "./ErrorBanner";
import { RepairBanner } from "./RepairBanner";
import { FrameTitleDialog } from "./FrameTitleDialog";
import { WatermarkDialog } from "./WatermarkDialog";
import { MermaidDialog } from "./MermaidDialog";
import { LinkDialog } from "./LinkDialog";
import type { NoteContent } from "@/lib/types/bindings/NoteContent";
import { AttachmentDialog } from "./AttachmentDialog";
import { NoteDialog } from "./NoteDialog";
import { PageNavigator } from "./PageNavigator";
import { Slideshow, type SlideshowState } from "./Slideshow";
import {
  PAGE,
  ACTUAL_SIZE,
  canvasZoom,
  expansionPan,
  fitWidthZoom,
  framedView,
  revealTemplateView,
  revealAlignedBounds,
  fitZoom,
  insertArea,
  gridSpacing,
  pagePlacement,
  panCenteredAt,
  visibleRect,
  zoomIn as zoomInStep,
  zoomOut as zoomOutStep,
  zoomedPan,
  type Pan,
  type ViewportPoint,
  type DocView,
  readRulerUnit,
  writeRulerUnit,
  type RulerUnit,
  symbolAtPointer,
} from "./layout";
import { MaterialPane, type MaterialView } from "@/library/MaterialPane";
import { OutlinePane } from "./OutlinePane";
import { LeftRail, type RailItemId } from "./LeftRail";
import { PrintDialog } from "./PrintDialog";
import { readFormula, type FormulaSpec } from "@/lib/formulaSpec";
import { readVertical } from "@/lib/verticalDraft";
import type { VerticalDraft } from "@/lib/types/bindings/VerticalDraft";
import type { ImageContent } from "@/lib/imageAssets";
import { ChartDataPanel } from "@/library/ChartDataPanel";
import { ChartVariantTools } from "./ChartVariantTools";
import { sampleChart, readChart, type ChartSetting, type ChartSpec } from "@/lib/chartSpec";
import { loadImageAsset, useImageAsset } from "@/lib/imageSources";
import {
  insertImage as insertEmbeddedImage,
  replaceImage as replaceEmbeddedImage,
} from "@/lib/ipc";
import { SymbolData } from "./SymbolData";
import { StatusBar } from "./StatusBar";
import type { EditorSession } from "./useEditorSession";
import { sceneItem, sceneShapeCount } from "@/lib/sceneItems";
import { isMacPlatform, matchesShortcut as matchesEditorShortcut } from "./shortcuts";
import {
  clipboardAction as clipboardRequest,
  imageCrop,
  navBack as navBackRequest,
  navForward as navForwardRequest,
  qrcodeEncode,
  setReadOnly as setReadOnlyRequest,
  styleDefaultSet,
} from "@/lib/ipc";

import { deferredDialog } from "./deferredDialog";

const SpellDialog = deferredDialog(() => import("@/ribbon/SpellDialog").then((m) => m.SpellDialog));
const VectorTextDialog = deferredDialog(() =>
  import("@/ribbon/VectorTextDialog").then((m) => m.VectorTextDialog),
);
const FormulaDialog = deferredDialog(() =>
  import("@/ribbon/FormulaDialog").then((m) => m.FormulaDialog),
);
const PrecisionDialog = deferredDialog(() =>
  import("./PrecisionDialog").then((m) => m.PrecisionDialog),
);
const FloorDialog = deferredDialog(() => import("./FloorDialog").then((m) => m.FloorDialog));
const DataMapDialog = deferredDialog(() => import("./DataMapDialog").then((m) => m.DataMapDialog));
const MapDialog = deferredDialog(() => import("@/ribbon/MapDialog").then((m) => m.MapDialog));
const TimelineDialog = deferredDialog(() =>
  import("@/ribbon/TimelineDialog").then((m) => m.TimelineDialog),
);
const TimelineEditor = deferredDialog(() =>
  import("./TimelineEditor").then((m) => m.TimelineEditor),
);
const ReplaceColorsDialog = deferredDialog(() =>
  import("./ReplaceColorsDialog").then((m) => m.ReplaceColorsDialog),
);
const TransferDialog = deferredDialog(() =>
  import("./TransferDialog").then((m) => m.TransferDialog),
);
const ThemeStudio = deferredDialog(() => import("./ThemeStudio").then((m) => m.ThemeStudio));
const LayoutDialog = deferredDialog(() => import("./LayoutDialog").then((m) => m.LayoutDialog));
const SmartShapeDialog = deferredDialog(() =>
  import("./SmartShapeDialog").then((m) => m.SmartShapeDialog),
);
const CaptureDialog = deferredDialog(() =>
  import("@/ribbon/CaptureDialog").then((m) => m.CaptureDialog),
);
const VerticalDialog = deferredDialog(() =>
  import("@/ribbon/VerticalDialog").then((m) => m.VerticalDialog),
);
const EChartForm = deferredDialog(() => import("@/library/EChartForm").then((m) => m.EChartForm));

export interface EditorViewProps {
  /** 文档会话（场景状态与全部编辑命令）。 */
  session: EditorSession;
  /** 返回首页（文档保持打开）。 */
  onBack: () => void;
  /** 打开「选项」设置对话框。 */
  onOpenSettings: () => void;
  /**
   * 新建空白文档（「文件」弹层的「新建 · 空白绘图」）。不给就沿用会话自己的新建；
   * 外壳给了就用外壳的（它要把新文档排进标签条）。
   */
  onNewDoc?: () => void;
  /**
   * 关闭当前文档（「文件」弹层的「关闭文档」）。不给就清掉会话并回到首页；
   * 外壳给了就用外壳的（它还要收掉文档标签）。
   */
  onCloseDoc?: () => void;
  onCloseAllDocs?: () => void;
  onStepDocument?: (delta: -1 | 1) => void;
  /**
   * 外壳要它打开某个右侧面板（首页的「帮助中心」进编辑器看操作指南）。带上每次不同的
   * `nonce`：同一个请求再发一次也要生效，不然上次停在样式面板时就切不回指南。
   */
  showPanel?: { panel: PanelId; nonce: number } | null;
  /** 打开「打开」对话框（「文件」弹层的「打开」）；不给时那一项是禁用的。 */
  onOpenDialog?: () => void;
  /**
   * 这份文档上次的视口（缩放、平移）：给了就照它进来、不再整页适配。只在挂载时看一次——
   * 外壳按文档给编辑器换 key，切到另一份文档就是一次全新的挂载。
   */
  rememberedView?: DocView;
  /**
   * 视口变了就回报（整页适配落定之后才算）：外壳按文档记住，切走再切回来照旧。
   * 外壳只把它记在自己那里，不因此重渲染。
   */
  onViewChange?: (view: DocView) => void;
}

/** 方向键微调一步的距离（pt）；按住 Shift 走大步。 */
const NUDGE_STEP = 1;
const NUDGE_BIG_STEP = 10;
/** 「文本」工具单击时放进页面的文本框尺寸（pt）；拖出多大就是多大。 */
const TEXT_BOX = { width: 160, height: 40 };
/** 「查找和替换」跳到命中时，元素离视口四边至少留出的屏幕像素；已经留够了就不滚动。 */
const REVEAL_INSET_PX = 16;
/** 没套过主题时按默认主题取配色与快速样式。 */
const DEFAULT_THEME = "default";

/** 「上次使用的填充 / 线条 / 阴影」记在本地的键（分离按钮的主体一键套用它）。 */
const LAST_USED_KEY = "editor.style.lastUsed";
/** 「大小」里锁定纵横比的开关记在本地的键。 */
const KEEP_RATIO_KEY = "editor.size.keepRatio";

/** 没用过任何样式时的「上次使用的值」。 */
const NOTHING_USED: LastUsedStyle = { fill: null, stroke: null, shadow: null };

/** 读回「上次使用的值」：存坏了就当没用过。 */
function readLastUsed(): LastUsedStyle {
  try {
    return parseLastUsedStyle(JSON.parse(preferences.getItem(LAST_USED_KEY) ?? "null"));
  } catch {
    return NOTHING_USED;
  }
}

function readKeepRatio(): boolean {
  try {
    return preferences.getItem(KEEP_RATIO_KEY) === "true";
  } catch {
    return false;
  }
}

/** 重复当前工具（F4）：记在本地，下次打开还是这样。 */
const REPEAT_TOOL_KEY = "editor.repeatTool";
function readRepeatTool(): boolean {
  try {
    return preferences.getItem(REPEAT_TOOL_KEY) === "true";
  } catch {
    return false;
  }
}

/** 「选择性粘贴」对话框的现场：打开时先探一遍剪贴板里有什么，再列出能粘的格式。 */
interface PasteSpecialState extends PasteSpecialDialogState {
  target: ReturnType<typeof usePageTarget>["target"];
  content: SystemClipboardContent | null;
}

/**
 * 符号库面板记住的分类：`added` 是加入了的，`seen` 是上次记的时候目录里的全部分类。
 * 目录里出现没见过的分类（新装进来的符号包）默认加入，不用再去目录对话框里找；
 * 移出去过的分类（见过但没加入）一直藏着。
 */
interface LibraryMemory {
  added: string[];
  seen: string[];
}

/** 记分类列表的旧格式只有加入了的分类；那时目录里只有这五个内置分类。 */
const LEGACY_SEEN_CATEGORIES = ["basic", "arrow", "flowchart", "callout", "frame"];

const LIBRARY_MEMORY_KEY = "library.categories";
function readLibraryMemory(key: string): LibraryMemory | null {
  try {
    const stored: unknown = JSON.parse(preferences.getItem(key) ?? "null");
    const strings = (value: unknown): string[] =>
      Array.isArray(value) ? (value.filter((id) => typeof id === "string") as string[]) : [];
    // 旧格式：只有加入了的分类的数组，没记过的都当见过
    if (Array.isArray(stored)) {
      const added = strings(stored);
      return { added, seen: [...new Set([...added, ...LEGACY_SEEN_CATEGORIES])] };
    }
    if (typeof stored !== "object" || stored === null) return null;
    const record = stored as Record<string, unknown>;
    return { added: strings(record.added), seen: strings(record.seen) };
  } catch {
    return null;
  }
}

/** 符号库面板显示的分类：没记过显示全部；记过的显示加入了的 + 目录里新出现的。 */
function visibleLibraryCategories(
  memory: LibraryMemory | null,
  categories: readonly string[],
): string[] {
  return categories.filter(
    (id) => memory?.added.includes(id) || (!industryGroup(id) && !memory?.seen.includes(id)),
  );
}

/** 画布显示开关（视图选项卡的「显示」组）：记在本地，下次打开还是这样。 */
const VIEW_KEY = "editor.view";
function readViewSettings(): ViewSettings {
  const view = { ...DEFAULT_VIEW };
  try {
    const stored: unknown = JSON.parse(preferences.getItem(VIEW_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) return view;
    const record = stored as Record<string, unknown>;
    view.flowOptions = readFlowOptions(record.flowOptions);
    view.gridNumbers = readGridNumbers(record.gridNumbers);
    if (record.noteDisplay === "expand" || record.noteDisplay === "hide") {
      view.noteDisplay = record.noteDisplay;
    }
    for (const key of PERSISTED_VIEW) {
      if (typeof record[key] === "boolean") view[key] = record[key];
    }
    if (view.flowOptions.startup !== undefined) {
      if (view.animateFlow && !view.flowOptions.startup && !view.fullFlow)
        view.highlightFlow = false;
      view.animateFlow = view.flowOptions.startup;
      if (view.animateFlow) view.highlightFlow = true;
    }
  } catch {
    // 存坏了就按默认值
  }
  return view;
}

/** 上次打开的右侧面板（样式 / 操作指南）：记在本地，收起再展开、下次进编辑器都回到它。
 *  用户没主动点过面板就不写（外壳替它打开操作指南不算）。 */
const PANEL_MEMORY_KEY = "editor.panel";
function persistPanel(id: PanelId) {
  try {
    preferences.setItem(PANEL_MEMORY_KEY, id);
  } catch {
    // 存不下就只在本次会话里记得
  }
}
function readLastPanel(): PanelId {
  try {
    const stored = preferences.getItem(PANEL_MEMORY_KEY);
    return stored === "style" || stored === "slides" || stored === "properties" ? stored : "guide";
  } catch {
    return "guide";
  }
}

const ARROW_NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** 方向键对应的边：上、右、下、左，与快速添加的 `port` 同序。 */
const ARROW_SIDES: Record<string, number> = {
  ArrowUp: 0,
  ArrowRight: 1,
  ArrowDown: 2,
  ArrowLeft: 3,
};

/** 不靠 Shift 区分行为的快捷键：按着 Shift 也照做（一直以来的行为，⌘⇧C 也是复制）。
 *  只有靠 Shift 分出两个动作的键（Z：撤销 / 重做，G：组合 / 取消组合）才严格比对。 */
function looseShortcut(
  event: KeyboardEvent,
  id: "copy" | "cut" | "paste" | "selectAll" | "duplicate" | "redoAlt",
): boolean {
  return matchesEditorShortcut(
    { key: event.key, metaKey: event.metaKey, ctrlKey: event.ctrlKey, shiftKey: false },
    id,
    isMacPlatform(),
  );
}

/** 回车会「激活」的控件（按钮、链接、各角色控件）：回车落在它们上归激活，不当成进入文字编辑。 */
const ACTIVATABLE =
  "button, a, [role='button'], [role='menuitem'], [role='tab'], [role='checkbox'], [role='radio'], [role='option'], [role='slider'], [role='scrollbar'], [role='combobox']";

/**
 * 编辑器视图：功能区 + （左侧图标栏 / 符号库 / 画布 / 右侧图标条 / 右侧面板）+ 状态栏。
 * 几何与文档状态全在 Rust；这里只持有视口缩放、工具与界面开合，命令经 session 转发。
 */
export function EditorView({
  session,
  onBack,
  onOpenSettings,
  onNewDoc,
  onCloseDoc,
  onCloseAllDocs,
  onStepDocument,
  showPanel,
  onOpenDialog,
  rememberedView,
  onViewChange,
}: EditorViewProps) {
  const { t, i18n } = useTranslation();
  const ai = useContext(AiContext);
  const [smartOpen, setSmartOpen] = useState(false);
  const [layoutOpen, setLayoutOpen] = useState(false);
  const [tab, setTab] = useState<RibbonTabId>("home");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  // 英文左栏多占 32px，两侧面板同时展开时仍要给画布保留相同的可用宽度。
  const narrow = i18n.language.startsWith("en") ? "(max-width: 991px)" : "(max-width: 959px)";
  const [compact, setCompact] = useState(() => window.matchMedia?.(narrow).matches ?? false);
  useEffect(() => {
    const query = window.matchMedia?.(narrow);
    if (!query) return;
    const update = () => setCompact(query.matches);
    update();
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, [narrow]);
  const [chartPanelId, setChartPanelId] = useState<string>();
  const [preferRight, setPreferRight] = useState(false);
  const revealLeft = () => {
    setSidebarOpen(true);
    setPreferRight(false);
    if (compact && ai.task) ai.open(null);
  };
  const [vectorOpen, setVectorOpen] = useState(false);
  const [verticalDoc, setVerticalDoc] = useState<{ id?: string; spec?: VerticalDraft }>();
  const [chart, setChart] = useState<{ id?: string; spec?: ChartSpec; setting?: ChartSetting }>();
  const [formulaOpen, setFormulaOpen] = useState<{ id?: string; spec?: FormulaSpec }>();
  const [precision, setPrecision] = useState<{ tool: PrecisionTool; at?: Point }>();
  const [mapOpen, setMapOpen] = useState<boolean | "data" | "floor">(false);
  const [replacingColors, setReplacingColors] = useState(false);
  const [deletePageId, setDeletePageId] = useState<string>();
  const [transferId, setTransferId] = useState<string>();
  const [themeStudio, setThemeStudio] = useState<false | "gallery" | "personal">(false);
  const [editTimeline, setEditTimeline] = useState(false);
  const [timelineOpen, setTimelineOpen] = useState(false);
  const [materialRevision, resetMaterials] = useState(0);
  const [textMemory] = useState(() => new Map<string, TextShelfState>());
  const [symbolMemory] = useState(() => new Map<string, SymbolShelfState>());
  const [materialMemory] = useState(() => new Map<string, MaterialView>());
  const [symbolSearch, setSymbolSearch] = useState<{ query: string } | null>(null);
  const projects = useContext(ProjectContext);
  const [rails, setRails] = useState(readRails);
  const [manageRail, setManageRail] = useState<{ side: RailSide }>();
  const [railActive, setRailActive] = useState<RailItemId>(() =>
    rails.left && !rails.left.includes("symbols") ? rails.left[0] : "symbols",
  );
  /** 「存为符号」对话框开没开（符号库面板的按钮与画布右键菜单都经 `saveSelectionAsSymbol` 打开它）。 */
  const [saveTarget, setSaveTarget] = useState<string | null>(null);
  /** 「超链接」「注释」对话框：右键菜单与「插入 → 其他」都经动作上下文打开它们。 */
  const [linkDialogOpen, setLinkDialogOpen] = useState<false | "links" | "mapping">(false);
  const [attachmentId, setAttachmentId] = useState<string>();
  const [noteDialogOpen, setNoteDialogOpen] = useState(false);
  /** 编辑器自己直接调后端的动作（插入带样式的文本框）出的错：会话的 `error` 管不到，单独出横幅。 */
  const [actionError, setActionError] = useState<string | null>(null);
  /** 关掉的恢复提示（按内容认）：同一份报告不再弹，换了一份照旧。 */
  const [dismissedRepair, setDismissedRepair] = useState<string | null>(null);
  /** 右侧面板：null 表示收起。没记过时默认打开操作指南。 */
  const workspace = session.scene?.doc.workspace;
  const guideKey = workspace ? "editor.guideCollapsed." + workspace.template : undefined;
  const [panel, setPanel] = useState<PanelId | null>(() => {
    const initial = guideKey
      ? preferences.getItem(guideKey) === "true"
        ? null
        : "guide"
      : readLastPanel();
    return initial && rails.right && !rails.right.includes(initial) ? null : initial;
  });
  /** 上次打开的面板：收起后再展开回到它。 */
  const [lastPanel, setLastPanel] = useState<PanelId>(() => panel ?? "guide");
  const visiblePanel = compact && !preferRight ? null : panel;

  const changePanel = useCallback(
    (id: PanelId | null) => {
      if (guideKey && (id === "guide" || (id === null && panel === "guide")))
        preferences.setItem(guideKey, String(id === null));
      setChartPanelId(undefined);
      setPanel(id);
      setPreferRight(!!id);
      if (id) {
        setLastPanel(id);
        if (!workspace) persistPanel(id);
      }
    },
    [workspace, guideKey, panel],
  );
  /** 处理过的外壳请求（`showPanel`）：还没处理过、或请求对象换新了，就切一次面板
   *  （初值不是 `showPanel`：带着请求挂载时也要切，不能被上次记住的面板盖掉）。 */
  const [handledRequest, setHandledRequest] = useState<EditorViewProps["showPanel"]>(null);
  if (showPanel && showPanel !== handledRequest) {
    setHandledRequest(showPanel);
    setChartPanelId(undefined);
    setPanel(showPanel.panel);
    setPreferRight(true);
    setLastPanel(showPanel.panel);
  }
  useEffect(() => {
    if (showPanel) persistPanel(showPanel.panel);
  }, [showPanel]);
  const [libraryOpen, setLibraryOpen] = useState(false);
  /** 带着这份文档上次的视口进来（多文档：切走再切回来照旧）；没有就从 1 倍、页面居中开始。 */
  const [surface, setSurface] = useState<SurfaceStatus>("svg");
  const [helpDialog, showHelp] = useState<"keys" | "news" | "table" | null>(null);
  const [menuTable, setMenuTable] = useState(false);
  const [zoomDialog, setZoomDialog] = useState(false);
  const [canvasScale, setZoom] = useState(rememberedView?.zoom);
  // 首次测量之前沿用场景初始比例，控件显示默认 100%。
  const zoom = canvasScale ?? 1;
  const viewZoom = (canvasScale ?? ACTUAL_SIZE) / ACTUAL_SIZE;
  /** 平移偏移（px，相对页面居中的位置）：滚轮、空格 / 中键拖拽、拖滚动条都会改它。 */
  const [pan, setPan] = useState<Pan>(rememberedView?.pan ?? { x: 0, y: 0 });
  const [tool, chooseTool] = useState<Tool>("select");
  const [drawingVertical, setDrawingVertical] = useState(false);
  const setTool = useCallback((next: Tool) => {
    setDrawingVertical(false);
    chooseTool(next);
  }, []);
  /** 连接线工具接下来画的是不是自由曲线（「开始」选项卡的「自由曲线」开关；会话内状态，不落库）。 */
  const [freehandConnector, setFreehandConnectorState] = useState(false);
  /** 「手绘识别」：铅笔（自由曲线）画完先试识别成图形（会话内状态，不落库）。 */
  const [sketchRecognize, setSketchRecognize] = useState(false);
  /** 正在编辑文字的元素；null 表示没在编辑。双击与回车 / F2 进入，提交 / Esc 退出。 */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 「打字即编辑」敲进来的那个字，连同它是敲给哪个元素的：编辑框打开时拿它替换原文。
   *  只对那一个元素有效，编辑一结束（或换了别的元素）就清掉——留着的话下次进编辑会把旧字符当全文、
   *  失焦提交就把原文盖掉了。 */
  const [editPrefill, setEditPrefill] = useState<{ id: string; char: string } | null>(null);
  const endEditing = useCallback((id: string | null) => {
    setEditingId(id);
    // 结束编辑、或者换成别的元素：预填作废（同一个元素接着编辑才留着）
    setEditPrefill((current) => (!id || current?.id !== id ? null : current));
  }, []);
  const [tooltipDialogOpen, setTooltipDialogOpen] = useState(false);
  const [csvOpen, setCsvOpen] = useState(false);
  /** 正在裁剪的图片（裁剪模式）：拖手柄改裁剪区，Enter 应用（一步撤销）、Esc 整段还原。 */
  const [cropId, setCropId] = useState<string | null>(null);
  /** 页面分节对话框：新建 / 改名 / 移到另一节。 */
  const [sectionDialog, setSectionDialog] = useState<SectionDialogState | null>(null);
  /** 画布视口（工作区）的尺寸：整页适配按它算。 */
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  /** 格式刷：已吸取样式的源元素；null 表示没在格式刷状态。 */
  const [formatBrush, setFormatBrush] = useState<string | null>(null);
  /** 格式刷锁定（双击按钮）：套用一次后不收，连续套到后面选中的元素上。 */
  const [formatBrushLocked, setFormatBrushLocked] = useState(false);
  /** 「形状」工具当前用的绘图工具。 */
  const [textDefaults, setTextDefaults] = useState<NonNullable<EditorActions["textDefaults"]>>({});
  const [drawTool, setDrawToolState] = useState<DrawTool>("rectangle");
  /** 连接线工具当前的线型。 */
  const [connectorOverride, setConnectorKindState] = useState<ConnectorKind | null>(null);
  /** 重复当前工具：画完不回选择工具（F4 切换，记在本地）。 */
  const [repeatTool, setRepeatToolState] = useState<boolean>(readRepeatTool);
  /** 嵌套选择：点组成员 / 框到组成员只选成员。 */
  const [keepOriginals, setKeepOriginals] = useState(false);
  const [nestedPick, setNestedPick] = useState(false);
  /** 新画的连接线自动避障（没选中连接线时的默认值）。 */
  const [avoidObstacles, setAvoidObstacles] = useState(true);
  const [selectByKindOpen, setSelectByKindOpen] = useState(false);
  const [guidePage, setGuidePage] = useState<string | null>(null);
  const { target: pasteTarget, isCurrent: pasteIsCurrent } = usePageTarget(session.scene);
  const [pasteDialog, setPasteSpecial] = useState<PasteSpecialState | null>(null);
  const pasteSpecial = pasteDialog?.target === pasteTarget ? pasteDialog : null;
  /** 复制 / 粘贴的最新入口（含系统剪贴板互通）：按键处理经它拿，不必把整段键盘处理挪到后面。 */
  const clipboardActions = useRef<{
    copyOrCut: (action: "copy" | "cut") => void;
    paste: (snapshot?: SystemClipboardContent | null) => void;
  }>(
    // 还没定义之前按键不会被处理（挂载后才有事件）
    { copyOrCut: () => undefined, paste: () => undefined },
  );
  /** 正在进行的幻灯片演示（要播放的页面下标）；null 表示没在演示。 */
  const [slideshow, setSlideshow] = useState<SlideshowState | null>(null);
  const [flowSettings, setFlowSettings] = useState(false);
  const [gridSetup, setGridSetup] = useState(false);
  const [customSlideshow, setCustomSlideshow] = useState(false);
  /** 专注模式：画布和浮动工具，功能区、左右栏、面板、状态栏都不画；Esc 或 ⌃⌘F 退出。 */
  const [focusMode, setFocusMode] = useState(false);
  /** 页面导航器（画布右下角的小窗）开着没有。 */
  const [pagePreview, setPagePreview] = useState(false);
  const [pageNav, setPageNav] = useState(false);
  const [spelling, setSpelling] = useState(false);
  /** 「查找和替换」对话框是否打开（高级选项卡 / Cmd / Ctrl + F）。 */
  const [findOpen, setFindOpen] = useState(false);
  const [capture, setCapture] = useState<Promise<HTMLCanvasElement | null> | null>(null);
  /** 图层对话框为哪份文档开着（null 是关着）：它跟的是这份文档，换了文档自己就收起来。 */
  const [symbolSheetOpen, setSymbolSheetOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [bottomLayers, setBottomLayers] = useState(false);
  const [layersDoc, setLayersDoc] = useState<string | null>(null);
  /** 「导出为图片」的选项浮层是否打开。 */
  const [book, setBook] = useState<Exclude<ExportKind, "image"> | null>(null);
  const [imageScope, setImageScope] = useState<"current" | "selection" | null>(null);
  /** 预览与系统打印属于同一份只读任务。 */
  const [printing, setPrinting] = useState<string>();
  if (printing && printing !== session.scene?.page.id) setPrinting(undefined);
  /** 页面装饰的对话框：边框和标题 / 水印（设计选项卡「背景」组）。 */
  const [decorationDialog, setDecorationDialog] = useState<"frame" | "watermark" | null>(null);
  /** 「Mermaid绘图」对话框是否打开（插入 → 插图 → Mermaid绘图）。 */
  const [mermaidOpen, setMermaidOpen] = useState(false);
  /** 「插入二维码」对话框是否打开（插入 → 插图 → 二维码）。 */
  const [qrOpen, setQrOpen] = useState<{ id: string; spec: QrSpec } | "new">();

  const scene = session.scene;
  // 被编辑的元素从场景里没了（外部改图 / AI / 慢命令回包）：画布已经不画编辑框，这里的编辑态要跟着结束——
  // 不然它和「打字即编辑」预填的那个字会留给下一个进编辑的元素。渲染时直接收掉（只动本组件的状态）
  if (scene && editingId && !scene.items.some((item) => item.id === editingId)) endEditing(null);
  /** 打开时页面里有个别坏元素、已跳过或修好：提示一次，改过一下后端就不再带。 */
  const repairKey = scene?.repair_report?.join("\n") ?? null;
  const repairBanner =
    scene?.repair_report && repairKey !== dismissedRepair ? (
      <RepairBanner notes={scene.repair_report} onClose={() => setDismissedRepair(repairKey)} />
    ) : null;
  const [flowPaused, setFlowPaused] = usePageFlow(scene);
  const [selectionBar, setSelectionBar] = useState<ToolbarPlacement>({ compact: false });
  const autoFitTemplate = useRef(!!workspace && !!scene?.items.length && !rememberedView);
  const [previousView, setPreviousView] = useState<
    (DocView & { page: string; auto: boolean }) | null
  >(null);
  const canRestoreView = !!previousView && previousView.page === scene?.page.id;
  const frameView = useCallback(
    (target: "selection" | "content" | "previous") => {
      if (!scene || session.inGesture() || !viewport.width || !viewport.height) return;
      if (target === "previous") {
        if (!previousView || previousView.page !== scene.page.id) return;
        autoFitTemplate.current = previousView.auto;
        setZoom(previousView.zoom);
        setPan(previousView.pan);
        setPreviousView(null);
        return;
      }
      const bounds =
        target === "selection" ? scene.selection?.geometry.bounds : scene.content_bounds;
      if (!bounds) return;
      const next = framedView(bounds, viewport, scene.page);
      if (next.zoom === zoom && next.pan.x === pan.x && next.pan.y === pan.y) return;
      setPreviousView({ zoom, pan, page: scene.page.id, auto: autoFitTemplate.current });
      autoFitTemplate.current = false;
      setZoom(next.zoom);
      setPan(next.pan);
    },
    [session, scene, previousView, viewport, zoom, pan],
  );
  const [bitmapEdit, setBitmapEdit] = useState<{
    id: string;
    href: string;
    frame: Promise<HTMLCanvasElement | null>;
  }>();
  const closeBitmap = useCallback(() => setBitmapEdit(undefined), []);
  const imageEpoch = useRef(0);
  const currentScene = useRef(scene);
  useLayoutEffect(() => {
    if (scene?.page.id !== currentScene.current?.page.id) imageEpoch.current++;
    currentScene.current = scene;
  }, [scene]);
  useLayoutEffect(() => {
    const cancel = () => {
      imageEpoch.current++;
    };
    window.addEventListener("pointerdown", cancel, true);
    window.addEventListener("keydown", cancel, true);
    return () => {
      cancel();
      window.removeEventListener("pointerdown", cancel, true);
      window.removeEventListener("keydown", cancel, true);
    };
  }, []);
  const fillEmptyFrame = useRef<(id: string) => void>();
  const requestImageEdit = useCallback(
    (id: string, href?: string | null) => {
      if (!href) return false;
      const token = ++imageEpoch.current;
      void loadImageAsset(href).then(async (asset) => {
        if (token !== imageEpoch.current) return;
        const latest = currentScene.current;
        const item = latest && sceneItem(latest.items, id);
        if (
          item?.kind !== "image" ||
          item.href !== href ||
          item.locked ||
          item.protection?.select ||
          item.protection?.style
        )
          return;
        if (!asset) {
          setActionError(t("image.loadFailed"));
          return;
        }
        const url = asset.data_url;
        if (url === dropFrameUrl) return fillEmptyFrame.current?.(id);
        const spec = readChart(url);
        if (spec) return setChart({ id, spec });
        const vertical = readVertical(url);
        if (vertical) return setVerticalDoc({ id, spec: vertical });
        const formula = readFormula(url);
        if (formula) return setFormulaOpen({ id, spec: formula });
        const qr = readQrSpec(url);
        if (qr) return setQrOpen({ id, spec: qr });
        const frame = imageFrame(url).catch(() => null);
        await frame;
        if (token === imageEpoch.current) setBitmapEdit({ id, href, frame });
      });
      return true;
    },
    [t],
  );
  const connectorKind = connectorOverride ?? scene?.connector_defaults?.kind ?? "orthogonal";
  /** 当前文档的 id：图层浮窗与「当前主题」都按它认文档。 */
  const docId = scene?.doc.id;
  // 文档记住的当前主题（主题标识 + 配色方案，随文档落库）：画廊 /「颜色」菜单照它标出「当前」，
  // 撤销套用时跟着回去。文档记的主题不在目录里（旧库 / 已删的主题）当作没套过。
  const themeRecord =
    scene?.doc.theme && session.themes.some((item) => item.id === scene.doc.theme?.id)
      ? scene.doc.theme
      : null;
  const theme = themeRecord?.id ?? null;

  // 当前主题的配色（主题颜色色板、填充 / 线条的默认值）与快速样式目录：换主题或换方案就换一套
  const themeId = theme ?? DEFAULT_THEME;
  const themeScheme = themeRecord?.scheme ?? 0;
  const { themes } = session;
  const themeSummary = useMemo(
    () => themes.find((item) => item.id === themeId) ?? themes[0],
    [themes, themeId],
  );
  const themeColors = useMemo(
    () => activeScheme(themeSummary, themeScheme)?.colors ?? [],
    [themeSummary, themeScheme],
  );
  /** 推挤移动：拖动时把被新外框压到的其他元素推开（默认关，记在本地）。 */
  const [springMove, setSpringMove] = useState(false);
  /** 组钻取：进入 / 退出（会话级视图状态，不改文档）。 */
  const changeDrill = useCallback(
    async (group: string | null) => {
      try {
        await viewDrillRequest({ ...(group ? { group } : {}), zoom });
        await session.loadScene(zoom);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
    },
    [session, zoom],
  );
  /** 主题画廊 / 配色方案悬停预览：给定时在画布上盖一层按该主题渲染的当前页（不接指针）。 */
  const [themePreview, setThemePreview] = useState<ThemePreviewSelection | null>(null);
  const themePreviewKey = themePreview
    ? `${themePreview.theme}:${themePreview.scheme}:${scene?.doc.id}:${scene?.page.id}`
    : null;
  const [themePreviewPage, setThemePreviewPage] = useState<{
    key: string;
    page: import("@/lib/types/bindings/PagePreview").PagePreview;
  } | null>(null);
  useEffect(() => {
    if (!themePreview || themePreviewKey === null) return;
    let alive = true;
    previewTheme({ theme: themePreview.theme, scheme: themePreview.scheme, zoom: 1 }).then(
      (page) => {
        if (alive) setThemePreviewPage({ key: themePreviewKey, page });
      },
      () => {
        if (alive) setThemePreviewPage(null);
      },
    );
    return () => {
      alive = false;
    };
  }, [themePreview, themePreviewKey]);
  const [quickStyles, setQuickStyles] = useState<QuickStyleCatalog | null>(null);
  useEffect(() => {
    let cancelled = false;
    quickStyleCatalog({ theme: themeId, scheme: themeScheme })
      .then((catalog) => {
        if (!cancelled && catalog) setQuickStyles(catalog);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [themeId, themeScheme]);

  // 上次使用的填充 / 线条 / 阴影、锁定纵横比：改了就记到本地，下次打开还在
  // 标尺单位：只是看图的习惯，记在本地；设计 → 页面设置的「单位」与标尺左上角共用这一份
  const [rulerUnit, setRulerUnit] = useState<RulerUnit>(readRulerUnit);
  useEffect(() => writeRulerUnit(rulerUnit), [rulerUnit]);
  const [lastUsed, setLastUsed] = useState<LastUsedStyle>(readLastUsed);
  useEffect(() => {
    preferences.setItem(LAST_USED_KEY, JSON.stringify(lastUsed));
  }, [lastUsed]);
  const rememberLastUsed = useCallback(
    (patch: Partial<LastUsedStyle>) => setLastUsed((current) => ({ ...current, ...patch })),
    [],
  );
  const [keepRatio, setKeepRatioState] = useState(readKeepRatio);
  useEffect(() => {
    preferences.setItem(KEEP_RATIO_KEY, String(keepRatio));
  }, [keepRatio]);

  // 样式面板所在的页签；功能区弹层底部的「填充选项…」经 openStyleTab 打开面板并落到对应页签
  const caps = selectionCaps(scene);
  const { focus: selectionFocus, count: selectionCount, connectorCount } = caps;
  const batchImages = editableImages(caps);
  const direction = useMemo(() => verticalTextCaps(caps), [caps]);
  const linesOnly = selectionCount > 0 && selectionCount === connectorCount;
  const [shapeTab, setShapeTab] = useState<StyleTab>("fill");
  const [lineTab, setLineTab] = useState<StyleTab>("line");
  const styleTab = linesOnly ? lineTab : shapeTab;
  const setStyleTab = linesOnly ? setLineTab : setShapeTab;
  const openStyleTab = useCallback(
    (tab: StyleTab) => {
      setFocusMode(false);
      setStyleTab(tab);
      changePanel("style");
    },
    [changePanel, setStyleTab],
  );

  // 演放哪些页：从首页开始 / 从当前页开始（放到最后一页）/ 只预览当前页。
  // 定义在快捷键之前：F5 的按键处理要用它
  const pages = scene?.pages ?? [];
  const activePage = scene?.doc.active_page ?? 0;
  const present = useCallback(
    (mode: "first" | "current" | "preview") => {
      const all = (scene?.pages ?? []).map((page) => page.index);
      if (mode === "first") setSlideshow({ pages: all });
      else if (mode === "preview")
        setSlideshow({ pages: all.filter((index) => index === activePage) });
      // 从当前页开始：一路放到最后一页
      else setSlideshow({ pages: all.filter((index) => index >= activePage) });
    },
    [scene, activePage],
  );
  const addBranch = useCallback(
    async (source: string, branch: BranchAction) => {
      const next = await session.quickAdd(source, 1, "rounded_rectangle", zoom, branch);
      const id = next?.selection?.ids[0];
      if (id) setEditingId(id);
    },
    [session, zoom],
  );
  const [view, setViewState] = useState<ViewSettings>(readViewSettings);
  const { arrange: applyArrangement } = session;
  // 所有入口共享当前视图的毫米值。页面尺寸和实际可用范围由引擎解析。
  const arrange = useCallback<EditorActions["arrange"]>(
    (action) => {
      if (
        view.margins &&
        (action.kind === "align" || action.kind === "distribute") &&
        action.target === "page"
      ) {
        action = { ...action, target: movementTarget(view) ?? "page" };
      } else if (
        action.kind === "nudge" ||
        action.kind === "set_center" ||
        action.kind === "set_gap"
      ) {
        action = { ...action, target: movementTarget(view, scene?.page.auto_expand) };
      }
      const transform =
        action.kind === "rotate" ||
        action.kind === "set_rotation" ||
        action.kind === "set_size" ||
        action.kind === "make_same";
      void applyArrangement(
        action.kind === "boolean" && keepOriginals ? { keep_originals: true, ...action } : action,
        zoom,
        transform && view.margins ? movementTarget(view) : undefined,
      );
    },
    [view, scene?.page.auto_expand, applyArrangement, keepOriginals, zoom],
  );
  // ---- 图片的非破坏裁剪（裁剪模式）----
  /** 进入裁剪模式：只对单张未锁定的图片；选区不在它身上就先选中它。 */
  const startCrop = useCallback(
    async (id: string) => {
      const item = session.scene?.items.find((entry) => entry.id === id && entry.kind === "image");
      // 只读查看下不进裁剪模式：手柄拖不动，只剩覆盖层和「按 Enter 退出」
      if (!item || item.locked || item.layer_locked || session.scene?.read_only) return;
      const selected = session.scene?.selection?.ids;
      if (!selected || selected.length !== 1 || selected[0] !== id) {
        // 多选里最后选入的是图片时：等选区真的换成这一张再开，否则裁剪模式闪一下就被收掉
        if (!(await session.select([id], zoom))) return;
      }
      setCropId(id);
    },
    [session, zoom],
  );
  /** 收尾裁剪模式：`apply` 为真把整段裁剪落成一步（Enter）；为假整段还原（Esc，正在拖的那一下一并取消）。
   *  应用与还原都只走一次往返：命令返回的场景直接换上，不再另取一遍（大文档省一次渲染）。 */
  const finishCrop = useCallback(
    async (apply: boolean) => {
      if (!cropId) return;
      setCropId(null);
      try {
        if (!apply && session.inGesture()) {
          await session.cancel(zoom);
          return;
        }
        await session.runSceneCommand(() => imageCrop({ apply, zoom }), zoom);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
    },
    [cropId, session, zoom],
  );
  /** 裁剪模式只在「那张图片还单独选中着」时有效：选区变了 / 图片没了就自动收尾（落定）。 */
  const cropActive =
    cropId &&
    session.scene?.selection?.ids.length === 1 &&
    session.scene.selection.ids[0] === cropId &&
    session.scene.items.some((item) => item.id === cropId && item.kind === "image")
      ? cropId
      : null;
  useEffect(() => {
    if (!cropId || cropActive) return;
    // 选区变了 / 图片没了：收尾裁剪模式（放在定时器里异步做，免得在 effect 里同步 setState）
    const timer = window.setTimeout(() => void finishCrop(true), 0);
    return () => window.clearTimeout(timer);
  }, [cropId, cropActive, finishCrop]);
  // ---- 页面导航（跨页跳转的后退 / 前进）与只读查看模式 ----
  /** 后退 / 前进一页：引擎的导航栈自己切页（不压栈），回来只重读场景。 */
  const navTo = useCallback(
    async (back: boolean) => {
      try {
        await (back ? navBackRequest({ zoom }) : navForwardRequest({ zoom }));
        await session.loadScene(zoom);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
    },
    [session, zoom],
  );
  /** 只读查看开关：打开时先收掉悬着的编辑现场（文字编辑 / 裁剪模式 / 格式刷）。 */
  const changeReadOnly = useCallback(
    async (on: boolean) => {
      if (on) {
        endEditing(null);
        setCropId(null);
        setFormatBrush(null);
      }
      try {
        await setReadOnlyRequest({ on, zoom });
        await session.loadScene(zoom);
      } catch (error) {
        setActionError(error instanceof Error ? error.message : String(error));
      }
    },
    [endEditing, session, zoom],
  );
  // 键盘：删除、撤销 / 重做、全选、取消选择、方向键微调、剪贴板、组合、文字格式快捷键、
  // 回车 / F2 进入文字编辑（输入框里不拦截）；排列类快捷键（层级、锁定、旋转、对齐 / 等间距、翻转）
  // 要选中了元素才响应
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 幻灯片演示期间按键归演示（翻页 / 退出）；查找和替换、按类型选择、选择性粘贴这些对话框开着时
      // 按键归对话框：编辑器的快捷键一律不响应（尤其 Esc 不能连选中一起清掉）
      if (
        event.defaultPrevented ||
        event.isComposing ||
        event.keyCode === 229 ||
        bitmapEdit ||
        chart ||
        verticalDoc ||
        capture
      )
        return;
      if (
        slideshow ||
        spelling ||
        findOpen ||
        selectByKindOpen ||
        pasteSpecial ||
        decorationDialog ||
        mermaidOpen ||
        csvOpen ||
        vectorOpen ||
        formulaOpen ||
        qrOpen ||
        precision ||
        mapOpen ||
        timelineOpen ||
        linkDialogOpen ||
        noteDialogOpen ||
        tooltipDialogOpen ||
        attachmentId
      )
        return;
      // 右键菜单 / 下拉菜单开着：按键归菜单（菜单在捕获阶段截断了，这里是双保险）
      if (document.querySelector('[data-context-menu], [role="dialog"][aria-modal="true"]')) {
        if (matchesEditorShortcut(event, "print", isMacPlatform())) event.preventDefault();
        return;
      } // 输入控件里的按键归输入处理（window 目标没有 closest）
      const target = event.target;
      if (
        target instanceof Element &&
        target.closest("input, textarea, [contenteditable], select")
      ) {
        // 参数选择器保留本地的方向键、空格和删除键，已提交的改动由画布历史撤销。
        const control =
          !target.closest('[role="dialog"]') &&
          target.closest(
            'select, [data-style-tab] :is(input[type="checkbox"],input[type="range"])',
          );
        const history =
          control &&
          (matchesEditorShortcut(event, "undo", isMacPlatform()) ||
            matchesEditorShortcut(event, "redo", isMacPlatform()) ||
            looseShortcut(event, "redoAlt"));
        if (!history) return;
      }
      // 焦点落在图层浮窗里的按键归浮窗（Esc 关它、改名输入框自己收尾），不落到画布的快捷键上；
      // 浮窗开着、焦点在画布上时照常——它是非模态的
      if (
        target instanceof Element &&
        target.closest("[data-layers-dialog], [data-comments], [data-shape-data]")
      )
        return;
      // 裁剪模式优先吃掉 Enter / Esc（不然回车会进文字编辑），其余按键在这一模式下不响应——免得边裁边改别的
      if (cropId) {
        if (event.key === "Enter") {
          event.preventDefault();
          if (!event.repeat) void finishCrop(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          void finishCrop(false);
        }
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const mac = isMacPlatform();
      // ⌘⌥[ / ⌘⌥]（其他平台 Ctrl+Alt+[ / ]）：跨页跳转的后退 / 前进——⌘[ / ⌘] 已经是
      // 「下移 / 上移一层」，Alt + 方向键是接图形；方括号在 macOS 上按着 ⌥ 时 key 会变成
      // ⌥ 变出来的字符，比对按物理键位（`event.code`）认回去
      if (
        !event.defaultPrevented &&
        !event.isComposing &&
        !session.inGesture() &&
        mod &&
        event.altKey
      ) {
        const back = matchesEditorShortcut(event, "navBack", mac);
        if (back || matchesEditorShortcut(event, "navForward", mac)) {
          event.preventDefault();
          if (!event.repeat) void navTo(back);
          return;
        }
      }
      if (
        !event.defaultPrevented &&
        !event.altKey &&
        !event.isComposing &&
        !session.inGesture() &&
        !(target instanceof Element && target.closest("select,[role=listbox],[role=menu]"))
      ) {
        if (matchesEditorShortcut(event, "print", mac)) {
          event.preventDefault();
          if (!event.repeat) setPrinting(session.scene?.page.id);
          return;
        }
        if (!focusMode && matchesEditorShortcut(event, "quickSearch", mac)) {
          event.preventDefault();
          const field = document.querySelector<HTMLInputElement>("[data-command-search]");
          field?.focus();
          field?.select();
          return;
        }
        // Shift + 数字键的 key 随键盘布局变化（如 ! 和 @）。
        const numeric = /^Digit[12]$/.test(event.code)
          ? {
              key: event.code.slice(-1),
              shiftKey: event.shiftKey,
              ctrlKey: event.ctrlKey,
              metaKey: event.metaKey,
            }
          : event;
        const fitContent = matchesEditorShortcut(numeric, "fitContent", mac);
        if (fitContent || matchesEditorShortcut(numeric, "fitSelection", mac)) {
          event.preventDefault();
          if (!event.repeat) frameView(fitContent ? "content" : "selection");
          return;
        }
      }
      const nudge = !mod && ARROW_NUDGES[event.key];
      const formatField = session.scene ? formatShortcutField(event) : undefined;
      // 回车 / F2 进入文字编辑的对象：唯一选中的那个元素（图形 / 文字 / 连接线都能带文字；
      // 图片走各自的编辑器）
      const selected = session.scene?.selection?.ids;
      const editTarget = selected?.length === 1 ? selected[0] : null;
      const arrangeAction =
        selected && selected.length > 0
          ? arrangeShortcut(event, selectionCaps(session.scene).allLocked)
          : null;
      const currentItem =
        editTarget && session.scene ? sceneItem(session.scene.items, editTarget) : undefined;
      const editKind = currentItem?.kind;
      // Tab / Shift + Tab：单个图形在自己的符号分类里轮换（同分类内置形状或同一个符号包）；
      // 输入框 / 文字编辑框 / 放映 / 大纲面板里（不在画布上）不接管，Tab 照常走焦点。
      // 手势进行中不轮换：拖动中换形会拿旧快照盖掉手势（与下面的「接兄弟图形」同一条规矩）
      const tabChoice =
        event.key === "Tab" &&
        !mod &&
        !event.altKey &&
        !event.isComposing &&
        !editingId &&
        !session.inGesture() &&
        tool === "select" &&
        editTarget &&
        currentItem?.kind === "shape" &&
        (!(target instanceof Element) ||
          target === document.body ||
          target.closest("[data-canvas-viewport]"))
          ? cycleShape(currentItem, session.symbols, event.shiftKey)
          : null;
      const branch = branchShortcut(workspace?.category, event.key, event.shiftKey);
      if (
        branch &&
        editTarget &&
        editKind === "shape" &&
        tool === "select" &&
        !session.inGesture() &&
        !mod &&
        !event.altKey &&
        !event.isComposing &&
        !event.defaultPrevented &&
        (!(target instanceof Element) ||
          target === document.body ||
          target.closest("[data-canvas-viewport]")) &&
        !selectionCaps(session.scene).focus?.protection?.connect &&
        !selectionCaps(session.scene).allLocked
      ) {
        event.preventDefault();
        if (
          (branch === "sibling" || branch === "before") &&
          !session.scene?.selection?.structure?.parent
        )
          return;
        if (!event.repeat) void addBranch(editTarget, branch);
      } else if (tabChoice && canArrange(session.scene, { kind: "replace_shape", ...tabChoice })) {
        event.preventDefault();
        if (!event.repeat)
          arrange({ kind: "replace_shape", shape: tabChoice.shape, stencil: tabChoice.stencil });
      } else if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        if (session.scene?.selection?.can_remove !== false) void session.remove(zoom);
      } else if (arrangeAction) {
        // 排在撤销 / 复制 / 再制之前：Cmd/Ctrl + Shift + C / D 是居中 / 等间距，不能被复制 / 再制抢走
        event.preventDefault();
        const action = resolveArrangeCommand(session.scene, arrangeAction);
        if (canArrange(session.scene, action)) arrange(action);
      } else if (matchesEditorShortcut(event, "undo", mac)) {
        event.preventDefault();
        if (session.scene?.read_only) return;
        void session.undo(zoom);
      } else if (matchesEditorShortcut(event, "redo", mac) || looseShortcut(event, "redoAlt")) {
        // 重做：⌘⇧Z，或 Windows 习惯的 ⌘Y（Ctrl / Cmd + Shift + Z 等价）
        event.preventDefault();
        if (session.scene?.read_only) return;
        void session.redo(zoom);
      } else if (looseShortcut(event, "selectAll")) {
        event.preventDefault();
        void session.selectAll(zoom);
      } else if (mod && key === "c") {
        // 不让 WebView 的默认复制在异步导出期间把 DOM 选区写入系统剪贴板。
        event.preventDefault();
        clipboardActions.current.copyOrCut("copy");
      } else if (mod && key === "x") {
        event.preventDefault();
        clipboardActions.current.copyOrCut("cut");
      } else if (mod && !event.altKey && key === "v") {
        if (mac && isTauri()) {
          // 原生粘贴事件自带本次授权的数据。没有派发事件的 WebView 才走异步读取。
          const { paste } = clipboardActions.current;
          const receive = (e: ClipboardEvent) => {
            window.clearTimeout(fallback);
            if (e.defaultPrevented || e.target !== target) return;
            e.preventDefault();
            paste(e.clipboardData ? pastedContent(e.clipboardData) : null);
          };
          const fallback = window.setTimeout(() => {
            window.removeEventListener("paste", receive);
            paste();
          }, 80);
          window.addEventListener("paste", receive, { once: true });
        } else {
          event.preventDefault();
          clipboardActions.current.paste();
        }
      } else if (mod && key === "d") {
        // 浏览器默认把它当「收藏」，必须拦下
        event.preventDefault();
        void session.clipboard("duplicate", zoom);
      } else if (
        matchesEditorShortcut(event, "group", mac) ||
        matchesEditorShortcut(event, "ungroup", mac)
      ) {
        event.preventDefault();
        const kind = event.shiftKey ? "ungroup" : "group";
        if (canArrange(session.scene, { kind })) void session.arrange({ kind }, zoom);
      } else if (formatField) {
        // 文字格式快捷键（Cmd / Ctrl + B / I / U）：作用于选中元素的整段文字。全部选中元素都开着
        // 才关，否则开（混合态按一下全开，再按一下全关）
        event.preventDefault();
        if (event.repeat) return;
        const current = session.scene;
        if (current && !current.selection?.ids.length) {
          setTextDefaults((defaults) => {
            const on = defaults.style?.[formatField] ?? current.text_defaults[formatField];
            return {
              ...defaults,
              style: mergeTextPreset(defaults.style, formatToggle(formatField, !on)),
            };
          });
          return;
        }
        const caps = selectionCaps(current);
        if (!caps.items.some((item) => allowsStyle(item, caps.count, "text"))) return;
        const on = everyTextStyle(
          selectionTextStyles(session.scene),
          (style) => style[formatField],
        );
        void session.setTextStyle(formatToggle(formatField, !on), zoom);
      } else if (matchesEditorShortcut(event, "focusMode", mac)) {
        // ⌃⌘F（其他平台 Ctrl+Shift+F）切换专注模式：排在查找前面，⌃⌘F 不能把查找也打开
        event.preventDefault();
        setFocusMode((on) => !on);
      } else if (mod && key === "f") {
        // 浏览器默认把它当「查找」，必须拦下
        event.preventDefault();
        setFindOpen(true);
      } else if (event.key === "F4") {
        // 重复当前工具：F4 自己没有默认动作，哪里按都算
        event.preventDefault();
        setRepeatToolState((current) => !current);
      } else if (event.key === "F5") {
        // F5 从首页开始演示，Shift + F5 从当前页开始
        event.preventDefault();
        present(event.shiftKey ? "current" : "first");
      } else if (
        mod &&
        !event.shiftKey &&
        !event.altKey &&
        ARROW_SIDES[event.key] !== undefined &&
        !session.inGesture()
      ) {
        // Cmd / Ctrl + 方向键：选中那个方向的邻近元素（对齐的 ⌘⇧方向键在前面已经接走）
        event.preventDefault();
        if (!event.repeat) void session.neighbor(ARROW_SIDES[event.key], zoom);
      } else if (
        event.altKey &&
        !mod &&
        editKind === "shape" &&
        editTarget &&
        tool === "select" &&
        !session.inGesture() &&
        ARROW_SIDES[event.key] !== undefined &&
        currentItem?.shape &&
        (!(target instanceof Element) ||
          target === document.body ||
          target.closest("[data-canvas-viewport]")) &&
        !selectionCaps(session.scene).focus?.protection?.connect &&
        !selectionCaps(session.scene).allLocked
      ) {
        // Alt + 方向键：朝那个方向接一个新图形（与悬浮「+」同一条路）；新图形处于选中态，接着按继续往外接
        event.preventDefault();
        if (!event.repeat)
          void session.quickAdd(
            editTarget,
            ARROW_SIDES[event.key],
            nextShape(session.scene?.doc.workspace, currentItem.shape),
            zoom,
          );
      } else if (nudge) {
        event.preventDefault();
        const step = event.shiftKey ? NUDGE_BIG_STEP : NUDGE_STEP;
        arrange({ kind: "nudge", dx: nudge[0] * step, dy: nudge[1] * step });
      } else if (
        !mod &&
        !event.altKey &&
        !event.isComposing &&
        event.key.length === 1 &&
        event.key !== " " &&
        editTarget &&
        tool === "select" &&
        currentItem &&
        canEditText(currentItem) &&
        !session.scene?.read_only &&
        (!(target instanceof Element) ||
          target === document.body ||
          target.closest("[data-canvas-viewport]"))
      ) {
        // 打字即编辑：唯一选中一个带文字的元素、画布有焦点，直接敲字就进编辑——敲的那一下替换原文
        // （与全选后打字一样），提交后一步撤销。空格是平移，不在此列；输入法组字的键在前面滤掉了
        event.preventDefault();
        if (!event.repeat) {
          setEditPrefill({ id: editTarget, char: event.key });
          setEditingId(editTarget);
        }
      } else if (
        (event.key === "Enter" || event.key === "F2") &&
        !mod &&
        editTarget &&
        !session.scene?.read_only
      ) {
        // 回车落在按钮 / 链接等控件上是「激活它」，不抢；F2 没有默认动作，哪里按都算。
        // 默认动作一并拦下：这一下回车不能被刚聚焦的输入框当成换行
        if (event.key === "Enter" && target instanceof Element && target.closest(ACTIVATABLE))
          return;
        event.preventDefault();
        if (editKind === "image") requestImageEdit(editTarget, currentItem?.href);
        else if (currentItem && canEditText(currentItem)) setEditingId(editTarget);
      } else if (event.key === "Escape") {
        setTool("select");
        if (tool === "laneDivider") return;
        setFormatBrush(null);
        setFormatBrushLocked(false);
        // 拖动中按 Esc：取消这次拖动（文档回到拖动之前），选择集保留
        if (session.inGesture()) {
          void session.cancel(zoom);
          return;
        }
        if (formatBrush) return;
        // 专注模式里按 Esc：先退出专注模式，选择集不动
        if (focusMode) {
          setFocusMode(false);
          return;
        }
        setFlowPaused(false);
        void session.selectNone(zoom);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    session,
    arrange,
    formatBrush,
    setFlowPaused,
    requestImageEdit,
    bitmapEdit,
    chart,
    verticalDoc,
    capture,
    addBranch,
    tool,
    workspace,
    zoom,
    slideshow,
    findOpen,
    spelling,
    selectByKindOpen,
    pasteSpecial,
    decorationDialog,
    mermaidOpen,
    formulaOpen,
    qrOpen,
    vectorOpen,
    precision,
    mapOpen,
    timelineOpen,
    linkDialogOpen,
    noteDialogOpen,
    tooltipDialogOpen,
    csvOpen,
    attachmentId,
    cropId,
    finishCrop,
    navTo,
    editingId,
    setTool,
    focusMode,
    frameView,
    present,
  ]);
  const closeLibrary = useCallback(() => setLibraryOpen(false), []);
  const closeCapture = useCallback(() => setCapture(null), []);
  const closeFind = useCallback(() => setFindOpen(false), []);
  const closeLayers = useCallback(() => setLayersDoc(null), []);
  const layersOpen = layersDoc !== null && layersDoc === docId;
  const insert = session.insert;
  const { symbols, refreshSymbols: refreshCatalog } = session;
  const [naming, setNaming] = useState<string | null>(null);
  const creatingLibrary = useRef(false);
  const newLibrary = async () => {
    if (creatingLibrary.current) return;
    creatingLibrary.current = true;
    try {
      const title = t("library.myLib");
      let i = 1;
      while (symbols.some((group) => group.name === `${title} (${i})`)) i++;
      const id = await libraryEdit({ kind: "create", name: `${title} (${i})` });
      await refreshCatalog();
      revealLeft();
      setRailActive("symbols");
      setNaming(id);
    } catch {
      setActionError(t("localLibrary.error"));
    } finally {
      creatingLibrary.current = false;
    }
  };
  const symbolOf = useCallback(
    (id: string) => symbols.flatMap((group) => group.symbols).find((item) => item.id === id),
    [symbols],
  );
  /** 插入符号：按符号的默认尺寸放到「页面 ∩ 可视区」的正中；与已有元素挨着时引擎只在那个范围里找空位。 */
  const pageSize = scene?.page ?? PAGE;
  const previousScene = useRef(scene);
  const pendingTemplate = useRef(new WeakSet<NonNullable<typeof scene>>());
  useLayoutEffect(() => {
    const previous = previousScene.current;
    const before = previous?.page;
    const after = scene?.page;
    previousScene.current = scene;
    if (
      previous !== scene &&
      previous?.selection &&
      scene?.selection &&
      before?.id === after?.id &&
      previous.history &&
      scene.history &&
      !previous.gesture_token &&
      !scene.gesture_token
    ) {
      const undoing = scene.history.redo.length > previous.history.redo.length;
      const step = undoing ? scene.history.redo[0] : scene.history.undo[0];
      if (
        step?.kind === "arrange.align" &&
        previous.selection.ids.length === scene.selection.ids.length &&
        previous.selection.ids.every((id, index) => scene.selection?.ids[index] === id)
      ) {
        const next = revealAlignedBounds(
          previous.selection.geometry.bounds,
          scene.selection.geometry.bounds,
          viewport,
          scene.page,
          { zoom, pan },
          REVEAL_INSET_PX,
        );
        if (next !== pan) {
          autoFitTemplate.current = false;
          setPan(next);
        }
      }
    }
    // 新模板和扩页可能同帧到达。按扩页后的坐标定位一次，避免重复平移。
    if (scene?.selection && pendingTemplate.current.delete(scene)) {
      const adjusted =
        before?.id === scene.page.id && (before.expansion_offset || scene.page.expansion_offset)
          ? expansionPan(before, scene.page, zoom, pan)
          : pan;
      const next = revealTemplateView(scene.selection.geometry.bounds, viewport, scene.page, {
        zoom,
        pan: adjusted,
      });
      if (next) {
        setPreviousView({
          zoom,
          pan: adjusted,
          page: scene.page.id,
          auto: autoFitTemplate.current,
        });
        autoFitTemplate.current = false;
        setZoom(next.zoom);
        setPan(next.pan);
        return;
      }
    }
    if (
      !before ||
      !after ||
      before.id !== after.id ||
      (before.width === after.width && before.height === after.height) ||
      (!before.expansion_offset && !after.expansion_offset)
    )
      return;
    // 整页自动适配时页面中心不动。只有手动操作过视口才补偿扩页产生的偏移。
    if (
      autoFitTemplate.current &&
      pan.x === 0 &&
      pan.y === 0 &&
      zoom === Math.min(ACTUAL_SIZE, fitZoom(viewport.width, viewport.height, before))
    )
      return;
    setPan((pan) => expansionPan(before, after, zoom, pan));
  }, [scene, zoom, pan, viewport]);
  /** 页面此刻在视口里的位置（含平移）：可视范围、缩放锚点都按它算。 */
  const placement = pagePlacement(viewport.width, viewport.height, zoom, pageSize, pan);
  const dockBelow =
    !!scene?.selection &&
    placement.origin.y + scene.selection.geometry.center.y * zoom < viewport.height / 2;

  /** 在「页面 ∩ 可视区」的正中放一个给定尺寸的东西：返回它的左上角与找空位的范围。 */
  const placeAtVisibleCenter = useCallback(
    (width: number, height: number) => {
      // 画布还没量出尺寸（或缩放非法）就退回页面中心，不限范围
      const within =
        viewport.width > 0 && viewport.height > 0 && zoom > 0
          ? insertArea(
              viewport.width,
              viewport.height,
              zoom,
              pageSize,
              width,
              height,
              placement.origin,
            )
          : null;
      const center = within
        ? { x: (within.min_x + within.max_x) / 2, y: (within.min_y + within.max_y) / 2 }
        : { x: pageSize.width / 2, y: pageSize.height / 2 };
      return {
        within,
        x: Math.round(center.x - width / 2),
        y: Math.round(center.y - height / 2),
      };
    },
    [viewport.width, viewport.height, zoom, pageSize, placement.origin],
  );

  const insertSymbol = useCallback(
    (id: string) => {
      const symbol = symbolOf(id);
      const width = symbol?.width ?? 120;
      const height = symbol?.height ?? 80;
      const spot = placeAtVisibleCenter(width, height);
      // `包/符号` 是符号包里的符号；其余是内置形状
      const { shape, stencil } = splitSymbolId(id);
      void insert(spot.x, spot.y, width, height, shape, zoom, spot.within, stencil).then((next) => {
        if (next) rememberSymbol(id);
      });
    },
    [insert, symbolOf, zoom, placeAtVisibleCenter],
  );
  /** 从符号库拖到画布上松开：落点 (x, y) 就是符号的中心；不限定找空位的范围。
   *  `onto`：松开处压在连接线上就把符号接进线里（那条线从符号这里断开）。 */
  const insertSymbolAt = useCallback(
    (shape: ShapeKind, stencil: string | null, x: number, y: number, onto?: boolean) => {
      const spot = symbolAtPointer(x, y, symbolOf(stencil ?? shape));
      // 显式拖放与预览都传空可视区，引擎识别容器正文，否则在落点附近找空位。
      void insert(spot.x, spot.y, spot.width, spot.height, shape, zoom, null, stencil, onto).then(
        (next) => {
          if (next) rememberSymbol(stencil ?? shape);
        },
      );
    },
    [insert, symbolOf, zoom],
  );

  // 画布显示开关：改了就记到本地，下次打开还是这样
  useEffect(() => {
    preferences.setItem(
      VIEW_KEY,
      JSON.stringify({
        ...Object.fromEntries(PERSISTED_VIEW.map((key) => [key, view[key]])),
        flowOptions: view.flowOptions,
        gridNumbers: view.gridNumbers,
        noteDisplay: view.noteDisplay,
      }),
    );
  }, [view]);
  const setView = useCallback(
    (patch: Partial<ViewSettings>) => {
      if (patch.animateFlow !== undefined || patch.highlightFlow === false) setFlowPaused(false);
      setViewState((current) => ({
        ...current,
        ...patch,
        ...(patch.highlightFlow === false ? { fullFlow: false, animateFlow: false } : {}),
      }));
    },
    [setFlowPaused],
  );

  // 符号库面板显示的分类：改了就记到本地，下次打开还在；新装的符号包默认加进来
  const libraryKey = workspace
    ? LIBRARY_MEMORY_KEY + "." + workspace.category + "." + workspace.subcategory
    : LIBRARY_MEMORY_KEY;
  const [libraryMemory, setLibraryMemory] = useState<LibraryMemory | null>(() =>
    readLibraryMemory(libraryKey),
  );
  const catalogIds = useMemo(
    () => workspaceLibrary(symbols, workspace, t).map((group) => group.category),
    [symbols, workspace, t],
  );
  const libraryCategories = useMemo(() => {
    const visible =
      workspace && !libraryMemory
        ? defaultGroups(workspace, catalogIds)
        : visibleLibraryCategories(libraryMemory, catalogIds);
    const pinned = alwaysOpenLibraries.read().filter((id) => catalogIds.includes(id));
    return [...new Set([...visible, ...pinned])];
  }, [libraryMemory, catalogIds, workspace]);
  const changeLibraryCategories = useCallback(
    (next: string[]) => {
      for (const id of alwaysOpenLibraries.read()) {
        if (catalogIds.includes(id) && !next.includes(id)) alwaysOpenLibraries.remove(id);
      }
      const memory = { added: next, seen: catalogIds };
      setLibraryMemory(memory);
      preferences.setItem(libraryKey, JSON.stringify(memory));
    },
    [catalogIds, libraryKey],
  );
  /** 导入符号包：成功后把它加进面板（之前在目录对话框里移出去过的也重新加进来）。 */
  const importSymbolPack = useCallback(
    async (json: string) => {
      const report = await session.importStencilPack(json);
      changeLibraryCategories([...new Set([...libraryCategories, `pack/${report.id}`])]);
      return report;
    },
    [session, libraryCategories, changeLibraryCategories],
  );

  /** 存为符号：当前选中的图形以这个名称进「我的库」（引擎拒收时原样抛出原因）。
   *  存完重取符号目录，并保证「我的库」在面板里是显示着的（之前在库目录对话框里取消勾选过的话，
   *  刚存的符号会看不见）。 */
  const saveSymbol = useCallback(
    async (name: string) => {
      const category = saveTarget ?? MY_LIBRARY_CATEGORY;
      await symbolSave({
        ids: scene?.selection?.ids ?? [],
        name,
        library: category === MY_LIBRARY_CATEGORY ? undefined : category.slice(5),
      });
      await refreshCatalog();
      if (!libraryCategories.includes(category))
        changeLibraryCategories([...libraryCategories, category]);
    },
    [scene, refreshCatalog, libraryCategories, changeLibraryCategories, saveTarget],
  );
  /** 从「我的库」删掉一个符号（引擎拒收时原样抛出原因）：删完重取符号目录，面板照旧。 */
  const removeLibrarySymbol = useCallback(
    async (symbol: string) => {
      await symbolRemove({ symbol });
      await refreshCatalog();
    },
    [refreshCatalog],
  );

  // 空白图以实际大小居中，模板保留全图概览。
  // 带着记住的视图进来的（多文档切回来）不适配。
  const fitted = useRef(rememberedView !== undefined);
  // 与画布测量同在布局阶段完成，首帧可点击时插入命令就能读到正确缩放。
  useLayoutEffect(() => {
    if (fitted.current || viewport.width === 0 || viewport.height === 0) return;
    fitted.current = true;
    const fit = fitZoom(viewport.width, viewport.height, pageSize);
    setZoom(autoFitTemplate.current ? Math.min(ACTUAL_SIZE, fit) : ACTUAL_SIZE);
  }, [viewport, pageSize]);
  const previousSize = useRef({ viewport, compact, pageSize });
  useEffect(() => {
    const last = previousSize.current;
    previousSize.current = { viewport, compact, pageSize };
    // 模板重排可能扩页。仅在仍处于自动整页适配时跟随，保留手动平移和缩放。
    const pageChanged =
      autoFitTemplate.current &&
      (pageSize.width !== last.pageSize.width || pageSize.height !== last.pageSize.height);
    if (
      !(workspace || compact || last.compact) ||
      last.viewport.width <= 0 ||
      viewport.width <= 0 ||
      (!pageChanged &&
        last.viewport.width === viewport.width &&
        last.viewport.height === viewport.height) ||
      pan.x !== 0 ||
      pan.y !== 0
    )
      return;
    const before = fitZoom(last.viewport.width, last.viewport.height, last.pageSize);
    if (zoom === (autoFitTemplate.current ? Math.min(before, ACTUAL_SIZE) : before)) {
      const fit = fitZoom(viewport.width, viewport.height, pageSize);
      setZoom(autoFitTemplate.current ? Math.min(fit, ACTUAL_SIZE) : fit);
    }
  }, [viewport, zoom, pan, compact, pageSize, workspace]);
  // 视口变了就回报给外壳（按文档记住）；整页适配落定之前的中间值不算
  useEffect(() => {
    if (fitted.current) onViewChange?.({ zoom, pan });
  }, [zoom, pan, onViewChange]);

  /** 缩放到 `next`，保持 `anchor`（视口 px）处的文档点不动。 */
  const zoomAt = useCallback(
    (next: number, anchor: ViewportPoint) => {
      autoFitTemplate.current = false;
      const target = canvasZoom(next / ACTUAL_SIZE);
      if (target === zoom) return;
      setPan(zoomedPan(viewport.width, viewport.height, zoom, target, pageSize, pan, anchor));
      setZoom(target);
    },
    [viewport.width, viewport.height, zoom, pageSize, pan],
  );
  /** 整页 / 页宽适配后页面回到居中。 */
  const fitPage = useCallback(() => {
    autoFitTemplate.current = false;
    setPan({ x: 0, y: 0 });
    setZoom(fitZoom(viewport.width, viewport.height, pageSize));
  }, [viewport, pageSize]);
  const fitWidth = useCallback(() => {
    autoFitTemplate.current = false;
    setPan({ x: 0, y: 0 });
    setZoom(fitWidthZoom(viewport.width, viewport.height, pageSize));
  }, [viewport, pageSize]);

  // 格式刷：吸取样式后，选中一变就把样式套到新选中的元素上——单击的用完即收，
  // 双击锁定的不收，接着套到后面选中的元素上
  const selectedIds = scene?.selection?.ids;
  const selectionKey = selectedIds?.join(",") ?? "";
  const brushed = useRef<readonly string[] | null>([]);
  const { copyStyle, restoredSelection } = session;
  useEffect(() => {
    if (
      !formatBrush ||
      scene?.gesture_token ||
      brushed.current === null ||
      brushed.current === selectedIds
    )
      return;
    const previous = brushed.current;
    brushed.current = selectedIds ?? [];
    // 历史恢复只更新选区基线。加选只刷新增目标，取消选择不重复套用剩下的对象。
    if (!selectedIds?.length || restoredSelection) return;
    const seen = new Set(previous);
    const targets = selectedIds.filter((id) => id !== formatBrush && !seen.has(id));
    if (!targets.length) return;
    // 单次刷发出即消费，回包时不能收起这期间重新吸取的新刷子。
    if (!formatBrushLocked) brushed.current = null;
    void copyStyle(formatBrush, targets, zoom).then(() => {
      if (!formatBrushLocked && brushed.current === null) setFormatBrush(null);
    });
  }, [
    selectedIds,
    restoredSelection,
    formatBrush,
    formatBrushLocked,
    scene?.gesture_token,
    copyStyle,
    zoom,
  ]);
  // 源元素没了（删掉 / 撤销 / 换了页）：格式刷自动退出。场景到手了才判断（还没拿到场景时不算没）
  const brushSourceGone =
    scene !== null && formatBrush !== null && !scene.items.some((item) => item.id === formatBrush);
  // 渲染期间按「上一次的判断」对齐状态：源元素从有到没，这一次渲染里就把格式刷收掉
  const [seenBrushSourceGone, setSeenBrushSourceGone] = useState(false);
  if (brushSourceGone !== seenBrushSourceGone) {
    setSeenBrushSourceGone(brushSourceGone);
    if (brushSourceGone) {
      setFormatBrush(null);
      setFormatBrushLocked(false);
    }
  }

  // 重复当前工具：改了就记到本地
  useEffect(() => {
    try {
      preferences.setItem(REPEAT_TOOL_KEY, JSON.stringify(repeatTool));
    } catch {
      // 存不进去（隐私模式 / 禁用了本地存储）：本次运行内照常生效
    }
  }, [repeatTool]);
  const setRepeatTool = useCallback((repeat: boolean) => setRepeatToolState(repeat), []);

  const runSceneCommand = useCallback(
    async (run: Parameters<typeof session.runSceneCommand>[0]) =>
      (await session.runSceneCommand(run, zoom)) !== "failed",
    [session, zoom],
  );

  /** 复制 / 剪切：先走应用内剪贴板，成功后把内容同步写进系统剪贴板（写不进去不影响复制）。 */
  const copyOrCut = useCallback(
    async (action: "copy" | "cut") => {
      if (!clipboardCaps(session.scene)[action]) return;
      const pending = session.clipboard(action, zoom);
      await copyEngineClipboardToSystem(pending, isTauri() && isMacPlatform());
    },
    [session, zoom],
  );

  /** 粘贴进来的纯文本落在当前可视区里（页面坐标）；画布还没量出尺寸就不限。 */
  const textPasteArea = useCallback((): Bounds | null => {
    if (!(viewport.width > 0 && viewport.height > 0 && zoom > 0)) return null;
    return visibleRect(viewport.width, viewport.height, zoom, pageSize, placement.origin);
  }, [viewport.width, viewport.height, zoom, pageSize, placement.origin]);

  // 图片：插入（功能区「图片」、拖文件进画布）与替换（图片工具条、样式面板）
  const { insertImage, replaceImage, chooseBackgroundImage, chooseFillImage } = useImageActions({
    session,
    zoom,
    placeAtVisibleCenter,
    onError: setActionError,
    tooLargeMessage: t("image.tooLarge"),
  });

  useLayoutEffect(() => {
    fillEmptyFrame.current = replaceImage;
  }, [replaceImage]);

  /** 把纯文本粘成文本框（引擎按行拆）。 */
  const pasteText = useCallback(
    (text: string) =>
      runSceneCommand(() =>
        clipboardImport({ json: null, text, within: textPasteArea(), zoom, target: pasteTarget }),
      ),
    [runSceneCommand, textPasteArea, zoom, pasteTarget],
  );

  /** 可视区的中心（页面坐标）：粘贴进来的图落在这里，不往页面中心跑。画布没量出来就退回页面中心。 */
  const visibleCenter = useCallback((): Point => {
    const area = textPasteArea();
    return area
      ? { x: (area.min_x + area.max_x) / 2, y: (area.min_y + area.max_y) / 2 }
      : { x: pageSize.width / 2, y: pageSize.height / 2 };
  }, [textPasteArea, pageSize.width, pageSize.height]);

  /** 文字按内容分流（`lib/pasteDispatch`）：Mermaid 源码成图、缩进大纲成思维导图、制表符表格成表格、
   *  带图的网页按块排；引擎拒收（判错了）就退回纯文本，不报错。`forced` 是「选择性粘贴」里选的格式。 */
  const pasteDispatched = useCallback(
    async (content: { text: string; html?: string }, forced?: PasteFormat): Promise<boolean> => {
      const html = content.html && hasRichImage(content.html) ? content.html : undefined;
      const plan = dispatchPaste(
        { text: content.text, rich: !!html },
        { plain: forced === "text" },
      );
      const at = visibleCenter();
      let done = false;
      if (plan.kind === "mermaid") {
        done = await runSceneCommand(() => mermaidInsert({ code: plan.source, at, zoom }));
      } else if (plan.kind === "outline") {
        done = await runSceneCommand(() => outlineInsert({ text: plan.text, at, zoom }));
      } else if (plan.kind === "table") {
        const area = textPasteArea();
        const size = tableSize(plan.rows.length, plan.rows[0].length);
        done = await runSceneCommand(() =>
          tableInsert({
            rows: plan.rows.length,
            cols: plan.rows[0].length,
            header: true,
            x: area?.min_x ?? at.x - size.width / 2,
            y: area?.min_y ?? at.y - size.height / 2,
            width: size.width,
            height: size.height,
            values: plan.rows,
            zoom,
          }),
        );
      } else if (plan.kind === "rich" && html) {
        done = await runSceneCommand(() =>
          clipboardImport({
            json: null,
            text: null,
            within: textPasteArea(),
            zoom,
            target: pasteTarget,
            rich: extractHtml(html),
          }),
        );
      }
      return done || pasteText(content.text);
    },
    [runSceneCommand, pasteText, textPasteArea, visibleCenter, zoom, pasteTarget],
  );

  /** 粘贴：系统剪贴板里是我们的图形数据就交给引擎再粘；是别的文字就按内容分流（`pasteDispatched`）；
   *  读不到（或引擎不收）就走应用内剪贴板。`forced` 是「选择性粘贴」里选定的格式。 */
  const paste = useCallback(
    async (snapshot?: SystemClipboardContent | null, forced?: PasteFormat) => {
      let content: SystemClipboardContent | null = null;
      try {
        content =
          snapshot === undefined
            ? await readSystemClipboard(isTauri() && isMacPlatform())
            : snapshot;
      } catch {
        content = null;
      }
      if (!pasteIsCurrent() || !pasteTarget) return;
      if (content?.kind === "image") {
        insertImage({ kind: "file", file: content.file });
        return;
      }
      if (content?.kind === "elements") {
        const imported = await runSceneCommand(() =>
          clipboardImport({
            json: content.json,
            text: null,
            within: null,
            zoom,
            target: pasteTarget,
          }),
        );
        if (imported) return;
      } else if (content?.kind === "text" && (await pasteDispatched(content, forced))) {
        return;
      }
      if (pasteIsCurrent()) await session.clipboard("paste", zoom, pasteTarget);
    },
    [runSceneCommand, pasteDispatched, session, zoom, insertImage, pasteTarget, pasteIsCurrent],
  );
  useEffect(() => {
    clipboardActions.current = { copyOrCut, paste };
  }, [copyOrCut, paste]);

  /** 剪贴板现有内容能粘成的格式：应用内剪贴板或系统剪贴板里有图形数据 →「形状」；
   *  系统剪贴板里是别的纯文本 →「文本框」。 */
  const pasteFormats = useCallback(async (): Promise<PasteSpecialState> => {
    const formats = new Set<PasteFormat>();
    let content: SystemClipboardContent | null = null;
    try {
      content = await readSystemClipboard(isTauri() && isMacPlatform());
    } catch {
      content = null;
    }
    if (content) formats.add(content.kind);
    try {
      const json = await clipboardExport();
      if (json && json !== "[]") formats.add("elements");
    } catch {
      // 引擎的剪贴板取不到：只按系统剪贴板算
    }
    return { loading: false, formats: [...formats], content, target: pasteTarget };
  }, [pasteTarget]);

  const openPasteSpecial = useCallback(async () => {
    const loading: PasteSpecialState = {
      loading: true,
      formats: [],
      content: null,
      target: pasteTarget,
    };
    setPasteSpecial(loading);
    const ready = await pasteFormats();
    setPasteSpecial((dialog) => (dialog === loading ? ready : dialog));
  }, [pasteFormats, pasteTarget]);

  // 缩放一律先限制到范围内：功能区、状态栏、快捷入口都走这里，以视口中心为锚点
  const changeZoom = useCallback(
    (next: number) => zoomAt(canvasZoom(next), { x: viewport.width / 2, y: viewport.height / 2 }),
    [zoomAt, viewport.width, viewport.height],
  );
  const zoomOut = useCallback(() => changeZoom(zoomOutStep(viewZoom)), [changeZoom, viewZoom]);
  const zoomIn = useCallback(() => changeZoom(zoomInStep(viewZoom)), [changeZoom, viewZoom]);

  /**
   * 「查找和替换」跳到一处命中：命中在别的页就先切页（走已有的 `page` 命令），选中它所在的元素，
   * 再按渲染项的框把它滚进视口——最后一步是纯视图，只改平移；元素已经完整露在视口里就不动。
   */
  const goToHit = async (hit: TextHit) => {
    if (!scene || hit.page_index !== scene.doc.active_page) {
      await session.page({ kind: "switch", index: hit.page_index }, zoom);
    }
    const next = await session.select([hit.element_id], zoom);
    if (next) revealElement(hit.element_id, next);
  };
  const revealElement = (id: string, next: NonNullable<typeof scene>) => {
    const item = next.items.find((candidate) => candidate.id === id);
    if (!item) return;
    const placement = pagePlacement(viewport.width, viewport.height, zoom, next.page, pan);
    const left = placement.origin.x + item.x * zoom;
    const top = placement.origin.y + item.y * zoom;
    const inside =
      left >= REVEAL_INSET_PX &&
      top >= REVEAL_INSET_PX &&
      left + item.width * zoom <= viewport.width - REVEAL_INSET_PX &&
      top + item.height * zoom <= viewport.height - REVEAL_INSET_PX;
    if (inside) return;
    // 让元素的中心落到视口中心；平移与页面位置的关系见 layout.ts（页面居中位置减去平移）
    setPan({
      x: placement.home.x - (viewport.width / 2 - (item.x + item.width / 2) * zoom),
      y: placement.home.y - (viewport.height / 2 - (item.y + item.height / 2) * zoom),
    });
  };
  // 窄窗整图适配时主题只有几像素高。进入编辑再放大，浏览大纲、手动缩放时保留原来的视点。
  const editOutlineItem = (id: string, next: NonNullable<typeof scene>) => {
    const item = next.items.find((candidate) => candidate.id === id);
    if (!item || !canEditText(item, next.read_only === true)) return;
    if (autoFitTemplate.current && zoom < 0.65 * ACTUAL_SIZE) {
      setZoom(ACTUAL_SIZE);
      setPan(
        panCenteredAt(viewport.width, viewport.height, ACTUAL_SIZE, next.page, {
          x: item.x + item.width / 2,
          y: item.y + item.height / 2,
        }),
      );
    } else {
      revealElement(id, next);
    }
    setEditingId(id);
  };
  /** 替换：引擎一步替换（可撤销），回来后重取场景（替换可能改了别的页，以引擎为准）。 */
  const replaceText = async (req: ReplaceRequest) => {
    await textReplace({ ...req, zoom });
    await session.loadScene(zoom);
  };
  /** Mermaid 绘图插入：图的中心落在「页面 ∩ 可视区」的正中，回来后重取场景（失败原样抛出）。 */
  const insertMermaid = async (
    code: string,
    size: { width: number; height: number },
    replace?: string,
  ) => {
    const spot = placeAtVisibleCenter(size.width, size.height);
    await mermaidInsert({
      code,
      replace,
      at: { x: spot.x + size.width / 2, y: spot.y + size.height / 2 },
      zoom,
    });
    await session.loadScene(zoom);
  };

  /**
   * 「字体符号」：正在编辑文字就把字符插进编辑框的光标处（不抢它的焦点，随后照常提交）；
   * 没在编辑就新建一个文本框并写入它。
   */
  const insertSymbolChar = (char: string) => {
    const editing = editingId && scene?.items.some((item) => item.id === editingId);
    if (editing) {
      const editor = document.querySelector<HTMLElement>(
        "[data-canvas-viewport] [contenteditable='true'][role='textbox']",
      );
      editor?.focus();
      if (!editor || document.execCommand?.("insertText", false, char)) return;
      // 不支持 insertText 时保留尚未提交的内容，不能用上次落库的文字覆盖草稿。
      const raw = editor.innerText ?? editor.textContent ?? "";
      void session.commitText(editingId, raw + char, zoom).then((next) => {
        if (next) endEditing(null);
      });
      return;
    }
    const spot = placeAtVisibleCenter(TEXT_BOX.width, TEXT_BOX.height);
    void session.insertTextBox(spot.x, spot.y, TEXT_BOX.width, TEXT_BOX.height, zoom, {
      ...textDefaults,
      content: char,
    });
  };

  // 二维码：前端把模块矩阵画成 SVG，再按图片插入的同一条路放进页面
  // 编码函数的身份要稳定：对话框按它做防抖，每次渲染换一个会把计时器一直重置
  const insertQrCode = useQrCodeInsert({ session, zoom, placeAtVisibleCenter });

  /** 图层操作：引擎改完（每个操作是一步撤销）重取场景，画布与面板随即换新；失败原样抛出，原因留给对话框展示。 */
  const layerAction = useCallback(
    async (action: LayerAction) => {
      await runLayerAction(action, zoom);
      return session.loadScene(zoom);
    },
    [session, zoom],
  );

  /** 超链接 / 注释对话框回显的对象：选择集末尾（最后选入）的元素。 */
  const ocrImage =
    selectionCount === 1 && selectionFocus?.kind === "image" && !selectionFocus.locked
      ? selectionFocus.href
      : undefined;
  const selectedAsset = useImageAsset(ocrImage);
  const selectedChart = useMemo(() => readChart(selectedAsset?.data_url), [selectedAsset]);
  const editableChart =
    selectedChart &&
    selectionFocus &&
    !selectionFocus.protection?.style &&
    !selectionFocus.protection?.select
      ? selectionFocus
      : undefined;
  const chartDock =
    !!editableChart && chartPanelId === editableChart.id && (!compact || preferRight);
  const visibleSidebar = sidebarOpen && !(compact && (ai.task || visiblePanel || chartDock));
  const toggleChartDock = () => {
    setChartPanelId(chartDock ? undefined : editableChart?.id);
    setPreferRight(!chartDock);
  };
  /** 应用链接（null 是去掉）：命令一步撤销，随后重取场景；失败原样抛出，原因留在对话框里。 */
  const applyLink = useCallback(
    async (
      link: string | null,
      links?: LinkEntry[],
      link_click?: LinkClick,
      actions?: import("@/lib/types/bindings/LinkAction").LinkAction[],
    ) => {
      // 不给 ids = 当前选择集；null 在契约里是「不带这个字段」，后端按去掉链接处理
      await elementLinkSet({
        link: link ?? undefined,
        link_click,
        zoom,
        ...(links ? { links } : {}),
        ...(actions?.length ? { actions } : {}),
      });
      await session.loadScene(zoom);
    },
    [session, zoom],
  );
  /** 应用悬停提示（null 是删除）：作用于最后选中的元素，一步撤销。 */
  const applyTooltip = useCallback(
    async (tooltip: string | null) => {
      const id = selectionCaps(session.scene).focus?.id;
      if (!id) return;
      await elementTooltipSet({ id, tooltip: tooltip ?? undefined, zoom });
      await session.loadScene(zoom);
    },
    [session, zoom],
  );

  /** 应用注释（null 是删除注释）：作用于最后选中的元素。 */
  const applyNote = useCallback(
    async (note: string | null, content?: NoteContent) => {
      const id = selectionCaps(session.scene).focus?.id;
      if (!id) return;
      await elementNoteSet({
        id,
        note: note ?? undefined,
        zoom,
        ...(content ? { note_content: content } : {}),
      });
      await session.loadScene(zoom);
    },
    [session, zoom],
  );

  // 功能区与面板能做的动作：它们只认 lib 里的契约，不反向依赖编辑器
  /** 导出用的文档信息与文案（文件名、「另存为」里的文件类型名按当前语言给）。 */
  const exportGrid = (index: number) =>
    gridSpacing(view, rulerUnit, zoom, Math.max(1, scene?.pages[index]?.setup?.scale ?? 1));
  const switchExport = (kind: ExportKind) => {
    setImageScope(kind === "image" ? "current" : null);
    setBook(kind === "image" ? null : kind);
  };
  const exportContext = (): ExportContext => ({
    title: scene?.doc.title ?? "",
    pageCount: scene?.doc.page_count ?? 1,
    currentPage: scene?.page.index,
    // 单文件导出（SVG、当前页 PNG）把整份文档嵌进去，打开那个文件就能还原
    documentId: scene?.doc.id,
    labels: {
      untitled: t("doc.untitled"),
      filterName: (extension) => t(`export.filter.${extension}`),
    },
  });
  const deletingPage = deletePageId
    ? scene?.pages.find((page) => page.id === deletePageId)
    : undefined;
  const actions: EditorActions = {
    scene,
    tool,
    setTool,
    keepOriginals,
    setKeepOriginals,
    chooseBackgroundImage,
    chooseFillImage,
    arrange,
    // 粘贴先看系统剪贴板；复制 / 剪切成功后同步写系统剪贴板
    clipboard: (action) => {
      if (action === "paste") void paste();
      else if (action === "copy" || action === "cut") void copyOrCut(action);
      else void session.clipboard(action, zoom);
    },
    // 「粘贴到此处」：剪贴板内容的中心落到右键的位置上，不逐次错位
    pasteAt: (at) => void runSceneCommand(() => clipboardRequest({ action: "paste", zoom, at })),
    remove: () => void session.remove(zoom),
    // 进入文字编辑：编辑唯一选中的元素（保护清单里「阻止编辑文本」的进不去）；只读查看不进
    editText: () => {
      const [only] = scene?.selection?.ids ?? [];
      const item = only ? scene?.items.find((candidate) => candidate.id === only) : undefined;
      if (item && canEditText(item, scene?.read_only === true)) setEditingId(item.id);
    },
    undo: () => void session.undo(zoom),
    redo: () => void session.redo(zoom),
    selectNone: () => void session.selectNone(zoom),
    // 视图回到居中：平移归零
    recenterView: () => setPan({ x: 0, y: 0 }),
    focusMode,
    setFocusMode,
    pageNav,
    setPageNav,
    setStyle: (req) => {
      const result = session.setStyle(req, zoom);
      if (req.shadow_edit)
        void result.then((next) => {
          if (!next) return;
          const { sample } = selectedShadow(selectionCaps(next));
          if (sample) rememberLastUsed({ shadow: { kind: "set", ...sample } });
        });
    },
    setTextStyle: (patch) => {
      const caps = selectionCaps(scene);
      if (caps.items.some((item) => allowsStyle(item, caps.count, "text")))
        void session.setTextStyle(patch, zoom);
    },
    openVectorText: () => setVectorOpen(true),
    // 「文字」面板的预置样式：样式随插入一起落下（一步撤销），插完直接进入输入
    insertStyledText: (style, size, at) => {
      const spot = placeAtVisibleCenter(size.width, size.height);
      insertTextRequest({
        x: at ? at.x - size.width / 2 : spot.x,
        y: at ? at.y - size.height / 2 : spot.y,
        ...textDefaults,
        width: size.width,
        height: size.height,
        zoom,
        style,
      })
        .then(() => session.loadScene(zoom))
        .then((next) => setEditingId(next?.selection?.ids[0] ?? null))
        .catch((error: unknown) =>
          setActionError(error instanceof Error ? error.message : String(error)),
        );
    },
    addPage: () => void session.page({ kind: "add" }, zoom),
    page: (action) => {
      if (action.kind === "delete") {
        if (scene && scene.pages.length > 1) setDeletePageId(scene.pages[action.index]?.id);
        return;
      }
      void session.page(action, zoom);
    },
    copyStyle: (source, targets) => void session.copyStyle(source, targets, zoom),
    themes: session.themes,
    theme,
    themeScheme,
    applyTheme: (id, scheme, extras) => {
      setThemePreview(null);
      void session.applyTheme(id, zoom, scheme, extras);
    },
    setThemePreview,
    springMove,
    setSpringMove,
    viewDrill: (group) => void changeDrill(group),
    fonts: session.fonts,
    loadFonts: session.loadFonts,
    fontsLoading: session.fontsLoading,
    openFlowSettings: () => setFlowSettings(true),
    openGridSetup: () => setGridSetup(true),
    pagePreview,
    togglePagePreview: () => setPagePreview((shown) => !shown),
    view,
    setView,
    openPanel: (id) => {
      if (id && ai.task) ai.open(null);
      changePanel(id);
    },
    styleTab,
    openStyleTab,
    lastUsed,
    rememberLastUsed,
    themeColors,
    themeFills: activeScheme(themeSummary, themeScheme)?.fills ?? [],
    themeLine: activeScheme(themeSummary, themeScheme)?.line ?? "",
    quickStyles,
    keepRatio,
    setKeepRatio: setKeepRatioState,
    present,
    openCustomSlideshow: () => setCustomSlideshow(true),
    zoom: viewZoom,
    setZoom: changeZoom,
    zoomOut,
    zoomIn,
    fitPage,
    fitWidth,
    symbols,
    insertSymbol,
    insertSymbolAt,
    importSymbolPack,
    libraryCategories,
    setLibraryCategories: changeLibraryCategories,
    formatBrush,
    armFormatBrush: () => {
      const [only] = scene?.selection?.ids ?? [];
      brushed.current = selectedIds ?? [];
      if (only) setFormatBrush(only);
    },
    cancelFormatBrush: () => {
      setFormatBrush(null);
      setFormatBrushLocked(false);
    },
    selectAll: () => void session.selectAll(zoom),
    selectByKind: (kinds, layers, scope) =>
      void runSceneCommand(() =>
        selectByKind({
          kinds,
          zoom,
          ...(nestedPick ? { nested: true } : {}),
          ...(scope ? { scope } : {}),
          ...(layers ? { layer_ids: layers } : {}),
        }),
      ),
    openSelectByKind: () => setSelectByKindOpen(true),
    nestedPick,
    setNestedPick,
    drawTool,
    // 选一种绘图工具就用它：切到绘图工具
    setDrawTool: (next) => {
      setDrawToolState(next);
      setTool("draw");
    },
    connectorKind,
    // 选一种线型就用它画：切到连接线工具
    setConnectorKind: (kind) => {
      setConnectorKindState(kind);
      setTool("connector");
    },
    repeatTool,
    setRepeatTool,
    avoidObstacles,
    setAvoidObstacles,
    setTextProps: (patch) =>
      void runSceneCommand(() =>
        setTextStyleOf({
          style: textStylePatch({}),
          wrap: patch.wrap ?? undefined,
          auto_fit: patch.auto_fit ?? undefined,
          zoom,
        }),
      ),
    formatBrushLocked,
    // 双击 = 锁定：接着用当前选中的元素当源（已经吸取过就沿用）
    lockFormatBrush: () => {
      const [only] = scene?.selection?.ids ?? [];
      if (!only) return;
      brushed.current = selectedIds ?? [];
      setFormatBrushLocked(true);
      setFormatBrush(only);
    },
    openPasteSpecial: () => void openPasteSpecial(),
    pasteSpecial: (format) => {
      setPasteSpecial(null);
      // 严格按对话框打开时探到的格式粘贴。文本与应用内图形同时存在时不能重读文字。
      const data = pasteSpecial?.content;
      if (format === "elements") void paste(data?.kind === "elements" ? data : null);
      else if (format === "image" && data?.kind === "image") void paste(data);
      else if (format === "text" && data?.kind === "text") void paste(data, "text");
    },
    saveSelectionAsSymbol: (library) => setSaveTarget(library ?? MY_LIBRARY_CATEGORY),
    newLibrary: () => void newLibrary(),
    symbolSheetOpen,
    toggleSymbolSheet: () => setSymbolSheetOpen((value) => !value),
    saveSymbol,
    removeLibrarySymbol,
    // 「背景视图」这类入口要把功能区带到某个选项卡
    selectRibbonTab: setTab,
    openLibraryDialog: () => setLibraryOpen(true),
    openFindReplace: () => setFindOpen(true),
    openSpelling: () => setSpelling(true),
    openCapture: (fromFile = false) => setCapture(pickFrame(fromFile)),
    newDocument: onNewDoc ?? (() => void session.createDoc()),
    closeDocument:
      onCloseDoc ??
      (() => {
        session.close();
        onBack();
      }),
    pageStats: () => docStats(),
    insertSymbolChar,
    openDocument: onOpenDialog ?? null,
    insertImage,
    replaceImage,
    openLayers: () => {
      setCommentsOpen(false);
      setBottomLayers(false);
      setLayersDoc(docId ?? null);
    },
    commentsOpen,
    toggleComments: () => {
      closeLayers();
      setCommentsOpen((open) => !open);
    },
    layers: scene?.page.layers ?? [],
    currentLayer: scene?.page.active_layer ?? null,
    layerAction,
    moveToLayer: (layer, ids) => {
      void layerAction({ kind: "move_elements", layer, ids }).catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : String(error)),
      );
    },
    // 自由曲线连接线：开关只改「接下来画的是不是自由曲线」，不落库
    freehandConnector,
    setFreehandConnector: setFreehandConnectorState,
    sketchRecognize,
    setSketchRecognize,
    // 连接点工具的修改（画布的加 / 删 / 拖与样式面板的「重置连接点」都走它）
    editPorts: (action) => void session.editPorts(action, zoom),
    // 导出与打印：选项浮层挂在这里，流程在 lib/export（桌面另存为 / 浏览器下载的分流也在那）
    openExport: (kind, scope = "current") => {
      if (kind === "image") {
        setImageScope(scope === "selection" ? scope : "current");
        return;
      }
      if (kind !== "pdf" || scope === "settings") {
        setBook(kind);
        return;
      }
      exportPdfFile(exportContext())
        .then(() => undefined)
        .catch((error: unknown) => setActionError(exportErrorMessage(error, (key) => t(key))));
    },
    exportImage: (
      options: ImageExportOptions,
      onProgress?: (done: number, total: number) => void,
    ) => exportImages(options, exportContext(), onProgress),
    print: () => setPrinting(session.scene?.page.id),
    rulerUnit,
    setRulerUnit,
    // 自定义放映方案随场景下发（旧场景没有这一项时按没有方案算）；按方案放映就是按它的页面下标放
    slideshows: scene?.slideshows?.filter((plan) => !plan.regions) ?? [],
    presentSlideshow: (pages) => setSlideshow({ pages }),
    // 页面装饰的两个对话框（设计 → 背景）：改动即时生效，整段算一步撤销
    openFrameTitle: () => setDecorationDialog("frame"),
    openWatermark: () => setDecorationDialog("watermark"),
    openMermaid: () => setMermaidOpen(true),
    // 插入表格：默认每列 90pt、每行 36pt，放到可视区正中；表头底色跟着当前主题
    insertTable: (rows, cols, header, at) => {
      const { width, height } = tableSize(rows, cols);
      const spot = placeAtVisibleCenter(width, height);
      void session.insertTable(
        {
          rows,
          cols,
          header,
          x: at ? at.x - width / 2 : spot.x,
          y: at ? at.y - height / 2 : spot.y,
          width,
          height,
          theme: themeId,
        },
        zoom,
      );
    },
    openQrCode: () => setQrOpen("new"),
    // 打开链接：交给系统的默认浏览器；失败走编辑器的错误横幅
    openLink: (url, actions) =>
      void (async () => {
        // 动作链先做完再跳页：不等它的话后面的动作会落到新页上，报「图层 / 组不存在」
        if (actions?.length) {
          try {
            for (const action of actions) {
              if (action.kind === "show_layer") {
                await runLayerAction(
                  { kind: "set", id: action.layer, visible: action.visible },
                  zoom,
                );
              } else {
                await session.arrange(
                  {
                    kind: action.collapsed ? "collapse_group" : "expand_group",
                    group: action.group,
                  },
                  zoom,
                );
              }
            }
            await session.loadScene(zoom);
          } catch (error) {
            setActionError(error instanceof Error ? error.message : String(error));
            return;
          }
        }
        if (!url) return;
        const target = pageTarget(url);
        if (target) {
          const to = scene?.pages.find((page) => page.id === target.page);
          if (!to) {
            setActionError(t("link.missing"));
            return;
          }
          const scale = target.zoom ? canvasZoom(Number(target.zoom) / 100) : zoom;
          const jumped =
            to.id === scene?.page.id
              ? scene
              : await session.page({ kind: "switch", index: to.index }, scale);
          if (jumped?.page.id !== target.page) return;
          if (!target.shape) {
            setZoom(scale);
            setPan({ x: 0, y: 0 });
            return;
          }
          const shape = jumped.items.find((item) => item.id === target.shape);
          if (!shape) {
            setActionError(t("link.missing"));
            return;
          }
          const picked = await session.select([shape.id], scale);
          if (picked?.page.id !== target.page) return;
          setZoom(scale);
          setPan(
            panCenteredAt(viewport.width, viewport.height, scale, picked.page, {
              x: shape.x + shape.width / 2,
              y: shape.y + shape.height / 2,
            }),
          );
          return;
        }
        if (url.startsWith("#draw?file=") || url.startsWith("#draw?folder=")) {
          setActionError(t("link.local"));
          return;
        }
        await linkOpen({ url });
      })().catch((error: unknown) =>
        setActionError(error instanceof Error ? error.message : String(error)),
      ),
    openLinkDialog: () => setLinkDialogOpen("links"),
    openLinkMapping: () => setLinkDialogOpen("mapping"),
    openAttachments: (id) => setAttachmentId(id ?? selectionFocus?.id),
    openNoteDialog: () => setNoteDialogOpen(true),
    openTooltipDialog: () => setTooltipDialogOpen(true),
    openCsvDiagram: () => setCsvOpen(true),
    cropImage: startCrop,
    navBack: () => void navTo(true),
    navForward: () => void navTo(false),
    setReadOnly: (on) => void changeReadOnly(on),
    openSmartShape: () => setSmartOpen(true),
    frameView,
    canRestoreView,
    openOutline: () => {
      if (!scene?.outline) return;
      setRailActive("outline");
      revealLeft();
    },
    transferPage: setTransferId,
    savePage: (id) => projects?.savePage(id),
    openThemeStudio: (personal) => setThemeStudio(personal ? "personal" : "gallery"),
    openColorReplacement: () => setReplacingColors(true),
    searchLibrary: (query) => {
      setSymbolSearch({ query });
      setRailActive("symbols");
      revealLeft();
    },
    editTimeline: () => {
      if (scene?.selection?.timeline) setEditTimeline(true);
    },
    openLayout: () => setLayoutOpen(true),
    textDefaults,
    setTextDefaults,
    saveStyleDefault: async (req) => {
      try {
        await styleDefaultSet(req);
        if (req.kind === "connector") {
          setFreehandConnectorState(false);
          setConnectorKindState(null);
        }
        await session.loadScene(zoom);
        return true;
      } catch (error) {
        setActionError(
          t("settings.saveFailed", {
            reason: error instanceof Error ? error.message : String(error),
          }),
        );
        return false;
      }
    },
    openFormula: () => setFormulaOpen({}),
    openPrecision: (tool, at) => setPrecision({ tool, at }),
    openFloor: () => setMapOpen("floor"),
    openMap: () => setMapOpen(true),
    verticalTextActive: tool === "text" ? drawingVertical : direction.vertical,
    toggleVerticalText: () => {
      if (!direction.enabled) return;
      if (!direction.draw) {
        void session.setTextStyle(
          textStylePatch({ writing_mode: direction.vertical ? "horizontal" : "vertical_rl" }),
          zoom,
        );
      } else {
        chooseTool(drawingVertical ? "select" : "text");
        setDrawingVertical(!drawingVertical);
      }
    },
    openTimeline: () => setTimelineOpen(true),
    shapeDataOpen: !ai.task && !chartDock && visiblePanel === "properties",
    openVertical: () => setVerticalDoc({}),
    editEmbeddedImage: requestImageEdit,
    openMaterials: (pane) => {
      if (pane === "echarts") {
        setChart({});
        return;
      }
      if (pane === "chart") {
        const previous = materialMemory.get("chart");
        materialMemory.set("chart", {
          values: previous?.values ?? "12 25 18 39 26 45",
          query: "",
          offset: 0,
          category: "",
        });
        resetMaterials((revision) => revision + 1);
        setRailActive("chart");
      } else if (pane === "timeline") {
        materialMemory.set("template", { query: "", category: "timeline", offset: 0, values: "" });
        resetMaterials((revision) => revision + 1);
        setRailActive("template");
      } else {
        setRailActive(pane);
      }
      revealLeft();
    },
    catalogState: session.catalogState,
    openZoomDialog: () => setZoomDialog(true),
    retryCatalog: () => void refreshCatalog().catch(() => undefined),
    insertTemplate: (template, at, values, timeline_count) => {
      const { x, y } = placeAtVisibleCenter(0, 0);
      void session
        .placeTemplate({ template, at: at ?? { x, y }, zoom, values, timeline_count })
        .then((result) => {
          if (!result) return;
          if (!at) pendingTemplate.current.add(result);
          rememberTemplate(template);
        });
    },
  };

  useMacMenu(
    actions,
    {
      settings: onOpenSettings,
      table: () => setMenuTable(true),
      help: showHelp,
      save: projects ? (as) => projects.save(as) : undefined,
      importFile: projects ? () => projects.pick(true) : undefined,
      closeAll: onCloseAllDocs,
      stepDocument: onStepDocument,
    },
    !!(editingId || slideshow || capture || bitmapEdit || chart || verticalDoc),
  );

  const insertShelfChart = async ({ name, data_url }: ImageContent, at?: Point) => {
    const { x, y, within } = placeAtVisibleCenter(0, 0);
    try {
      const inserted = await insertEmbeddedImage({
        name,
        data_url,
        zoom,
        x: at?.x ?? x,
        y: at?.y ?? y,
        ...(!at && within ? { within } : {}),
      });
      await session.loadScene(zoom);
      setChartPanelId(inserted.selection?.ids[0]);
      setPreferRight(true);
    } catch {
      setActionError(t("insertMenu.failed"));
    }
  };
  const saveEmbedded =
    (id?: string) =>
    async ({ name, data_url }: ImageContent) => {
      if (id) await replaceEmbeddedImage({ id, name, data_url, zoom });
      else {
        const { x, y, within } = placeAtVisibleCenter(0, 0);
        await insertEmbeddedImage({ name, data_url, x, y, zoom, ...(within ? { within } : {}) });
      }
      await session.loadScene(zoom);
    };
  /** 链接 / 注释对话框：正常视图与专注模式都要能开（画布右键菜单在两种视图里都在）。 */
  const metaDialogs = (
    <>
      {menuTable && (
        <TableInsertDialog
          open
          onClose={() => setMenuTable(false)}
          onInsert={(rows, cols, header) => {
            setMenuTable(false);
            actions.insertTable(rows, cols, header);
          }}
        />
      )}
      {zoomDialog && (
        <ZoomDialog zoom={viewZoom} apply={changeZoom} close={() => setZoomDialog(false)} />
      )}
      {bitmapEdit && scene && sceneItem(scene.items, bitmapEdit.id)?.href === bitmapEdit.href && (
        <CaptureDialog
          frame={bitmapEdit.frame}
          close={closeBitmap}
          applyEdit={saveEmbedded(bitmapEdit.id)}
        />
      )}
      {chart && (
        <EChartForm
          initialSetting={chart.setting}
          initial={chart.spec}
          editing={!!chart.id}
          close={() => setChart(undefined)}
          save={saveEmbedded(chart.id)}
        />
      )}
      {verticalDoc && (
        <VerticalDialog
          initial={verticalDoc.spec}
          close={() => setVerticalDoc(undefined)}
          save={saveEmbedded(verticalDoc.id)}
        />
      )}
      {linkDialogOpen && (
        <LinkDialog
          initial={selectionFocus?.link ?? null}
          entries={selectionFocus?.links}
          actions={selectionFocus?.link_actions}
          activation={selectionFocus?.link_click}
          mapping={linkDialogOpen === "mapping"}
          onApply={applyLink}
          onClose={() => setLinkDialogOpen(false)}
        />
      )}
      {attachmentId && (
        <AttachmentDialog
          initial={scene?.items.find((item) => item.id === attachmentId)?.attachments}
          onClose={() => setAttachmentId(undefined)}
          onApply={async (files) => {
            await elementAttachmentsSet({ id: attachmentId, files, zoom });
            await session.loadScene(zoom);
          }}
        />
      )}
      {noteDialogOpen && (
        <NoteDialog
          initial={selectionFocus?.note ?? null}
          content={selectionFocus?.note_content}
          onApply={applyNote}
          onClose={() => setNoteDialogOpen(false)}
        />
      )}
      {csvOpen && <CsvDiagramDialog onClose={() => setCsvOpen(false)} insert={insertMermaid} />}
      {tooltipDialogOpen && (
        <TooltipDialog
          initial={selectionFocus?.tooltip ?? null}
          onApply={applyTooltip}
          onClose={() => setTooltipDialogOpen(false)}
        />
      )}
    </>
  );

  /** 画布与页面导航器：正常视图与专注模式共用（导航器浮在画布右下角、状态栏上方）。 */
  // 删除 / 剪切之后的「已删除 N 个元素 · 撤销」提示条：随撤销栈顶算，历史一变就收
  const undoHint = useMemo(() => undoHintOf(scene?.history?.undo), [scene?.history]);
  /**
   * 提示条上的「撤销」：撤的是提示条对应的那一步——把它记下的栈顶（深度 / 种类 / 数量）交给引擎核对，
   * 对不上（慢命令在途、栈顶已经是新的一步）引擎不动文档、只回最新场景，提示条随之收起或换成新的那一步。
   */
  const undoHinted = (hint: UndoHint) => {
    if (hint.key !== undoHint?.key) return;
    void session.undoHinted(
      { depth: hint.depth, kind: hint.kind as HistoryTop["kind"], count: hint.count },
      zoom,
    );
  };
  // 油漆桶的填充色：上次用过的填充，没用过取当前主题的第一个填充色。
  // 上次要是「无填充」就不能拿它当颜色（引擎不收空色，这一下会静默失效、重启也照旧）：退回主题的填充色
  const bucketFillColor = (() => {
    const scheme = activeScheme(themeSummary, themeScheme);
    const remembered = lastUsedOrTheme(lastUsed, scheme?.fills ?? [], scheme?.line ?? "");
    return remembered.fill.kind !== "none" && remembered.fill.color
      ? remembered.fill.color
      : (scheme?.fills[0] ?? scheme?.line ?? "");
  })();
  const stage = !scene ? (
    <div className="flex min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-canvas-workspace text-sm text-muted-foreground">
      {session.error ? (
        <>
          <span>{t("documentReady.failed")}</span>
          <Button variant="outline" onClick={actions.newDocument}>
            {t("start.new")}
          </Button>
        </>
      ) : (
        <span role="status" aria-busy="true">
          {t("documentReady.waiting")}
        </span>
      )}
    </div>
  ) : (
    <div className="relative flex min-h-0 min-w-0 flex-1">
      <CanvasStage
        onSurfaceStatus={setSurface}
        zoom={zoom}
        pan={pan}
        onPanChange={setPan}
        onZoomAt={zoomAt}
        onViewportChange={setViewport}
        editingId={editingId}
        onEditingChange={endEditing}
        editPrefill={editPrefill?.id === editingId ? editPrefill.char : null}
        cropId={cropActive}
        session={session}
        tool={tool}
        onToolChange={setTool}
        freehandConnector={freehandConnector}
        view={view}
        onResumeFlow={flowPaused ? () => setFlowPaused(false) : undefined}
        onOpenSettings={onOpenSettings}
        rulerUnit={rulerUnit}
        onRulerUnitChange={setRulerUnit}
        onManageGuides={() => setGuidePage(scene.page.id)}
        onSymbolDrop={(payload, point, onto) => {
          // `包/符号` 是符号包里的符号（形状给替身矩形）；其余是内置形状
          const shape = splitSymbolId(payload.symbol).shape;
          insertSymbolAt(shape, payload.stencil, point.x, point.y, onto);
        }}
        drawTool={drawTool}
        connectorKind={connectorKind}
        avoidObstacles={avoidObstacles}
        repeatTool={repeatTool}
        nestedPick={nestedPick}
        springMove={springMove}
        formatBrush={formatBrush}
        bucketFillColor={bucketFillColor}
      />
      {scene?.drill && (
        <div
          data-drill-breadcrumb=""
          className="absolute left-3 top-3 z-30 flex items-center gap-2 rounded-md border border-border bg-background px-2 py-1 text-xs"
        >
          <span>{t("menu.drillInside")}</span>
          <Button size="sm" variant="outline" onClick={() => void changeDrill(null)}>
            {t("menu.exitGroup")}
          </Button>
        </div>
      )}
      {themePreview && themePreviewPage?.key === themePreviewKey && (
        <div
          data-theme-preview=""
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center bg-canvas-workspace p-6"
        >
          <PreviewPaper page={themePreviewPage.page} />
        </div>
      )}
      <CanvasQuickTools
        inactive={
          !!(
            editingId ||
            slideshow ||
            capture ||
            !scene ||
            scene.gesture_token ||
            session.inGesture()
          )
        }
        item={selectionCount === 1 ? (selectionFocus ?? undefined) : undefined}
      />
      <UndoHintBar hint={undoHint} onUndo={undoHinted} />
      {scene.read_only && (
        <div className="pointer-events-none absolute inset-x-0 top-2 z-30 flex justify-center">
          <div
            role="status"
            data-read-only-bar=""
            className="pointer-events-auto flex items-center gap-3 rounded-md border border-border bg-background px-3 py-1.5 text-xs text-foreground shadow-lg"
          >
            <span>{t("readOnly.banner")}</span>
            <Button size="sm" variant="ghost" onClick={() => void changeReadOnly(false)}>
              {t("readOnly.exit")}
            </Button>
          </div>
        </div>
      )}
      {pageNav && scene && viewport.width > 0 && viewport.height > 0 && (
        <PageNavigator
          viewport={viewport}
          zoom={zoom}
          page={pageSize}
          pan={pan}
          items={scene.items}
          decorations={scene.page.decorations ?? []}
          backgroundImage={scene.page.background_image}
          onPanChange={setPan}
        />
      )}
    </div>
  );

  const printDialog = printing && scene && (
    <PrintDialog
      current={scene.page}
      selection={scene.selection?.ids}
      onClose={() => setPrinting(undefined)}
    />
  );

  // 专注模式：画布和浮动工具（页面导航器照常可用），Esc 或 ⌃⌘F 退出；功能区、左右栏、面板、状态栏都不画
  if (focusMode) {
    return (
      <EditorActionsContext.Provider value={actions}>
        <div
          className="relative flex min-h-0 flex-1 flex-col"
          data-view="editor"
          data-focus-mode=""
        >
          {stage}
          {scene && !slideshow && <FocusOverlays hidden={!!editingId || !!scene.gesture_token} />}
          {printDialog}
          <LibraryDialog open={libraryOpen} onClose={closeLibrary} />
          {metaDialogs}
          {slideshow && <Slideshow {...slideshow} onClose={() => setSlideshow(null)} />}
          {session.error && <ErrorBanner message={session.error} onClose={session.clearError} />}
          {repairBanner}
        </div>
      </EditorActionsContext.Provider>
    );
  }

  return (
    <EditorActionsContext.Provider value={actions}>
      <div className="relative flex min-h-0 flex-1 flex-col" data-view="editor">
        <HelpDialogContext.Provider value={{ dialog: helpDialog, show: showHelp }}>
          <Ribbon
            activeTab={tab}
            onTabChange={setTab}
            onBack={onBack}
            canUndo={scene?.doc.can_undo ?? false}
            canRedo={scene?.doc.can_redo ?? false}
            onUndo={() => void session.undo(zoom)}
            onRedo={() => void session.redo(zoom)}
            onOpenSettings={onOpenSettings}
            history={scene?.history ?? null}
            onUndoTo={(steps) => void session.undoTo(steps, zoom)}
            onRedoTo={(steps) => void session.redoTo(steps, zoom)}
          />
        </HelpDialogContext.Provider>
        <div className="flex min-h-0 flex-1">
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex min-h-0 flex-1">
              <LeftRail
                visible={rails.left}
                onManage={() => setManageRail({ side: "left" })}
                active={railActive}
                outline={!!scene?.outline}
                collapsed={!visibleSidebar}
                onSelect={(id) => {
                  setRailActive(id);
                  revealLeft();
                }}
                onToggleCollapse={() => (visibleSidebar ? setSidebarOpen(false) : revealLeft())}
                onOpenSettings={onOpenSettings}
              />
              {visibleSidebar &&
                (railActive === "outline" ? (
                  scene && (
                    <OutlinePane
                      scene={scene}
                      session={session}
                      zoom={zoom}
                      reveal={revealElement}
                      edit={(id) => editOutlineItem(id, scene)}
                      add={async (id) => {
                        const next = await session.quickAdd(
                          id,
                          1,
                          "rounded_rectangle",
                          zoom,
                          "child",
                        );
                        const child = next?.selection?.ids[0];
                        if (child && child !== id) editOutlineItem(child, next);
                      }}
                    />
                  )
                ) : railActive === "text" ? (
                  <TextPane
                    memory={textMemory}
                    insertLayout={async (shape, rule, point) => {
                      const { x, y } = point ?? placeAtVisibleCenter(0, 0);
                      if (!scene) return;
                      if (scene.selection) {
                        const epoch = imageEpoch.current;
                        const cleared = await session.select([], zoom);
                        if (
                          !cleared ||
                          cleared.selection ||
                          cleared.page.id !== scene.page.id ||
                          epoch !== imageEpoch.current
                        )
                          return;
                      }
                      await session.arrange(
                        {
                          kind: "smart_insert",
                          at: { x, y },
                          rule,
                          repeated_symbol: { shape, stencil: null },
                          main_symbol: null,
                        },
                        zoom,
                      );
                    }}
                  />
                ) : railActive === "symbols" ? (
                  <LibraryPane
                    memory={symbolMemory}
                    catalogState={session.catalogState}
                    search={symbolSearch}
                    onSearchHandled={() => setSymbolSearch(null)}
                    onStructure={(role) => {
                      const { x, y } = placeAtVisibleCenter(0, 0);
                      void session.arrange(
                        { kind: "structure", action: { kind: "symbol", role, at: { x, y } } },
                        zoom,
                      );
                    }}
                    onChart={(kind) => setChart({ spec: sampleChart(kind) })}
                    onOpenDialog={() => setLibraryOpen(true)}
                    naming={naming}
                    onNaming={setNaming}
                    refresh={refreshCatalog}
                    onScratchPut={(id, at) => {
                      void (async () => {
                        try {
                          await scratchPut({ id, x: at.x, y: at.y, zoom });
                        } catch (error) {
                          setActionError(error instanceof Error ? error.message : String(error));
                        }
                        await session.loadScene(zoom);
                      })();
                    }}
                  />
                ) : (
                  <MaterialPane
                    key={railActive + materialRevision}
                    pane={railActive}
                    memory={materialMemory}
                    onChart={insertShelfChart}
                  />
                ))}
              <StructureProvider scene={scene}>
                <ToolbarViewport.Provider value={{ origin: placement.origin, zoom }}>
                  <div
                    data-editor-stage=""
                    data-dock-bottom={dockBelow || undefined}
                    className="relative flex min-w-0 flex-1 flex-col"
                  >
                    {stage}
                    {tool === "laneDivider" && (
                      <div
                        role="status"
                        className="pointer-events-none select-none absolute inset-x-1 top-7 z-10 mx-auto w-fit rounded-md border bg-background px-3 py-2 text-xs"
                      >
                        {t("diagram.dividerPick")}
                      </div>
                    )}
                    {caps.allLocked ? (
                      view.actionButton &&
                      !scene?.gesture_token &&
                      !editingId &&
                      tool === "select" && (
                        <LockedSelectionToolbar
                          bar={selectionBar}
                          updateBar={setSelectionBar}
                          dockBelow={dockBelow}
                        />
                      )
                    ) : (
                      <>
                        {scene &&
                          selectionCount > 1 &&
                          !scene.gesture_token &&
                          !editingId &&
                          !selectionFocus?.table_cell &&
                          !scene.selection?.timeline &&
                          !scene.selection?.smart?.rule &&
                          tool === "select" && (
                            <SelectionFilter
                              bar={selectionBar}
                              updateBar={setSelectionBar}
                              dockBelow={dockBelow}
                              scene={scene}
                              edit={setEditingId}
                              subtract={(kind) =>
                                void runSceneCommand(() =>
                                  selectByKind({
                                    kinds: [kind],
                                    subtract: true,
                                    nested: nestedPick,
                                    zoom,
                                  }),
                                )
                              }
                            />
                          )}
                        {scene &&
                          selectionCount === 1 &&
                          selectionFocus &&
                          (selectionFocus.kind === "text" ||
                            (!workspace &&
                              (selectionFocus.kind === "shape" ||
                                selectionFocus.kind === "connector"))) &&
                          !selectionFocus.floor &&
                          !selectionFocus.table_cell &&
                          !scene.selection?.timeline &&
                          !scene.selection?.smart?.rule &&
                          !scene.gesture_token &&
                          !editingId &&
                          view.actionButton &&
                          tool === "select" && (
                            <FormatToolbar
                              key={selectionFocus.id}
                              item={selectionFocus}
                              bar={selectionBar}
                              updateBar={setSelectionBar}
                              dockBelow={dockBelow}
                            />
                          )}
                        {scene &&
                          selectionCount === 1 &&
                          selectionFocus?.floor &&
                          !scene.gesture_token &&
                          !editingId &&
                          view.actionButton &&
                          tool === "select" && (
                            <div
                              role="toolbar"
                              aria-label={t(
                                selectionFocus.floor.wall_only
                                  ? "floorPlan.editWall"
                                  : "floorPlan.edit",
                              )}
                              className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit rounded-md border bg-background p-1"
                            >
                              <Button size="sm" variant="ghost" onClick={() => setMapOpen("floor")}>
                                {t(
                                  selectionFocus.floor.wall_only
                                    ? "floorPlan.editWall"
                                    : "floorPlan.edit",
                                )}
                              </Button>
                            </div>
                          )}
                        {scene?.selection?.smart?.rule &&
                          !editingId &&
                          view.actionButton &&
                          tool === "select" && <SmartShapeTools />}
                        {scene &&
                          selectionFocus?.table_cell &&
                          selectionFocus.group_id &&
                          !editingId &&
                          tool === "select" && (
                            <TableTools
                              key={selectionFocus.group_id}
                              group={selectionFocus.group_id}
                              scene={scene}
                              select={(ids) => session.select(ids, zoom, true)}
                              edit={(action) =>
                                session.arrange(
                                  { kind: "table", group: selectionFocus.group_id!, action },
                                  zoom,
                                )
                              }
                            />
                          )}
                        {scene?.selection?.timeline &&
                          !scene.gesture_token &&
                          !editingId &&
                          tool === "select" && (
                            <div
                              role="toolbar"
                              aria-label={t("timeline.edit")}
                              className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center gap-1 rounded-md border bg-background p-1 text-xs"
                            >
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setEditTimeline(true)}
                              >
                                {t("timeline.edit")}
                              </Button>
                              {selectionCount === 1 &&
                                selectionFocus?.timeline_field &&
                                !selectionFocus.locked &&
                                selectionFocus.timeline_field.role !== "axis" &&
                                scene.selection.timeline.rows.length >= 2 && (
                                  <TimelineEvents
                                    count={selectionFocus.timeline_field.count}
                                    index={selectionFocus.timeline_field.index}
                                  />
                                )}
                              {scene.selection.structure?.reverse_timeline && <TimelineDirection />}
                              {selectionCount === 1 &&
                                selectionFocus?.timeline_field?.role === "photo" &&
                                !selectionFocus.locked && (
                                  <PhotoMenu
                                    key={selectionFocus.id}
                                    item={selectionFocus}
                                    arrange={(action) => session.arrange(action, zoom)}
                                  />
                                )}
                              {selectionFocus?.timeline_field?.role === "icon" &&
                                selectionFocus.shape && (
                                  <span className="px-1 text-muted-foreground">
                                    {t("shape." + selectionFocus.shape)}
                                  </span>
                                )}
                              {selectionCount === 1 &&
                                selectionFocus?.timeline_field?.role === "icon" &&
                                !selectionFocus.group_id &&
                                !selectionFocus.locked &&
                                !selectionFocus.protection?.style && (
                                  <TimelineIconMenu item={selectionFocus} />
                                )}
                            </div>
                          )}
                        {selectionCount === 1 &&
                          selectionFocus &&
                          !scene?.selection?.smart?.rule &&
                          !scene?.gesture_token &&
                          !scene?.selection?.timeline &&
                          !selectionFocus.table_cell &&
                          !editingId &&
                          workspace &&
                          tool === "select" && (
                            <DiagramTools
                              key={selectionFocus.id}
                              dockBelow={dockBelow}
                              toolbar={
                                view.actionButton && !selectionFocus.floor
                                  ? { bar: selectionBar, updateBar: setSelectionBar, dockBelow }
                                  : undefined
                              }
                              chart={(spec) => setChart({ spec })}
                              item={selectionFocus}
                              select={(ids) => void session.select(ids, zoom)}
                              arrange={(action) => session.arrange(action, zoom)}
                              branch={(action) => void addBranch(selectionFocus.id, action)}
                              add={(shape) =>
                                void session.quickAdd(selectionFocus.id, 1, shape, zoom)
                              }
                              edit={() => setEditingId(selectionFocus.id)}
                            />
                          )}
                        {scene &&
                          batchImages.length > 1 &&
                          !scene.gesture_token &&
                          !editingId &&
                          tool === "select" &&
                          view.actionButton && (
                            <ImageBatch
                              key={scene.page.id + selectionKey}
                              items={batchImages}
                              zoom={zoom}
                              scene={scene}
                              refresh={() => session.loadScene(zoom)}
                            />
                          )}
                        {ocrImage &&
                          selectionFocus &&
                          !selectedChart &&
                          !selectionFocus.protection?.style &&
                          !selectionFocus.protection?.select &&
                          !bitmapEdit &&
                          !verticalDoc &&
                          !formulaOpen &&
                          !scene?.gesture_token &&
                          tool === "select" &&
                          view.actionButton && (
                            <div
                              role="toolbar"
                              aria-label={t("image.section")}
                              className="absolute inset-x-1 top-7 z-10 mx-auto flex w-fit max-w-full flex-wrap items-center justify-center gap-1 rounded-md border bg-background p-1"
                            >
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => requestImageEdit(selectionFocus.id, ocrImage)}
                              >
                                {t("image.edit")}
                              </Button>
                              <span className="h-4 border-l" />
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => replaceImage(selectionFocus.id)}
                              >
                                {t("image.replace")}
                              </Button>
                              <Button
                                size="sm"
                                variant="ghost"
                                disabled={!selectedAsset}
                                onClick={() => {
                                  if (selectedAsset)
                                    void saveOriginalImage(selectedAsset, exportContext()).catch(
                                      (error: unknown) =>
                                        setActionError(exportErrorMessage(error, (key) => t(key))),
                                    );
                                }}
                              >
                                {t("image.downloadOriginal")}
                              </Button>
                            </div>
                          )}
                        {selectedChart &&
                          selectionFocus &&
                          !scene?.gesture_token &&
                          !editingId &&
                          tool === "select" &&
                          !chart &&
                          !selectionFocus.protection?.select &&
                          !selectionFocus.protection?.style && (
                            <ChartVariantTools
                              key={selectionFocus.id}
                              spec={selectedChart}
                              open={(spec, setting) =>
                                setChart({ id: selectionFocus.id, spec, setting })
                              }
                            />
                          )}
                      </>
                    )}
                    {symbolSheetOpen && scene && (
                      <SymbolData
                        items={scene.items}
                        key={scene.page.id + selectionFocus?.id}
                        item={
                          scene.selection?.ids.length === 1 && selectionFocus?.kind === "shape"
                            ? selectionFocus
                            : undefined
                        }
                        page={scene.page.id}
                        close={() => setSymbolSheetOpen(false)}
                        refresh={() => session.loadScene(zoom)}
                      />
                    )}
                  </div>
                </ToolbarViewport.Provider>
              </StructureProvider>
              {ai.task ? (
                <AiWorkspace key={ai.task} zoom={zoom} selectedImage={ocrImage} />
              ) : (
                <RightRail
                  chart={editableChart ? { active: chartDock, toggle: toggleChartDock } : undefined}
                  active={visiblePanel}
                  resume={lastPanel}
                  onSelect={changePanel}
                  visible={rails.right}
                  onManage={() => setManageRail({ side: "right" })}
                  onVersions={projects ? () => projects.manage(false) : undefined}
                />
              )}
              {commentsOpen && docId && (
                <div data-comments className="relative w-0 shrink-0">
                  <CommentsPanel key={docId} docId={docId} close={() => setCommentsOpen(false)} />
                </div>
              )}
              {layersOpen && !bottomLayers && (
                // 零宽的定位锚点：图层浮窗贴着画布右上角（让开标尺与滚动条）、压在画布内容之上；
                // 非模态，画布照常可以点。`data-layers-dialog` 让编辑器的按键处理认得出「这一下
                // 按在浮窗里」（Esc 关浮窗，不连画布的取消选择一起触发）
                <div data-layers-dialog className="relative w-0 shrink-0">
                  <LayersDialog
                    className="right-6 top-8 w-72"
                    readOnly={scene?.read_only === true}
                    onClose={closeLayers}
                  />
                </div>
              )}
            </div>
            {pagePreview && scene && (
              <PagePreviewStrip
                scene={scene}
                close={() => setPagePreview(false)}
                choose={(index) => void session.page({ kind: "switch", index }, zoom)}
              />
            )}
          </div>
          {!ai.task && chartDock && editableChart && selectedChart && (
            <ChartDataPanel
              key={editableChart.id + ":" + editableChart.href}
              spec={selectedChart}
              close={toggleChartDock}
              save={saveEmbedded(editableChart.id)}
            />
          )}
          {!ai.task && !chartDock && visiblePanel && (
            <aside
              data-editor-panel={panel}
              className={cn(
                "flex shrink-0 flex-col border-l border-border bg-background",
                panel === "guide"
                  ? "w-guide-panel"
                  : panel === "properties"
                    ? "w-right-panel"
                    : "w-style-panel",
              )}
            >
              {panel === "properties" && scene ? (
                <ShapeDataPanel
                  scene={scene}
                  apply={(action) => session.arrange(action, zoom)}
                  page={(action) => session.page(action, zoom)}
                  item={selectionCount === 1 ? selectionFocus : null}
                  key={selectionCount === 1 ? selectionFocus?.id : scene.page.id}
                  commit={async (id, fields) => {
                    await shapeDataSet({ id, fields, zoom });
                    await session.loadScene(zoom);
                  }}
                />
              ) : panel === "slides" && scene ? (
                <SlidesPanel
                  scene={scene}
                  zoom={zoom}
                  save={session.saveSlideshow}
                  remove={session.removeSlideshow}
                  play={setSlideshow}
                  applySteps={(steps) => session.page({ kind: "set_steps", steps }, zoom)}
                />
              ) : panel === "guide" ? (
                <GuidePanel insertChart={(spec) => setChart({ spec })} />
              ) : (
                <StylePanel tab={styleTab} onTabChange={setStyleTab}>
                  {scene && selectionCount === 0 && <PageInspector />}
                </StylePanel>
              )}
            </aside>
          )}
        </div>
        <StatusBar
          layersOpen={layersOpen && bottomLayers}
          onCloseLayers={closeLayers}
          onToggleLayers={() => {
            if (layersOpen) closeLayers();
            else {
              setCommentsOpen(false);
              setBottomLayers(true);
              setLayersDoc(docId ?? null);
            }
          }}
          surface={surface}
          zoom={viewZoom}
          onZoomChange={changeZoom}
          // 形状数不含连接线：数的是图形与文本框
          shapeCount={scene ? sceneShapeCount(scene.items) : 0}
          shapeNumber={
            scene?.selection?.ids.length === 1 ? selectionFocus?.shape_number : undefined
          }
          pages={pages}
          sections={scene?.sections ?? []}
          activePage={activePage}
          onPageAdd={() => void session.page({ kind: "add" }, zoom)}
          onPageSwitch={(index) => void session.page({ kind: "switch", index }, zoom)}
          onPageRename={(index, name) => void session.page({ kind: "rename", index, name }, zoom)}
          onPageDelete={(index) => actions.page({ kind: "delete", index })}
          onPageMove={(index, to) => void session.page({ kind: "move", index, to }, zoom)}
          onPageMoveToSection={(index, to, section) =>
            void session.page(
              {
                kind: "move_to_section",
                index,
                to,
                ...(section === null ? {} : { section }),
              },
              zoom,
            )
          }
          onSectionNew={(index) => setSectionDialog({ kind: "new", index })}
          onSectionMove={(index) => {
            const current = scene?.pages[index]?.section_id ?? null;
            setSectionDialog({ kind: "move", index, current });
          }}
          onSectionRename={(section) => {
            const target = scene?.sections.find((entry) => entry.id === section);
            if (target) setSectionDialog({ kind: "rename", section, name: target.name });
          }}
          onFitPage={fitPage}
          onFitWidth={fitWidth}
          onPresent={() => present("current")}
          focusMode={focusMode}
          onFocusModeChange={setFocusMode}
          pageNav={pageNav}
          onPageNavChange={setPageNav}
        />
        {sectionDialog && (
          <SectionDialog
            state={sectionDialog}
            sections={scene?.sections ?? []}
            onClose={() => setSectionDialog(null)}
            onSubmit={(action) => {
              setSectionDialog(null);
              void session.page(action, zoom);
            }}
          />
        )}
        <LibraryDialog open={libraryOpen} onClose={closeLibrary} />
        {metaDialogs}
        {saveTarget && (
          <SaveSymbolDialog
            existingNames={(
              symbols.find((group) => group.category === saveTarget)?.symbols ?? []
            ).map((symbol) => symbol.name)}
            onSave={saveSymbol}
            onClose={() => setSaveTarget(null)}
          />
        )}
        {capture && <CaptureDialog frame={capture} close={closeCapture} />}
        {spelling && <SpellDialog replace={replaceText} close={() => setSpelling(false)} />}
        <FindReplaceDialog
          open={findOpen}
          activePage={activePage}
          onClose={closeFind}
          find={textFind}
          replace={replaceText}
          goTo={goToHit}
        />
        {smartOpen && scene && (!scene.selection || scene.selection.smart) && (
          <SmartShapeDialog
            info={scene.selection?.smart ?? null}
            center={placeAtVisibleCenter(0, 0)}
            close={() => setSmartOpen(false)}
          />
        )}
        {manageRail && (
          <RailDialog
            {...manageRail}
            rails={rails}
            close={() => setManageRail(undefined)}
            apply={(next) => {
              saveRails(next);
              setRails(next);
              if (
                manageRail.side === "left" &&
                next.left &&
                railActive !== "outline" &&
                !next.left.includes(railActive)
              ) {
                setRailActive(next.left[0]);
              }
              if (
                manageRail.side === "right" &&
                next.right &&
                panel &&
                !next.right.includes(panel)
              ) {
                changePanel(null);
              }
              setManageRail(undefined);
            }}
          />
        )}
        {replacingColors && scene && (
          <ReplaceColorsDialog
            key={scene.page.id}
            scene={scene}
            close={() => setReplacingColors(false)}
          />
        )}
        {deletingPage && scene && (
          <Modal
            title={t("status.deletePage")}
            onClose={() => setDeletePageId(undefined)}
            className="w-96 max-w-full"
          >
            <p className="break-words px-5 py-3 text-sm">
              {t("transfer.deleteConfirm", { name: deletingPage.name })}
            </p>
            <div className="flex justify-end gap-2 p-4">
              <Button variant="outline" autoFocus onClick={() => setDeletePageId(undefined)}>
                {t("common.cancel")}
              </Button>
              <Button
                variant="destructive"
                disabled={scene.pages.length <= 1}
                onClick={() => {
                  setDeletePageId(undefined);
                  void session.page({ kind: "delete", index: deletingPage.index }, zoom);
                }}
              >
                {t("menu.page.delete")}
              </Button>
            </div>
          </Modal>
        )}
        {transferId && scene && (
          <TransferDialog
            key={transferId}
            scene={scene}
            first={transferId}
            docs={session.docs}
            close={() => setTransferId(undefined)}
            submit={async (action) => {
              if (!(await session.page(action, zoom))) return false;
              await session.refreshDocs();
              return true;
            }}
          />
        )}
        {themeStudio && scene && themes.length > 0 && (
          <ThemeStudio
            personal={themeStudio === "personal"}
            key={scene.page.id}
            scene={scene}
            close={() => setThemeStudio(false)}
          />
        )}
        {layoutOpen && <LayoutDialog close={() => setLayoutOpen(false)} />}
        {vectorOpen && <VectorTextDialog close={() => setVectorOpen(false)} />}
        {formulaOpen && (
          <FormulaDialog
            initial={formulaOpen.spec}
            save={saveEmbedded(formulaOpen.id)}
            close={() => setFormulaOpen(undefined)}
          />
        )}
        {precision && scene && (
          <PrecisionDialog
            tool={precision.tool}
            center={precision.at ?? placeAtVisibleCenter(0, 0)}
            close={() => setPrecision(undefined)}
            apply={async (action) => {
              const updated = await session.arrange(action, zoom);
              if (updated) {
                if (repeatTool) {
                  setDrawToolState(precision.tool);
                  setTool("draw");
                } else setTool("select");
              }
              return !!updated;
            }}
          />
        )}
        {mapOpen === "floor" && scene && (
          <FloorDialog
            item={selectionCount === 1 ? (selectionFocus ?? undefined) : undefined}
            center={placeAtVisibleCenter(0, 0)}
            pageScale={scene.page.setup?.scale ?? 1}
            close={() => setMapOpen(false)}
            apply={async (action) => !!(await session.arrange(action, zoom))}
          />
        )}
        {mapOpen === "data" && scene && (
          <DataMapDialog
            selected={caps.items}
            center={placeAtVisibleCenter(0, 0)}
            close={() => setMapOpen(false)}
            apply={async (data) => !!(await session.arrange({ kind: "data_map", data }, zoom))}
          />
        )}
        {mapOpen === true && (
          <MapDialog
            close={() => setMapOpen(false)}
            onData={() => setMapOpen("data")}
            editing={!!caps.items[0]?.map_part && !!caps.items[0].group_id}
            onInsert={async ({ id, width, height }) => {
              const spot = placeAtVisibleCenter(width, height);
              return !!(await insert(
                spot.x,
                spot.y,
                width,
                height,
                "rectangle",
                zoom,
                spot.within,
                "natural_earth/" + id,
              ));
            }}
          />
        )}
        {editTimeline && scene?.selection?.timeline && (
          <TimelineEditor
            key={scene.selection.timeline.series}
            data={scene.selection.timeline}
            role={selectionFocus?.timeline_field?.role}
            apply={async (data) => !!(await session.arrange({ kind: "timeline", data }, zoom))}
            close={() => setEditTimeline(false)}
          />
        )}
        {timelineOpen && <TimelineDialog close={() => setTimelineOpen(false)} />}
        <MermaidDialog
          open={mermaidOpen}
          source={scene?.selection?.mermaid_source}
          onClose={() => setMermaidOpen(false)}
          parse={mermaidParse}
          insert={insertMermaid}
        />
        {scene && guidePage === scene.page.id && (
          <GuideDialog
            page={scene.page}
            unit={rulerUnit}
            close={() => setGuidePage(null)}
            apply={(action) => {
              if (action.kind === "edit_guide" && action.to !== null) setView({ guides: true });
              actions.page(action);
              setGuidePage(null);
            }}
          />
        )}
        {selectByKindOpen && (
          <SelectByKindDialog
            layers={actions.layers}
            onManageGuides={() => {
              setSelectByKindOpen(false);
              setGuidePage(scene?.page.id ?? null);
            }}
            onConfirm={(kinds, layers) => {
              setSelectByKindOpen(false);
              actions.selectByKind(kinds, layers);
            }}
            onClose={() => setSelectByKindOpen(false)}
          />
        )}
        {pasteSpecial && (
          <PasteSpecialDialog
            state={pasteSpecial}
            onConfirm={actions.pasteSpecial}
            onClose={() => setPasteSpecial(null)}
          />
        )}
        {qrOpen && (
          <QrCodeDialog
            encode={qrcodeEncode}
            initial={qrOpen === "new" ? undefined : qrOpen.spec}
            insert={
              qrOpen === "new"
                ? insertQrCode
                : (data_url) => saveEmbedded(qrOpen.id)({ name: "qrcode.svg", data_url })
            }
            onClose={() => setQrOpen(undefined)}
          />
        )}
        {flowSettings && <FlowSettingsDialog onClose={() => setFlowSettings(false)} />}
        {gridSetup && <GridSetupDialog onClose={() => setGridSetup(false)} />}
        {customSlideshow && (
          <CustomSlideshow
            pages={pages}
            plans={actions.slideshows}
            onSave={(plan) =>
              session.saveSlideshow({
                id: plan.id ?? undefined,
                name: plan.name,
                pages: plan.pages,
                zoom,
              })
            }
            onRemove={(id) => session.removeSlideshow({ id, zoom })}
            onStart={(list) => {
              setCustomSlideshow(false);
              setSlideshow({ pages: list });
            }}
            onClose={() => setCustomSlideshow(false)}
          />
        )}
        {decorationDialog === "frame" && scene && (
          <FrameTitleDialog
            frame={scene.page.frame ?? null}
            pageName={scene.page.name}
            // 同一次打开的调整带同一个会话标识：引擎把它们并成一步撤销
            onApply={(frame, sessionId) =>
              session
                .page({ kind: "set_frame", frame, session: sessionId }, zoom)
                .then(() => undefined)
            }
            onCancelStep={() => session.undo(zoom).then(() => undefined)}
            onClose={() => setDecorationDialog(null)}
          />
        )}
        {decorationDialog === "watermark" && scene && (
          <WatermarkDialog
            watermark={scene.page.watermark ?? null}
            defaultText={t("ribbon.watermarkMenu.presets.draft")}
            onApply={(watermark, sessionId) =>
              session
                .page({ kind: "set_watermark", watermark, session: sessionId }, zoom)
                .then(() => undefined)
            }
            onCancelStep={() => session.undo(zoom).then(() => undefined)}
            onClose={() => setDecorationDialog(null)}
          />
        )}
        {slideshow && <Slideshow {...slideshow} onClose={() => setSlideshow(null)} />}
        {book && scene && (
          <BookDialog
            key={book}
            kind={book}
            pages={scene.pages}
            context={exportContext()}
            selection={scene.selection?.ids}
            gridFor={exportGrid}
            onSwitch={switchExport}
            onClose={() => setBook(null)}
          />
        )}
        {imageScope && (
          <ExportImageDialog
            initialScope={imageScope}
            gridFor={exportGrid}
            onSwitch={switchExport}
            pageCount={scene?.doc.page_count ?? 1}
            pages={scene?.pages}
            currentPage={scene?.page.index}
            selection={scene?.selection?.ids}
            onExport={(options, onProgress) => actions.exportImage(options, onProgress)}
            onClose={() => setImageScope(null)}
          />
        )}
        {printDialog}
        {session.error && <ErrorBanner message={session.error} onClose={session.clearError} />}
        {repairBanner}
        {!session.error && actionError && (
          <ErrorBanner message={actionError} onClose={() => setActionError(null)} />
        )}
      </div>
    </EditorActionsContext.Provider>
  );
}
