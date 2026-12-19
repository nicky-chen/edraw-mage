import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { Ribbon } from "@/ribbon/Ribbon";
import { ENTRY_TAB_IDS, type RibbonTabId } from "@/ribbon/RibbonTabs";
import { LibraryDialog } from "@/library/LibraryDialog";
import { LibraryPane } from "@/library/LibraryPane";
import { RightRail, type PanelId } from "@/panels/RightRail";
import { GuidePanel, StylePanel } from "@/panels/panels";

import {
  DEFAULT_VIEW,
  EditorActionsContext,
  PERSISTED_VIEW,
  type EditorActions,
  type Tool,
  type ViewSettings,
} from "@/lib/editorActions";

import { CanvasStage } from "./CanvasStage";
import { ErrorBanner } from "./ErrorBanner";
import { CustomSlideshow, Slideshow, type SlideshowState } from "./Slideshow";
import {
  PAGE,
  clampZoom,
  fitWidthZoom,
  fitZoom,
  insertArea,
  pagePlacement,
  zoomIn as zoomInStep,
  zoomOut as zoomOutStep,
  zoomedPan,
  type Pan,
  type ViewportPoint,
} from "./layout";
import { LeftRail, type RailItemId } from "./LeftRail";
import { StatusBar } from "./StatusBar";
import type { EditorSession } from "./useEditorSession";
import { splitSymbolId } from "@/lib/symbolNames";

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
function readLibraryMemory(): LibraryMemory | null {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(LIBRARY_MEMORY_KEY) ?? "null");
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
  if (!memory) return [...categories];
  return categories.filter((id) => !memory.seen.includes(id) || memory.added.includes(id));
}

/** 画布显示开关（视图选项卡的「显示」组）：记在本地，下次打开还是这样。 */
const VIEW_KEY = "editor.view";
function readViewSettings(): ViewSettings {
  const view = { ...DEFAULT_VIEW };
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) return view;
    const record = stored as Record<string, unknown>;
    for (const key of PERSISTED_VIEW) {
      if (typeof record[key] === "boolean") view[key] = record[key];
    }
  } catch {
    // 存坏了就按默认值
  }
  return view;
}

const ARROW_NUDGES: Record<string, [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1],
};

/** 回车会「激活」的控件（按钮、链接、各角色控件）：回车落在它们上归激活，不当成进入文字编辑。 */
const ACTIVATABLE =
  "button, a, [role='button'], [role='menuitem'], [role='tab'], [role='checkbox'], [role='radio'], [role='option'], [role='slider'], [role='scrollbar'], [role='combobox']";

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
  /** 平移偏移（px，相对页面居中的位置）：滚轮、空格 / 中键拖拽、拖滚动条都会改它。 */
  const [pan, setPan] = useState<Pan>({ x: 0, y: 0 });
  const [tool, setTool] = useState<Tool>("select");
  /** 正在编辑文字的元素；null 表示没在编辑。双击与回车 / F2 进入，提交 / Esc 退出。 */
  const [editingId, setEditingId] = useState<string | null>(null);
  /** 画布视口（工作区）的尺寸：整页适配按它算。 */
  const [viewport, setViewport] = useState({ width: 0, height: 0 });
  /** 格式刷：已吸取样式的源元素；null 表示没在格式刷状态。 */
  const [formatBrush, setFormatBrush] = useState<string | null>(null);
  /** 正在进行的幻灯片演示（要播放的页面下标）；null 表示没在演示。 */
  const [slideshow, setSlideshow] = useState<SlideshowState | null>(null);
  const [customSlideshow, setCustomSlideshow] = useState(false);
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

  // 键盘：删除、撤销 / 重做、全选、取消选择、方向键微调、剪贴板、组合、回车 / F2 进入文字编辑（输入框里不拦截）
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // 幻灯片演示期间按键归演示（翻页 / 退出），编辑器的快捷键一律不响应
      if (slideshow) return;
      // 输入控件里的按键归输入处理（window 目标没有 closest）
      const target = event.target;
      if (target instanceof Element && target.closest("input, textarea, [contenteditable]")) {
        return;
      }
      const mod = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      const nudge = !mod && ARROW_NUDGES[event.key];
      // 回车 / F2 进入文字编辑的对象：唯一选中的那个元素（图形 / 文字 / 连接线都能带文字）
      const selected = session.scene?.selection?.ids;
      const editTarget = selected?.length === 1 ? selected[0] : null;
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        void session.remove(zoom);
      } else if (mod && key === "z") {
        event.preventDefault();
        if (event.shiftKey) void session.redo(zoom);
        else void session.undo(zoom);
      } else if (mod && key === "y") {
        // Windows 习惯的重做键（与 Ctrl / Cmd + Shift + Z 等价）
        event.preventDefault();
        void session.redo(zoom);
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
      } else if ((event.key === "Enter" || event.key === "F2") && !mod && editTarget) {
        // 回车落在按钮 / 链接等控件上是「激活它」，不抢；F2 没有默认动作，哪里按都算。
        // 默认动作一并拦下：这一下回车不能被刚聚焦的输入框当成换行
        if (event.key === "Enter" && target instanceof Element && target.closest(ACTIVATABLE))
          return;
        event.preventDefault();
        setEditingId(editTarget);
      } else if (event.key === "Escape") {
        setTool("select");
        setFormatBrush(null);
        // 拖动中按 Esc：取消这次拖动（文档回到拖动之前），选择集保留
        if (session.inGesture()) {
          void session.cancel(zoom);
          return;
        }
        void session.selectNone(zoom);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session, zoom, slideshow]);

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
  const pageSize = scene?.page ?? PAGE;
  /** 页面此刻在视口里的位置（含平移）：可视范围、缩放锚点都按它算。 */
  const placement = pagePlacement(viewport.width, viewport.height, zoom, pageSize, pan);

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
      const symbol = symbols.flatMap((group) => group.symbols).find((item) => item.id === id);
      const width = symbol?.width ?? 120;
      const height = symbol?.height ?? 80;
      const spot = placeAtVisibleCenter(width, height);
      // `包/符号` 是符号包里的符号；其余是内置形状
      const { shape, stencil } = splitSymbolId(id);
      void insert(spot.x, spot.y, width, height, shape, zoom, spot.within, stencil);
    },
    [insert, symbols, zoom, placeAtVisibleCenter],
  );

  // 画布显示开关：改了就记到本地，下次打开还是这样
  const [view, setViewState] = useState<ViewSettings>(readViewSettings);
  useEffect(() => {
    window.localStorage.setItem(
      VIEW_KEY,
      JSON.stringify(Object.fromEntries(PERSISTED_VIEW.map((key) => [key, view[key]]))),
    );
  }, [view]);
  const setView = useCallback(
    (patch: Partial<ViewSettings>) => setViewState((current) => ({ ...current, ...patch })),
    [],
  );

  // 符号库面板显示的分类：改了就记到本地，下次打开还在；新装的符号包默认加进来
  const [libraryMemory, setLibraryMemory] = useState<LibraryMemory | null>(readLibraryMemory);
  const libraryCategories = useMemo(
    () =>
      visibleLibraryCategories(
        libraryMemory,
        symbols.map((group) => group.category),
      ),
    [libraryMemory, symbols],
  );
  const changeLibraryCategories = useCallback(
    (next: string[]) => {
      const memory = { added: next, seen: symbols.map((group) => group.category) };
      setLibraryMemory(memory);
      window.localStorage.setItem(LIBRARY_MEMORY_KEY, JSON.stringify(memory));
    },
    [symbols],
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

  // 首次拿到视口尺寸时按整页适配；用户之后调整缩放不再被覆盖。
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || viewport.width === 0) return;
    fitted.current = true;
    setZoom(fitZoom(viewport.width, viewport.height, pageSize));
  }, [viewport, pageSize]);

  /** 缩放到 `next`，保持 `anchor`（视口 px）处的文档点不动。 */
  const zoomAt = useCallback(
    (next: number, anchor: ViewportPoint) => {
      const target = clampZoom(next);
      if (target === zoom) return;
      setPan(zoomedPan(viewport.width, viewport.height, zoom, target, pageSize, pan, anchor));
      setZoom(target);
    },
    [viewport.width, viewport.height, zoom, pageSize, pan],
  );
  /** 整页 / 页宽适配后页面回到居中。 */
  const fitPage = useCallback(() => {
    setPan({ x: 0, y: 0 });
    setZoom(fitZoom(viewport.width, viewport.height, pageSize));
  }, [viewport, pageSize]);
  const fitWidth = useCallback(() => {
    setPan({ x: 0, y: 0 });
    setZoom(fitWidthZoom(viewport.width, viewport.height, pageSize));
  }, [viewport, pageSize]);

  // 格式刷：吸取样式后，选中一变就把样式套到新选中的元素上，用完即收
  const selectionKey = scene?.selection?.ids.join(",") ?? "";
  useEffect(() => {
    if (!formatBrush || !selectionKey) return;
    const targets = selectionKey.split(",").filter((id) => id !== formatBrush);
    if (targets.length === 0) return;
    void session.copyStyle(formatBrush, targets, zoom).then(() => setFormatBrush(null));
  }, [selectionKey, formatBrush, session, zoom]);

  // 缩放一律先限制到范围内：功能区、状态栏、快捷入口都走这里，以视口中心为锚点
  const changeZoom = useCallback(
    (next: number) => zoomAt(next, { x: viewport.width / 2, y: viewport.height / 2 }),
    [zoomAt, viewport.width, viewport.height],
  );
  const zoomOut = useCallback(() => changeZoom(zoomOutStep(zoom)), [changeZoom, zoom]);
  const zoomIn = useCallback(() => changeZoom(zoomInStep(zoom)), [changeZoom, zoom]);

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

  // 功能区与面板能做的动作：它们只认 lib 里的契约，不反向依赖编辑器
  const actions: EditorActions = {
    scene,
    tool,
    setTool,
    arrange: (action) => void session.arrange(action, zoom),
    clipboard: (action) => void session.clipboard(action, zoom),
    setStyle: (req) => void session.setStyle(req, zoom),
    setTextStyle: (patch) => void session.setTextStyle(patch, zoom),
    // 「文本」按钮：文本框放到可视区正中（平移、放大后也在看得见的地方）
    insertText: () => {
      const spot = placeAtVisibleCenter(TEXT_BOX.width, TEXT_BOX.height);
      void session.insertTextBox(spot.x, spot.y, TEXT_BOX.width, TEXT_BOX.height, zoom);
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
    view,
    setView,
    openPanel: setPanel,
    present,
    openCustomSlideshow: () => setCustomSlideshow(true),
    zoom,
    setZoom: changeZoom,
    zoomOut,
    zoomIn,
    fitPage,
    fitWidth,
    symbols,
    insertSymbol,
    importSymbolPack,
    libraryCategories,
    setLibraryCategories: changeLibraryCategories,
    formatBrush,
    armFormatBrush: () => {
      const [only] = scene?.selection?.ids ?? [];
      if (only) setFormatBrush(only);
    },
    cancelFormatBrush: () => setFormatBrush(null),
  };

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
            pan={pan}
            onPanChange={setPan}
            onZoomAt={zoomAt}
            onViewportChange={setViewport}
            editingId={editingId}
            onEditingChange={setEditingId}
            session={session}
            tool={tool}
            onToolChange={setTool}
            view={view}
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
          onZoomChange={changeZoom}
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
        {customSlideshow && (
          <CustomSlideshow
            pages={pages}
            onStart={(list) => {
              setCustomSlideshow(false);
              setSlideshow({ pages: list });
            }}
            onClose={() => setCustomSlideshow(false)}
          />
        )}
        {slideshow && <Slideshow pages={slideshow.pages} onClose={() => setSlideshow(null)} />}
        {session.error && <ErrorBanner message={session.error} onClose={session.clearError} />}
      </div>
    </EditorActionsContext.Provider>
  );
}
