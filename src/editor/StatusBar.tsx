import { ScanSearch, Undo2, CirclePlay, Map, Minus, Plus, PanelLeft, Scan, Layers2, Maximize } from "lucide-react";
import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type MutableRefObject,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import {
  ContextMenu,
  type ContextMenuEntry,
  type MenuCheckbox,
  type MenuItem,
  menuSeparator,
  useContextMenuAnchor,
} from "@/components/ui/ContextMenu";
import type { SurfaceStatus } from "@/rendering/SceneSurface";
import { useEditorActions } from "@/lib/editorActions";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import { ZOOM_PRESETS, zoomOfPreset } from "@/lib/zoomPresets";

import { buildPageMenu } from "./contextMenus";
import { ZOOM_LIMITS, zoomIn, zoomOut } from "./layout";
import { shortcutLabel, useModifier } from "./shortcuts";

const statusIcons = {
  fitWhole: Maximize,
  slideshow: CirclePlay,
  pageNav: Map,
  zoomOut: Minus,
  zoomIn: Plus,
  focus: Scan,
  selection: ScanSearch,
  restore: Undo2,
  layers: Layers2,
};

/** 状态栏的小按钮（24 高）。`pressed` 有值时是开关（专注模式、页面导航）。 */
function StatusButton({
  label,
  title = label,
  icon,
  pressed,
  onClick,
  children,
}: {
  label: string;
  /** 悬浮提示：默认与名称相同；带快捷键提示的按钮另给。 */
  title?: string;
  icon: keyof typeof statusIcons;
  /** 开关的当前状态；不是开关时不给。 */
  pressed?: boolean;
  onClick?: () => void;
  children?: ReactNode;
}) {
  const Glyph = statusIcons[icon];
  return (
    <button
      type="button"
      title={title}
      aria-label={label}
      aria-pressed={pressed}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded-sm px-1 text-menu text-foreground hover:bg-background"
    >
      <Glyph aria-hidden size={16} />
      {children}
    </button>
  );
}

/** 指针捕获：拖出标签栏后仍能收到移动与抬起。指针已失效时捕获会抛错，不能让它挡住拖动。 */
function capturePointer(target: HTMLElement, pointerId: number) {
  try {
    target.setPointerCapture(pointerId);
  } catch {
    // 捕获不到就只靠标签栏内的抬起
  }
}

/** 拖动页面标签排序的阈值（px）：水平挪出这么多才算拖，否则按下再松开只是切换页面。 */
const TAB_DRAG_THRESHOLD = 4;

/** 页面标签：单击切换，双击或右键菜单重命名（回车 / 失焦提交，Esc 取消）；右键菜单还有
 *  新建 / 删除 / 复制 / 左移 / 右移。拖动排序由外层的标签栏统一处理（见 `PageTabs`）。 */
function PageTab({
  page,
  index,
  pageCount,
  active,
  canDelete,
  dragged,
  swallowClickRef,
  onSelect,
  onRename,
  onDelete,
}: {
  page: PageSummary;
  index: number;
  pageCount: number;
  active: boolean;
  canDelete: boolean;
  /** 正在被拖去排序：淡下去。 */
  dragged: boolean;
  /** 拖动排序松开后紧跟的那一下点击不切换页面（标记由标签栏写、这里读掉即清）。 */
  swallowClickRef: MutableRefObject<boolean>;
  onSelect: () => void;
  onRename: (name: string) => void;
  onDelete: () => void;
}) {
  const { t } = useTranslation();
  const { page: pageAction, transferPage, savePage } = useEditorActions();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(page.name);
  const composing = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const menu = useContextMenuAnchor();
  const tabRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!editing) return;
    inputRef.current?.select();
  }, [editing]);

  const finish = (commit: boolean) => {
    if (commit) {
      const name = draft.trim();
      if (name && name !== page.name) onRename(name);
    }
    setEditing(false);
  };
  const enterRename = () => {
    setDraft(page.name);
    setEditing(true);
  };

  const menuItems = buildPageMenu({
    index,
    pageCount,
    actions: { page: pageAction, rename: enterRename, save: () => savePage(page.id), transfer: () => transferPage(page.id) },
    t,
  });

  return (
    <div
      ref={tabRef}
      role="tab"
      aria-selected={active}
      aria-label={page.name}
      title={active ? undefined : t("status.switchPage")}
      data-page-tab={index}
      onDoubleClick={enterRename}
      onClick={() => {
        // 拖动排序松开后紧跟的那一下点击不算切换
        if (swallowClickRef.current) {
          swallowClickRef.current = false;
          return;
        }
        if (!editing) onSelect();
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        menu.openAt({ x: event.clientX, y: event.clientY });
      }}
      className={
        "group relative flex h-full min-w-selection-action shrink-0 cursor-default items-center justify-center whitespace-nowrap border-r border-border px-6 text-menu " +
        (active ? "font-semibold text-primary" : "text-foreground hover:text-primary") +
        (dragged ? " opacity-50" : "")
      }
    >
      {editing ? (
        <input
          ref={inputRef}
          aria-label={t("status.pageName")}
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onCompositionStart={() => { composing.current = true; }}
          onCompositionEnd={() => { composing.current = false; }}
          onBlur={() => {
            finish(!composing.current);
            composing.current = false;
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter") finish(true);
            else if (event.key === "Escape") finish(false);
            event.stopPropagation();
          }}
          className="w-24 rounded-sm border border-primary bg-background px-1 text-xs text-foreground outline-none"
        />
      ) : (
        page.name
      )}
      {!editing && canDelete && (
        <button
          type="button"
          title={t("status.deletePage")}
          aria-label={`${t("status.deletePage")} ${page.name}`}
          onClick={(event) => {
            event.stopPropagation();
            if (swallowClickRef.current) {
              swallowClickRef.current = false;
              return;
            }
            onDelete();
          }}
          className="absolute right-0.5 flex h-4 w-4 items-center justify-center rounded-sm text-tertiary opacity-0 hover:bg-background hover:text-foreground focus:opacity-100 group-hover:opacity-100"
        >
          <Icon name="close" size={10} />
        </button>
      )}
      {menu.anchor && (
        <ContextMenu
          label={t("menu.pageTab")}
          anchor={menu.anchor}
          items={menuItems}
          onClose={menu.close}
          returnFocusTo={tabRef}
        />
      )}
    </div>
  );
}

/** 插入位标记：拖动排序时画在松开后被拖的页要落到的地方。 */
function DropMark() {
  return <span data-page-drop="" aria-hidden="true" className="h-full w-0.5 shrink-0 bg-primary" />;
}

/** 页面标签栏：标签多了横向可滚（溢出时两端出滚动箭头）；在标签上水平拖动排序。 */
function PageTabs({
  pages,
  activePage,
  onPageSwitch,
  onPageRename,
  onPageDelete,
  onPageMove,
}: {
  pages: PageSummary[];
  activePage: number;
  onPageSwitch: (index: number) => void;
  onPageRename: (index: number, name: string) => void;
  onPageDelete: (index: number) => void;
  onPageMove: (index: number, to: number) => void;
}) {
  const { t } = useTranslation();
  const listRef = useRef<HTMLDivElement>(null);
  /** 装标签的那一层：它的宽度就是标签的总宽。 */
  const contentRef = useRef<HTMLDivElement>(null);
  /** 待拖的按下：落在第几页、按下点；水平挪出阈值才升级成拖动。 */
  const drag = useRef<{ index: number; x: number; active: boolean } | null>(null);
  /** 正在拖的页与它将落到的位置（`to` 为 null = 挪回原位）。 */
  const [drop, setDrop] = useState<{ index: number; to: number | null } | null>(null);
  /** 拖动排序松开后紧跟的那一下点击不切换页面。 */
  const swallowClickRef = useRef(false);
  /** 滚动状态：已滚过的距离与一共能滚的距离（两端箭头据此置灰）。 */
  const [scroll, setScroll] = useState({ left: 0, max: 0 });
  const [overflowing, setOverflowing] = useState(false);
  /** 指针横坐标对应的落点：中线在指针左边的其他标签有几个，松开后被拖的页就排到第几页；原位返回 null。 */
  const dropIndex = (clientX: number, from: number): number | null => {
    const others = [
      ...(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? []),
    ].filter((_, index) => index !== from);
    const to = others.filter((tab) => {
      const rect = tab.getBoundingClientRect();
      return (rect.left + rect.right) / 2 < clientX;
    }).length;
    return to === from ? null : to;
  };

  /** 量标签栏：溢没溢出、滚到了哪里。 */
  const measure = useCallback(() => {
    const list = listRef.current;
    if (!list) return;
    setOverflowing(list.scrollWidth > list.clientWidth + 1);
    setScroll({ left: list.scrollLeft, max: list.scrollWidth - list.clientWidth });
  }, []);

  // 标签的总宽随页数 / 页名变（盯装标签的那一层）、标签栏自己随窗口变：两处都重新量。
  // jsdom 量不出布局（宽高都是 0），当作没溢出
  useEffect(() => {
    const list = listRef.current;
    const content = contentRef.current;
    if (!list || !content || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    observer.observe(content);
    return () => observer.disconnect();
  }, [measure]);

  // 当前页的标签要露出来：切页后把它滚进视野
  useLayoutEffect(() => {
    const list = listRef.current;
    const tab = list?.querySelectorAll<HTMLElement>('[role="tab"]')[activePage];
    if (!list || !tab) return;
    if (tab.offsetLeft < list.scrollLeft) list.scrollLeft = tab.offsetLeft;
    else if (tab.offsetLeft + tab.offsetWidth > list.scrollLeft + list.clientWidth)
      list.scrollLeft = tab.offsetLeft + tab.offsetWidth - list.clientWidth;
  }, [activePage]);

  /** 松开：拖过阈值才排序，没拖只是按了一下（随后的 click 照常切换）。 */
  const endDrag = (event: ReactPointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    drag.current = null;
    setDrop(null);
    if (!current?.active) return;
    swallowClickRef.current = true;
    const to = dropIndex(event.clientX, current.index);
    if (to !== null) onPageMove(current.index, to);
  };

  /** 往左 / 右滚一屏标签。 */
  const scrollTabs = (direction: -1 | 1) => {
    const list = listRef.current;
    list?.scrollBy?.({ left: (direction * list.clientWidth * 3) / 4 });
  };

  /** 插入位标记画在第几个标签之前（等于页数 = 画在最后）。 */
  const markBefore = drop?.to == null ? null : drop.to < drop.index ? drop.to : drop.to + 1;
  const scrollButton =
    "absolute top-0 flex h-full w-5 items-center justify-center bg-secondary text-foreground hover:text-primary disabled:text-disabled";

  return (
    <div className="relative flex h-full min-w-0 flex-1 items-stretch border-l border-border">
      <div
        ref={listRef}
        role="tablist"
        aria-label={t("status.pages")}
        data-page-tabs=""
        className="flex h-full min-w-0 flex-1 items-stretch overflow-x-hidden"
        onScroll={(event) => {
          const list = event.currentTarget;
          setScroll({ left: list.scrollLeft, max: list.scrollWidth - list.clientWidth });
        }}
        onPointerDown={(event) => {
          // 新的按下接管：上一次拖动留下的「吞掉点击」作废
          swallowClickRef.current = false;
          const target = event.target as Element;
          // 在重命名的输入框里按下是在选文字，不是拖标签
          if (event.button !== 0 || target.closest("input")) return;
          const tab = target.closest<HTMLElement>('[role="tab"]');
          if (!tab) return;
          drag.current = { index: Number(tab.dataset.pageTab), x: event.clientX, active: false };
        }}
        onPointerMove={(event) => {
          const current = drag.current;
          if (!current) return;
          // 抬起没送到这里（捕获失败后在标签栏外松开）：无按键的移动视同抬起，插入位不留着
          if (event.buttons === 0) {
            endDrag(event);
            return;
          }
          if (!current.active) {
            if (Math.abs(event.clientX - current.x) < TAB_DRAG_THRESHOLD) return;
            current.active = true;
            capturePointer(event.currentTarget, event.pointerId);
          }
          setDrop({ index: current.index, to: dropIndex(event.clientX, current.index) });
        }}
        onPointerUp={endDrag}
        onPointerCancel={endDrag}
      >
        <div ref={contentRef} className="flex h-full w-max shrink-0 items-stretch">
          {pages.map((page, index) => (
            <Fragment key={page.id}>
              {markBefore === index && <DropMark />}
              <PageTab
                page={page}
                index={index}
                pageCount={pages.length}
                active={index === activePage}
                canDelete={pages.length > 1}
                dragged={drop?.index === index}
                swallowClickRef={swallowClickRef}
                onSelect={() => onPageSwitch(index)}
                onRename={(name) => onPageRename(index, name)}
                onDelete={() => onPageDelete(index)}
              />
            </Fragment>
          ))}
          {markBefore === pages.length && <DropMark />}
        </div>
      </div>
      {overflowing && (
        <>
          <button
            type="button"
            aria-label={t("status.scrollTabsLeft")}
            title={t("status.scrollTabsLeft")}
            disabled={scroll.left <= 0}
            onClick={() => scrollTabs(-1)}
            className={`${scrollButton} left-0`}
          >
            <Icon name="chevronRight" size={12} className="rotate-180" />
          </button>
          <button
            type="button"
            aria-label={t("status.scrollTabsRight")}
            title={t("status.scrollTabsRight")}
            disabled={scroll.left >= scroll.max - 1}
            onClick={() => scrollTabs(1)}
            className={`${scrollButton} right-0`}
          >
            <Icon name="chevronRight" size={12} />
          </button>
        </>
      )}
    </div>
  );
}

/** 状态栏：左侧页面管理（页面下拉、新建、页面标签），右侧形状数、专注模式、放映、缩放、页面导航、整页。 */
export function StatusBar({
  surface = "svg",
  zoom,
  onZoomChange,
  shapeCount = 0,
  shapeNumber,
  pages,
  activePage,
  onPageAdd,
  onPageSwitch,
  onPageRename,
  onPageDelete,
  onPageMove,
  onFitPage,
  onFitWidth,
  onPresent,
  focusMode = false,
  onFocusModeChange,
  pageNav = false,
  onPageNavChange,
}: {
  zoom: number;
  onZoomChange: (zoom: number) => void;
  /** 整页适配：按当前页面尺寸与视口大小算缩放。 */
  onFitPage: () => void;
  /** 页宽适配（缩放下拉里的「页宽」）。 */
  onFitWidth?: () => void;
  surface?: SurfaceStatus;
  shapeCount?: number;
  shapeNumber?: number;
  /** 全部页面（按顺序）。 */
  pages: PageSummary[];
  activePage: number;
  onPageAdd: () => void;
  onPageSwitch: (index: number) => void;
  onPageRename: (index: number, name: string) => void;
  onPageDelete: (index: number) => void;
  /** 拖动页面标签排序：把第 `index` 页挪到 `to`。 */
  onPageMove: (index: number, to: number) => void;
  /** 从当前页开始放映。 */
  onPresent?: () => void;
  /** 专注模式：开着为真；点按钮切换。 */
  focusMode?: boolean;
  onFocusModeChange?: (on: boolean) => void;
  /** 页面导航器（画布右下角的小窗）：开着为真；点按钮切换。 */
  pageNav?: boolean;
  onPageNavChange?: (on: boolean) => void;
}) {
  const { t } = useTranslation();
  const mod = useModifier();
  const percent = Math.round(zoom * 100);
  const pagesMenu = useContextMenuAnchor();
  const pagesButton = useRef<HTMLButtonElement>(null);
  const { openLayers, view, setView,scene,frameView,canRestoreView } = useEditorActions();
  const rendererLabel = {
    gpu: t("status.gpu"),
    idle: t("status.gpuIdle"),
    pending: t("status.gpuPending"),
    fallback: t("status.svgFallback"),
    svg: t("status.svg"),
  }[surface];
  const rendererMenu = useContextMenuAnchor();
  const rendererButton = useRef<HTMLButtonElement>(null);
  const zoomMenu = useContextMenuAnchor();
  const zoomButton = useRef<HTMLButtonElement>(null);
  const currentPage = pages[activePage];
  /** 提示里带上快捷键：「进入专注模式（⌃⌘F）」。 */
  const withShortcut = (text: string, id: "present" | "focusMode") =>
    `${text}（${shortcutLabel(id, mod)}）`;

  const checkbox = (
    id: string,
    label: string,
    checked: boolean,
    onPick: () => void,
  ): MenuCheckbox => ({
    kind: "checkbox",
    id,
    label,
    checked,
    onPick,
  });
  const item = (
    id: string,
    label: string,
    onPick: () => void,
    icon?: MenuItem["icon"],
  ): MenuItem => ({
    kind: "item",
    id,
    label,
    icon,
    onPick,
  });
  const pageItems: ContextMenuEntry[] = [
    ...pages.map((page, index) =>
      checkbox(`goto-page-${page.id}`, page.name, index === activePage, () => onPageSwitch(index)),
    ),
    menuSeparator,
    item("page-add", t("status.addPage"), onPageAdd, "plus"),
  ];
  const zoomItems: ContextMenuEntry[] = [
    ...(scene?.selection ? [{...item("zoom-selection", t("studio.fitSelection"), () => frameView("selection")), shortcut: shortcutLabel("fitSelection", mod)}] : []),
    ...(scene?.content_bounds ? [{...item("zoom-content", t("studio.fitContent"), () => frameView("content")), shortcut: shortcutLabel("fitContent", mod)}] : []),
    ...(canRestoreView ? [item("zoom-previous", t("studio.previousView"), () => frameView("previous"))] : []),
    // 档位与功能区「缩放」下拉共用一张表（`lib/zoomPresets`）
    ...ZOOM_PRESETS.map((preset) =>
      checkbox(`zoom-${preset}`, `${preset}%`, preset === percent, () =>
        onZoomChange(zoomOfPreset(preset)),
      ),
    ),
    menuSeparator,
    item("zoom-fit-page", t("status.fitWhole"), onFitPage),
    ...(onFitWidth ? [item("zoom-fit-width", t("ribbon.fitWidth"), onFitWidth)] : []),
    item("zoom-actual-size", t("status.actualSize"), () => onZoomChange(1)),
  ];

  return (
    <footer className="flex h-8 shrink-0 items-stretch bg-secondary text-xs text-foreground">
      <div className="flex min-w-0 flex-1 items-center">
        {/* 当前页名 + 跳页下拉 */}
        <button
          ref={pagesButton}
          type="button"
          title={t("status.pagesMenu")}
          aria-haspopup="menu"
          aria-expanded={pagesMenu.open}
          onPointerDown={pagesMenu.onPress}
          onClick={(event) => pagesMenu.toggle(event.currentTarget)}
          className="flex h-full w-28 shrink-0 items-center gap-2 border-r border-border px-3 text-menu text-foreground hover:bg-background xl:w-44"
        >
          <PanelLeft aria-hidden size={17} />
          <span className="flex-1 truncate text-left">
            {currentPage?.name ?? t("status.pages")}
          </span>
          <Icon name="caretDown" size={10} className="text-tertiary" />
        </button>
        {pagesMenu.anchor && (
          <ContextMenu
            label={t("status.pagesMenu")}
            anchor={pagesMenu.anchor}
            items={pageItems}
            onClose={pagesMenu.close}
            returnFocusTo={pagesButton}
          />
        )}
        <button
          type="button"
          title={t("status.addPage")}
          aria-label={t("status.addPage")}
          onClick={onPageAdd}
          className="flex h-full w-10 shrink-0 items-center justify-center hover:bg-background"
        >
          <Plus aria-hidden size={16} />
        </button>
        <PageTabs
          pages={pages}
          activePage={activePage}
          onPageSwitch={onPageSwitch}
          onPageRename={onPageRename}
          onPageDelete={onPageDelete}
          onPageMove={onPageMove}
        />
      </div>

      <div className="ml-auto flex shrink-0 items-center gap-0 pr-1 sm:gap-2 sm:pr-4">
        <button
          type="button"
          ref={rendererButton}
          aria-label={t("status.renderer")}
          title={t(surface === "fallback" ? "status.rendererFallback" : "status.renderer")}
          aria-haspopup="menu"
          aria-expanded={rendererMenu.open}
          data-renderer={surface}
          onPointerDown={rendererMenu.onPress}
          onClick={(event) => rendererMenu.toggle(event.currentTarget)}
          className="flex h-6 items-center gap-1 rounded-sm px-1 text-menu text-foreground hover:bg-background"
        >
          {rendererLabel}
          <Icon name="menuTriangle" size={10} className="text-tertiary" />
        </button>
        {rendererMenu.anchor && (
          <ContextMenu
            label={t("status.renderer")}
            anchor={rendererMenu.anchor}
            items={[
              checkbox("canvas-gpu", t("status.gpuMode"), !!view.nativeCanvas, () => setView({nativeCanvas:true})),
              checkbox("canvas-svg", t("status.svgMode"), !view.nativeCanvas, () => setView({nativeCanvas:false})),
            ]}
            onClose={rendererMenu.close}
            returnFocusTo={rendererButton}
          />
        )}
        {/* 形状数：图形与文本框，不含连接线 */}
        <div
          title={scene?.selection?[t("interaction.total",{selected:scene.selection.ids.length,total:scene.items.length}),t("interaction.breakdown",{objects:shapeCount,lines:scene.items.length-shapeCount})].join(" · "):t("status.shapeCount")}
          className="hidden h-6 items-center whitespace-nowrap px-1 text-menu md:flex"
        >
          {scene?.selection&&scene.selection.ids.length>1?t("interaction.selected",{selected:scene.selection.ids.length,total:scene.items.length}):<>{t("status.shapeCount")}: {shapeCount}</>}
        </div>
        {shapeNumber !== undefined && (
          <div
            title={t("status.shapeId")}
            className="hidden whitespace-nowrap border-l border-border pl-2 text-menu md:block"
          >
            {t("status.shapeId")}: {shapeNumber}
          </div>
        )}
        <StatusButton label={t("ribbon.layers")} icon="layers" onClick={openLayers}>
          <Icon name="caretDown" size={10} />
        </StatusButton>
        <StatusButton
          label={t("status.focus")}
          title={
            focusMode
              ? withShortcut(t("status.focusOff"), "focusMode")
              : withShortcut(t("status.focusOn"), "focusMode")
          }
          icon="focus"
          pressed={focusMode}
          onClick={() => onFocusModeChange?.(!focusMode)}
        >
          {t("status.focusShort")}
        </StatusButton>
        <StatusButton
          label={t("status.slideshow")}
          title={withShortcut(t("status.presentCurrent"), "present")}
          icon="slideshow"
          onClick={onPresent}
        />
        <div className="flex items-center gap-1">
          <StatusButton
            label={t("status.zoomOut")}
            icon="zoomOut"
            onClick={() => onZoomChange(zoomOut(zoom))}
          />
          <input
            type="range"
            min={ZOOM_LIMITS.min * 100}
            max={ZOOM_LIMITS.max * 100}
            value={percent}
            aria-label={t("status.zoom")}
            onChange={(event) => onZoomChange(Number(event.target.value) / 100)}
            className="status-zoom hidden sm:block h-palette-chip w-24 cursor-pointer appearance-none bg-transparent"
            style={
              {
                "--progress":
                  ((zoom - ZOOM_LIMITS.min) / (ZOOM_LIMITS.max - ZOOM_LIMITS.min)) * 100 + "%",
              } as React.CSSProperties
            }
          />
          <StatusButton
            label={t("status.zoomIn")}
            icon="zoomIn"
            onClick={() => onZoomChange(zoomIn(zoom))}
          />
        </div>
        {/* 缩放比例下拉：档位 + 整页 / 页宽 / 实际大小 */}
        <button
          ref={zoomButton}
          type="button"
          title={t("status.zoom")}
          aria-label={t("status.zoom")}
          aria-haspopup="menu"
          aria-expanded={zoomMenu.open}
          onPointerDown={zoomMenu.onPress}
          onClick={(event) => zoomMenu.toggle(event.currentTarget)}
          className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-menu font-medium tabular-nums text-foreground hover:bg-background"
        >
          {percent}%
          <Icon name="menuTriangle" size={10} className="text-tertiary" />
        </button>
        {zoomMenu.anchor && (
          <ContextMenu
            label={t("status.zoomMenu")}
            anchor={zoomMenu.anchor}
            items={zoomItems}
            onClose={zoomMenu.close}
            returnFocusTo={zoomButton}
          />
        )}
        <StatusButton
          label={t("status.pageNav")}
          title={t("status.pageNavHint")}
          icon="pageNav"
          pressed={pageNav}
          onClick={() => onPageNavChange?.(!pageNav)}
        />
        {canRestoreView ? (
          <StatusButton label={t("studio.previousView")} title={t("studio.previousView")} icon="restore" onClick={()=>frameView("previous")} />
        ) : scene?.selection ? (
          <StatusButton label={t("studio.fitSelection")} title={t("studio.fitSelection")+" · "+shortcutLabel("fitSelection",mod)} icon="selection" onClick={()=>frameView("selection")} />
        ) : null}
        <StatusButton label={t("status.fitWhole")} icon="fitWhole" onClick={onFitPage} />
      </div>
    </footer>
  );
}
