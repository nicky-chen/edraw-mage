import { useCallback, useEffect, useRef, useState } from "react";

import { Ribbon } from "@/ribbon/Ribbon";
import { ENTRY_TAB_IDS, type RibbonTabId } from "@/ribbon/RibbonTabs";
import { LibraryDialog } from "@/library/LibraryDialog";
import { LibraryPane } from "@/library/LibraryPane";
import { RightRail, type PanelId } from "@/panels/RightRail";
import { GuidePanel, StylePanel } from "@/panels/panels";

import { EditorActionsContext, type EditorActions, type Tool } from "@/lib/editorActions";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SymbolCategory } from "@/lib/types/bindings/SymbolCategory";

import { CanvasStage } from "./CanvasStage";
import { ErrorBanner } from "./ErrorBanner";
import { PAGE, fitZoom, insertArea } from "./layout";
import { LeftRail, type RailItemId } from "./LeftRail";
import { StatusBar } from "./StatusBar";
import type { EditorSession } from "./useEditorSession";

export interface EditorViewProps {
  /** 文档会话（场景状态与全部编辑命令）。 */
  session: EditorSession;
  /** 返回首页（文档保持打开）。 */
  onBack: () => void;
  /** 打开「选项」设置对话框。 */
  onOpenSettings: () => void;
}

/** 方向键微调一步的距离（pt）；按住 Shift 走大步。 */
const NUDGE_STEP = 1;
const NUDGE_BIG_STEP = 10;
/** 「文本」工具放进页面的文本框尺寸（pt）。 */
const TEXT_BOX = { width: 160, height: 40 };

/** 符号库面板显示哪些分类：记在本地（null = 没设过，显示全部分类）。 */
const LIBRARY_CATEGORIES_KEY = "library.categories";
function readLibraryCategories(): SymbolCategory[] | null {
  try {
    const stored: unknown = JSON.parse(
      window.localStorage.getItem(LIBRARY_CATEGORIES_KEY) ?? "null",
    );
    return Array.isArray(stored)
      ? (stored.filter((id) => typeof id === "string") as SymbolCategory[])
      : null;
  } catch {
    return null;
  }
}

const ARROW_NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/**
 * 编辑器视图：功能区 + （左侧图标栏 / 符号库 / 画布 / 右侧图标条 / 右侧面板）+ 状态栏。
 * 几何与文档状态全在 Rust；这里只持有视口缩放、工具与界面开合，命令经 session 转发。
 */
export function EditorView({ session, onBack, onOpenSettings }: EditorViewProps) {
  const [tab, setTab] = useState<RibbonTabId>("home");
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [railActive, setRailActive] = useState<RailItemId>("symbols");
  const [panel, setPanel] = useState<PanelId | null>("guide");
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [tool, setTool] = useState<Tool>("select");
  /** 画布视口（工作区）的尺寸：整页适配按它算。 */
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  /** 格式刷：已吸取样式的源元素；null 表示没在格式刷状态。 */
  const [formatBrush, setFormatBrush] = useState<string | null>(null);
  /** 最近套用过的主题，连同它所在的文档与页面（给画廊 / 主题面板标出「当前」）。 */
  const [appliedTheme, setAppliedTheme] = useState<{
    theme: string;
    doc: string;
    page: string;
  } | null>(null);

  const scene = session.scene;
  const docId = scene?.doc.id;
  const pageId = scene?.page.id;
  // 换了文档或换了页，之前套的主题就不算当前页的了
  const theme =
    appliedTheme && appliedTheme.doc === docId && appliedTheme.page === pageId
      ? appliedTheme.theme
      : null;

  // 键盘：删除、撤销 / 重做、全选、取消选择、方向键微调、剪贴板、组合（输入框里不拦截）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 输入控件里的按键归输入处理（window 目标没有 closest）
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable]")) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const nudge = !mod && ARROW_NUDGES[event.key];
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        void session.remove(zoom);
      } else if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) void session.redo(zoom);
        else void session.undo(zoom);
      } else if (mod && key === "a") {
        event.preventDefault();
        void session.selectAll(zoom);
      } else if (mod && key === "c") {
        void session.clipboard("copy", zoom);
      } else if (mod && key === "x") {
        void session.clipboard("cut", zoom);
      } else if (mod && key === "v") {
        void session.clipboard("paste", zoom);
      } else if (mod && key === "d") {
        // 浏览器默认把它当「收藏」，必须拦下
        event.preventDefault();
        void session.clipboard("duplicate", zoom);
      } else if (mod && key === "g") {
        event.preventDefault();
        void session.arrange({ kind: event.shiftKey ? "ungroup" : "group" }, zoom);
      } else if (nudge) {
        event.preventDefault();
        const step = event.shiftKey ? NUDGE_BIG_STEP : NUDGE_STEP;
        void session.arrange({ kind: "nudge", dx: nudge[0] * step, dy: nudge[1] * step }, zoom);
      } else if (event.key === "Escape") {
        setTool("select");
        setFormatBrush(null);
        void session.selectNone(zoom);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, zoom]);

  const changeTab = useCallback(
    (id: RibbonTabId) => {
      if (id === "options") onOpenSettings();
      else if (!ENTRY_TAB_IDS.includes(id)) setTab(id);
    },
    [onOpenSettings],
  );
  const closeLibrary = useCallback(() => setLibraryOpen(false), []);
  const insert = session.insert;
  const symbols = session.symbols;
  /** 插入符号：按符号的默认尺寸放到「页面 ∩ 可视区」的正中；与已有元素挨着时引擎只在那个范围里找空位。 */
  const insertSymbol = useCallback(
    (id: ShapeKind) => {
      const symbol = symbols.flatMap((group) => group.symbols).find((item) => item.id === id);
      const width = symbol?.width ?? 120;
      const height = symbol?.height ?? 80;
      const page = scene?.page ?? PAGE;
      // 画布还没量出尺寸（或缩放非法）就退回页面中心，不限范围
      const within =
        viewport.width > 0 && viewport.height > 0 && zoom > 0
          ? insertArea(viewport.width, viewport.height, zoom, page, width, height)
          : null;
      const center = within
        ? { x: (within.min_x + within.max_x) / 2, y: (within.min_y + within.max_y) / 2 }
        : { x: page.width / 2, y: page.height / 2 };
      void insert(
        Math.round(center.x - width / 2),
        Math.round(center.y - height / 2),
        width,
        height,
        id,
        zoom,
        within,
      );
    },
    [insert, symbols, scene, viewport, zoom],
  );

  // 符号库面板显示的分类：改了就记到本地，下次打开还在
  const [libraryCategories, setLibraryCategories] = useState<SymbolCategory[] | null>(
    readLibraryCategories,
  );
  const changeLibraryCategories = useCallback((next: SymbolCategory[]) => {
    setLibraryCategories(next);
    window.localStorage.setItem(LIBRARY_CATEGORIES_KEY, JSON.stringify(next));
  }, []);

  // 页面尺寸以场景为准；场景还没到时用默认的 A4 横向垫底
  const pageSize = scene?.page ?? PAGE;

  // 首次拿到视口尺寸时按整页适配；用户之后调整缩放不再被覆盖。
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || viewport.width === 0) return;
    fitted.current = true;
    setZoom(fitZoom(viewport.width, viewport.height, pageSize));
  }, [viewport, pageSize]);

  const fitPage = useCallback(
    () => setZoom(fitZoom(viewport.width, viewport.height, pageSize)),
    [viewport, pageSize],
  );

  // 格式刷：吸取样式后，选中一变就把样式套到新选中的元素上，用完即收
  const selectionKey = scene?.selection?.ids.join(",") ?? "";
  useEffect(() => {
    if (!formatBrush || !selectionKey) return;
    const targets = selectionKey.split(",").filter((id) => id !== formatBrush);
    if (targets.length === 0) return;
    void session.copyStyle(formatBrush, targets, zoom).then(() => setFormatBrush(null));
  }, [selectionKey, formatBrush, session, zoom]);

  // 功能区与面板能做的动作：它们只认 lib 里的契约，不反向依赖编辑器
  const actions: EditorActions = {
    scene,
    tool,
    setTool,
    arrange: (action) => void session.arrange(action, zoom),
    clipboard: (action) => void session.clipboard(action, zoom),
    setStyle: (req) => void session.setStyle(req, zoom),
    setTextStyle: (patch) => void session.setTextStyle(patch, zoom),
    insertText: () => {
      const page = scene?.page;
      const x = page ? (page.width - TEXT_BOX.width) / 2 : 0;
      const y = page ? (page.height - TEXT_BOX.height) / 2 : 0;
      void session.insertTextBox(x, y, TEXT_BOX.width, TEXT_BOX.height, zoom);
    },
    addPage: () => void session.page({ kind: "add" }, zoom),
    page: (action) => void session.page(action, zoom),
    copyStyle: (source, targets) => void session.copyStyle(source, targets, zoom),
    themes: session.themes,
    theme,
    applyTheme: (id) =>
      void session.applyTheme(id, zoom).then((next) => {
        if (next) setAppliedTheme({ theme: id, doc: next.doc.id, page: next.page.id });
      }),
    fonts: session.fonts,
    loadFonts: session.loadFonts,
    symbols,
    insertSymbol,
    libraryCategories: libraryCategories ?? symbols.map((group) => group.category),
    setLibraryCategories: changeLibraryCategories,
    formatBrush,
    armFormatBrush: () => {
      const [only] = scene?.selection?.ids ?? [];
      if (only) setFormatBrush(only);
    },
    cancelFormatBrush: () => setFormatBrush(null),
  };

  const pages = scene?.pages ?? [];
  const activePage = scene?.doc.active_page ?? 0;

  return (
    <EditorActionsContext.Provider value={actions}>
      <div className="relative flex min-h-0 flex-1 flex-col" data-view="editor">
        <Ribbon
          activeTab={tab}
          onTabChange={changeTab}
          onBack={onBack}
          canUndo={scene?.doc.can_undo ?? false}
          canRedo={scene?.doc.can_redo ?? false}
          onUndo={() => void session.undo(zoom)}
          onRedo={() => void session.redo(zoom)}
        />
        <div className="flex min-h-0 flex-1">
          <LeftRail
            active={railActive}
            collapsed={!sidebarOpen}
            onSelect={(id) => {
              setRailActive(id);
              setSidebarOpen(true);
            }}
            onToggleCollapse={() => setSidebarOpen((open) => !open)}
          />
          {sidebarOpen && <LibraryPane onOpenDialog={() => setLibraryOpen(true)} />}
          <CanvasStage
            zoom={zoom}
            onViewportChange={setViewport}
            session={session}
            tool={tool}
            onToolChange={setTool}
          />
          <RightRail active={panel} onSelect={setPanel} />
          {panel && (
            <aside className="flex w-right-panel shrink-0 flex-col border-l border-border bg-background">
              {panel === "guide" ? <GuidePanel /> : <StylePanel />}
            </aside>
          )}
        </div>
        <StatusBar
          zoom={zoom}
          onZoomChange={setZoom}
          shapeCount={scene?.items.length ?? 0}
          pages={pages}
          activePage={activePage}
          onPageAdd={() => void session.page({ kind: "add" }, zoom)}
          onPageSwitch={(index) => void session.page({ kind: "switch", index }, zoom)}
          onPageRename={(index, name) => void session.page({ kind: "rename", index, name }, zoom)}
          onPageDelete={(index) => void session.page({ kind: "delete", index }, zoom)}
          onFitPage={fitPage}
        />
        <LibraryDialog open={libraryOpen} onClose={closeLibrary} />
        {session.error && <ErrorBanner message={session.error} onClose={session.clearError} />}
      </div>
    </EditorActionsContext.Provider>
  );
}
