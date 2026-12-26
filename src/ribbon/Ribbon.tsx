import { fontCaps } from "@/lib/selectionCaps";
import { fontAction, useTextFormat } from "./fontGroup";
import { preferences } from "@/preferences";
import { useQuickAccess } from "./QuickAccess";
import { useGroupScroll } from "./ViewGroups";
import { HelpMenu } from "./HelpMenu";
import { RibbonHint } from "./RibbonHint";
import { ProjectContext } from "@/components/Projects";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from "react";
import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { useEditorActions, type RibbonTabId } from "@/lib/editorActions";
import type { HistorySummary } from "@/lib/types/bindings/HistorySummary";
import { cn } from "@/lib/utils";

import { CommandSearch } from "./commandSearch";
import { ExportMenuButton } from "./ExportMenu";
import { FileMenu } from "./FileMenu";
import { HistoryList } from "./HistoryMenu";
import { PlannedControl } from "./PlannedButton";
import {
  HistorySplitTrigger,
  PinnedMenus,
  RibbonMenu,
  type RibbonMenuTriggerProps,
} from "./RibbonMenu";
import { DISABLED_TAB_IDS, RIBBON_TAB_CONTENT, RIBBON_TAB_IDS, type RibbonTab } from "./RibbonTabs";

export interface RibbonProps {
  activeTab: RibbonTabId;
  onTabChange: (tab: RibbonTabId) => void;
  onBack: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
  onUndo?: () => void;
  onRedo?: () => void;
  /** 打开「选项」设置对话框（右上齿轮与「文件」弹层）。 */
  onOpenSettings?: () => void;
  /** 撤销 / 重做历史摘要（场景里带来的）：撤销 / 重做的箭头按它列步骤；没给就没有下拉。 */
  history?: HistorySummary | null;
  /** 一次撤销多步（撤销下拉里点某一行）：`steps` 是要退的步数，退掉的步骤原样进重做栈。 */
  onUndoTo?: (steps: number) => void;
  /** 一次重做多步（重做下拉里点某一行）。 */
  onRedoTo?: (steps: number) => void;
}

/** 快捷访问栏上的图标按钮（24×24 热区）。 */
function QatButton({
  icon,
  label,
  disabled,
  onClick,
}: {
  icon: IconName;
  label: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-6 w-6 items-center justify-center rounded-sm text-foreground hover:bg-background disabled:text-disabled"
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

function QuickBold() {
  const { t } = useTranslation();
  const { scene } = useEditorActions();
  const { active, onClick } = fontAction(useTextFormat(), "bold");
  const label = t("ribbon.bold");
  return (
    <button type="button" title={label} aria-label={label} aria-pressed={active}
      disabled={!fontCaps(scene).canFormat} onClick={onClick}
      className="flex h-6 w-6 items-center justify-center rounded-sm text-foreground hover:bg-background aria-pressed:bg-accent aria-pressed:text-primary disabled:text-disabled">
      <Icon name="bold" size={16} />
    </button>
  );
}

/** 右上带文字的入口（导出 / 分享）。 */
function QatTextButton({
  icon,
  label,
  onClick,
  disabled,
}: {
  icon: IconName;
  label: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      title={label}
      disabled={disabled}
      onClick={onClick}
      className="flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background disabled:text-disabled"
    >
      <Icon name={icon} size={16} />
      {label}
    </button>
  );
}

/** 「文件」按钮：点开是文件弹层（功能区下拉菜单）。 */
function SaveOptionsTrigger({ label, open, toggle }: RibbonMenuTriggerProps) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={toggle}
      className={cn(
        "flex h-6 w-4 items-center justify-center rounded-sm hover:bg-background",
        open && "bg-background",
      )}
    >
      <Icon name="caretDown" size={12} />
    </button>
  );
}

function FileTrigger({ open, toggle }: RibbonMenuTriggerProps) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={toggle}
      className={cn(
        "flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-foreground hover:bg-background",
        open && "bg-background",
      )}
    >
      <Icon name="menu" size={16} />
      {t("qat.file")}
    </button>
  );
}

/** 功能区最小化状态记在本地：下次进编辑器还是这样。 */
const COLLAPSED_KEY = "editor.ribbonCollapsed";
function readCollapsed(): boolean {
  try {
    return JSON.parse(preferences.getItem(COLLAPSED_KEY) ?? "false") === true;
  } catch {
    return false;
  }
}
function writeCollapsed(collapsed: boolean) {
  try {
    preferences.setItem(COLLAPSED_KEY, JSON.stringify(collapsed));
  } catch {
    // 存不下就只在本次会话生效
  }
}

/** 这个选项卡是开放的（有功能区内容）。 */
const isEnabledTab = (id: RibbonTab): id is RibbonTabId => !DISABLED_TAB_IDS.includes(id);
const enabledTabs = RIBBON_TAB_IDS.filter(isEnabledTab);

function focusFirstCommand(panel: HTMLElement | null) {
  if (!panel) return;
  // 窄窗可能用 CSS 隐藏部分控件。浏览器拒绝聚焦时继续找下一项。
  for (const control of panel.querySelectorAll<HTMLElement>("button:enabled, input:enabled, select:enabled")) {
    if (control.tabIndex < 0 || control.closest('[aria-disabled="true"], [hidden], .ribbon-popup')) continue;
    control.focus();
    if (document.activeElement === control) return;
  }
}

/** 算「执行了一个动作」的控件：点完就收回临时展开的面板。带下拉的触发器不算（还要留着选）。 */
const ACTIONABLE = "button, [role='menuitem'], [role='option'], [role='checkbox'], a[href]";

/**
 * 功能区：快捷访问栏（返回 / 文件 / 撤销重做 + 选项卡 + 搜索 + 右侧入口）与下方的选项卡内容。
 * 最小化后整块内容不占位置：点任一选项卡临时展开那一页，点面板外 / Esc / 执行任一动作后收回。
 */
export function Ribbon({
  activeTab,
  onTabChange,
  onBack,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onOpenSettings,
  history,
  onUndoTo,
  onRedoTo,
}: RibbonProps) {
  const { t } = useTranslation();
  const files = useContext(ProjectContext);
  const actions = useEditorActions();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  /** 最小化时的「临时展开」：面板露出来，但不改变最小化状态。 */
  const [poppedOut, setPoppedOut] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const ribbonId = useId();
  const activePanel = useRef<HTMLDivElement>(null);
  const arrows = useGroupScroll(
    activePanel,
    activeTab === "view" || (collapsed && !poppedOut) ? null : activeTab,
  );
  const enterOnOpen = useRef(false);
  useLayoutEffect(() => {
    if (!poppedOut || !enterOnOpen.current) return;
    enterOnOpen.current = false;
    focusFirstCommand(activePanel.current);
  }, [poppedOut]);
  const [pins, setPins] = useState<{ id: string; tab: RibbonTabId }[]>([]);
  const activate = useCallback((id: string, tab: RibbonTabId) => {
    setPins((current) =>
      current.at(-1)?.id === id
        ? current
        : [...current.filter((pin) => pin.id !== id), { id, tab }],
    );
  }, []);
  const release = useCallback((id: string) => {
    setPins((current) => current.filter((pin) => pin.id !== id));
  }, []);
  const order = pins.map((pin) => pin.id);

  // 当前选项卡是从外面切过来的（如「背景视图」把功能区带到「设计」）：最小化时临时展开那一页。
  // 自己点选项卡引起的变化不算——那一下已经按需展开了。
  const [seenTab, setSeenTab] = useState(activeTab);
  const [selfTab, setSelfTab] = useState<RibbonTabId | null>(null);
  if (seenTab !== activeTab) {
    setSeenTab(activeTab);
    const external = selfTab !== activeTab;
    setSelfTab(null);
    if (external && collapsed) setPoppedOut(true);
  }

  // 临时展开时：Esc 与点面板外收回。Esc 不再往上传——那会连编辑器的选中一起清掉。
  useEffect(() => {
    if (!poppedOut) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest('.ribbon-popup, [aria-modal="true"]')) return;
      event.stopPropagation();
      setPoppedOut(false);
    };
    const onPointerDown = (event: PointerEvent) => {
      // 遮罩也属于模态窗口。按下时不能先卸载窗口，避免松开落到画布。
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (!rootRef.current?.contains(event.target as Node)) setPoppedOut(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointerDown);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointerDown);
    };
  }, [poppedOut]);

  const toggleCollapsed = () => {
    setCollapsed((value) => {
      writeCollapsed(!value);
      return !value;
    });
    setPoppedOut(false);
  };
  const clickTab = (id: RibbonTab) => {
    if (!isEnabledTab(id)) return;
    setSelfTab(id);
    if (!collapsed) {
      onTabChange(id);
      return;
    }
    onTabChange(id);
    // 已经临时展开的又是这一页：再点一下收回去
    setPoppedOut((open) => !(open && id === activeTab));
  };
  // 目标面板挂载后打开原下拉或窗口，分体按钮只触发箭头。
  const [searchMenu, setSearchMenu] = useState<{ id: string }>();
  useLayoutEffect(() => {
    if (!searchMenu) return;
    const control = activePanel.current?.querySelector<HTMLElement>(
      `[data-search-command="${searchMenu.id}"]`,
    );
    const trigger = control instanceof HTMLButtonElement
      ? control
      : control?.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"], button[aria-haspopup="listbox"]');
    if (!trigger || trigger.disabled) return;
    trigger.focus();
    if (trigger.getAttribute("aria-expanded") !== "true") trigger.click();
  }, [searchMenu]);
  const navigateFromSearch = (tab: RibbonTabId, menu?: string) => {
    setSelfTab(tab);
    setSearchMenu(menu ? { id: menu } : undefined);
    setPoppedOut(collapsed && !!menu);
    onTabChange(tab);
  };
  const onActionClick = (event: MouseEvent<HTMLDivElement>) => {
    if (!poppedOut) return;
    const control = (event.target as Element).closest<HTMLElement>(ACTIONABLE);
    // 选项卡自己处理展开 / 收回；最小化按钮改变的是最小化状态
    if (
      control?.closest(
        "[role='tablist'], [data-ribbon-collapse], [data-pinned], [data-pin-control], [aria-modal=true]",
      )
    )
      return;
    if (!control || control.hasAttribute("aria-haspopup")) return;
    // 等子命令提交后再检查模态窗口，不能在同一次点击里先卸载它的宿主。
    const panel = activePanel.current;
    const keyboard = event.detail === 0 && panel?.contains(control);
    queueMicrotask(() => {
      if (!panel || panel !== activePanel.current ||
          document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      // 只有即将随面板丢失的键盘焦点才回到页签。画布编辑框等外部焦点保持不动。
      if (keyboard && (panel.contains(document.activeElement) || document.activeElement === document.body)) {
        document.getElementById(ribbonId + "-tab-" + activeTab)?.focus({ preventScroll: true });
      }
      setPoppedOut(false);
    });
  };
  /** 临时展开时，顶部栏上的动作（撤销 / 重做）执行完同样收回。 */
  const afterAction = (action: (() => void) | undefined) => () => {
    setPoppedOut(false);
    action?.();
  };
  /** 撤销 / 重做：主体做一步，箭头点开历史下拉（点某一行 = 一次跳到那一步）。没有可列的步骤时箭头禁用。 */
  const historyControls = (
    side: "undo" | "redo",
    label: string,
    menuLabel: string,
    icon: IconName,
    enabled: boolean | undefined,
    step: (() => void) | undefined,
    jump: ((steps: number) => void) | undefined,
  ) => {
    const entries = side === "undo" ? history?.undo : history?.redo;
    return (
      <HistorySplitTrigger
        label={label}
        menuLabel={menuLabel}
        icon={icon}
        disabled={!enabled}
        menuDisabled={!entries?.length}
        onAction={afterAction(step)}
      >
        <HistoryList entries={entries} onJump={(steps) => afterAction(() => jump?.(steps))()} />
      </HistorySplitTrigger>
    );
  };

  const quick = useQuickAccess();
  const shortcuts = quick.render({
    import: <QatButton icon="import" label={t("qat.fileMenu.import")} disabled={!files} onClick={() => files?.pick(true)} />,
    export: <ExportMenuButton />,
    bold: <QuickBold />,
    create: <QatButton icon="pageAdd" label={t("qat.fileMenu.new")} onClick={actions.newDocument} />,
    saveAs: <QatButton icon="saveAs" label={t("qat.fileMenu.saveAs")} disabled={!files} onClick={() => files?.save(true)} />,
    print: <QatButton icon="print" label={t("qat.fileMenu.print")} onClick={actions.print} />,
    undo: historyControls(
      "undo",
      t("qat.undo"),
      t("history.undoOptions"),
      "undo",
      canUndo,
      onUndo,
      onUndoTo,
    ),
    redo: historyControls(
      "redo",
      t("qat.redo"),
      t("history.redoOptions"),
      "redo",
      canRedo,
      onRedo,
      onRedoTo,
    ),
    save: files ? (
      <>
        <QatButton icon="save" label={t("qat.save")} onClick={() => files.save()} />
        <RibbonMenu
          label={t("qat.moreSaveOptions")}
          trigger={SaveOptionsTrigger}
          items={[
            { icon: "save", label: t("qat.fileMenu.saveAs"), onPick: () => files.save(true) },
            { icon: "template", label: t("project.template"), onPick: () => files.manage(true) },
            {
              icon: "historyVersions",
              label: t("project.versions"),
              onPick: () => files.manage(false),
            },
          ]}
        />
      </>
    ) : (
      <>
        <PlannedControl>
          <QatButton icon="save" label={t("qat.save")} disabled />
        </PlannedControl>
        <PlannedControl>
          <QatButton icon="caretDown" label={t("qat.moreSaveOptions")} disabled />
        </PlannedControl>
      </>
    ),
    open: (
      <QatButton
        icon="open"
        label={t("qat.fileMenu.open")}
        disabled={!actions.openDocument}
        onClick={actions.openDocument ?? undefined}
      />
    ),
    versions: (
      <QatButton
        icon="historyVersions"
        label={t("ribbon.historyVersions")}
        disabled={!files}
        onClick={() => files?.manage(false)}
      />
    ),
    find: <QatButton icon="find" label={t("ribbon.find")} onClick={actions.openFindReplace} />,
    present: (
      <QatButton
        icon="slideshowCurrent"
        label={t("ribbon.slideshowFromCurrent")}
        onClick={() => actions.present("current")}
      />
    ),
  });

  return (
    <div ref={rootRef} className="relative shrink-0" onClick={onActionClick}>
      <RibbonHint host={rootRef} />
      <div className="editor-commands flex h-8 items-center whitespace-nowrap bg-secondary">
        <QatButton icon="back" label={t("qat.back")} onClick={afterAction(onBack)} />
        <RibbonMenu label={t("qat.file")} trigger={FileTrigger} popupClassName="p-0 text-menu">
          <FileMenu onOpenSettings={onOpenSettings} onBack={onBack} />
        </RibbonMenu>
        {!quick.below && shortcuts}

        <div
          role="tablist"
          aria-label={t("qat.tabs")}
          className="ml-1 flex h-full shrink-0 items-stretch xl:ml-2"
        >
          {RIBBON_TAB_IDS.map((id) => {
            const label = t(`tabs.${id}`);
            const selected = id === activeTab;
            const disabledTab = DISABLED_TAB_IDS.includes(id);
            return (
              <span
                key={id}
                // 还没开放的选项卡：禁用按钮上的 title 在 WebKit 里不一定显示，提示挂在外层
                title={disabledTab ? t("ribbon.comingSoon") : undefined}
                className="relative flex h-full"
              >
                <button
                  type="button"
                  role="tab"
                  id={ribbonId + "-tab-" + id}
                  tabIndex={selected ? 0 : -1}
                  aria-controls={selected && (!collapsed || poppedOut) ? ribbonId + "-panel-" + id : undefined}
                  aria-selected={selected}
                  aria-disabled={disabledTab || undefined}
                  disabled={disabledTab}
                  onMouseDown={(event) => {
                    // 切到插入页签后，字体符号还要用画布文字里的原选区。
                    if (id === "insert" && event.button === 0 &&
                      document.activeElement?.matches("[data-canvas-viewport] [contenteditable='true']")) {
                      event.preventDefault();
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !isEnabledTab(id)) return;
                    const { key } = event;
                    if (!["ArrowLeft", "ArrowRight", "Home", "End", "ArrowDown"].includes(key)) return;
                    event.preventDefault();
                    event.stopPropagation();
                    if (key === "ArrowDown") {
                      if (collapsed && !poppedOut) {
                        enterOnOpen.current = true;
                        setPoppedOut(true);
                      } else focusFirstCommand(activePanel.current);
                      return;
                    }
                    const count = enabledTabs.length;
                    const step = key === "ArrowLeft" ? -1 : 1;
                    const at = key === "Home" ? 0 : key === "End" ? count - 1
                      : (enabledTabs.indexOf(id) + step + count) % count;
                    const next = enabledTabs[at];
                    if (next !== activeTab) clickTab(next);
                    document.getElementById(ribbonId + "-tab-" + next)?.focus();
                  }}
                  onClick={(event) => {
                    // 切选项卡不算「执行动作」：临时展开的面板正是靠它展开的
                    event.stopPropagation();
                    // 双击的第一次 click 已经切页，第二次不再开关临时面板。
                    if (event.detail < 2) clickTab(id);
                  }}
                  onDoubleClick={(event) => {
                    event.stopPropagation();
                    toggleCollapsed();
                  }}
                  className={cn(
                    "relative flex h-full items-center gap-0.5 px-2 text-xs font-medium text-foreground hover:text-primary",
                    id === "ai" ? "xl:px-1.5" : "xl:px-4",
                    selected && "font-bold text-primary",
                    disabledTab && "text-disabled hover:text-disabled",
                  )}
                >
                  {label}
                  {id === "ai" && (
                    // 角标是装饰：不进选项卡的无障碍名称（否则读成「AIHOT」）
                    <span
                      aria-hidden="true"
                      className="mt-0.5 self-start rounded-r-full rounded-tl-full bg-gradient-to-r from-hero-to to-primary px-1 text-xs font-medium italic lowercase leading-3 text-white"
                    >
                      {t("tabs.aiBadge")}
                    </span>
                  )}
                  {selected && (
                    <span className={cn(
                      "absolute inset-x-2 bottom-0 h-0.5 bg-primary",
                      id === "ai" ? "xl:inset-x-1.5" : "xl:inset-x-4",
                    )} />
                  )}
                </button>
              </span>
            );
          })}
        </div>

        <div className="command-slot ml-3 min-w-14 max-w-search-box flex-1">
          <CommandSearch
            onNavigate={navigateFromSearch}
            context={{
              actions,
              openSettings: () => onOpenSettings?.(),
              goHome: onBack,
              files,
            }}
          />
        </div>

        <div className="ml-auto flex shrink-0 items-center gap-0.5 pl-2 pr-2">
          {/* 导出：图片 / PDF / SVG / 打印的下拉 */}
          {!quick.exportPinned && <ExportMenuButton />}
          <PlannedControl>
            <QatTextButton icon="share" label={t("qat.share")} disabled />
          </PlannedControl>
          <PlannedControl>
            <QatButton icon="send" label={t("qat.send")} disabled />
          </PlannedControl>
          <QatButton
            icon="settings"
            label={t("qat.settings")}
            disabled={!onOpenSettings}
            onClick={onOpenSettings}
          />
          <HelpMenu goHome={onBack} openSettings={onOpenSettings} />
          <button
            type="button"
            data-ribbon-collapse
            title={collapsed ? t("qat.expandRibbon") : t("qat.collapseRibbon")}
            aria-label={collapsed ? t("qat.expandRibbon") : t("qat.collapseRibbon")}
            aria-expanded={!collapsed}
            onClick={toggleCollapsed}
            className="flex h-6 w-6 items-center justify-center rounded-sm text-foreground hover:bg-background"
          >
            <Icon name={collapsed ? "caretDown" : "caretUp"} size={16} />
          </button>
        </div>
      </div>

      {RIBBON_TAB_IDS.map((tab) => {
        const shown = tab === activeTab && (!collapsed || poppedOut);
        if (!shown && !pins.some((pin) => pin.tab === tab)) return null;
        const Content = RIBBON_TAB_CONTENT[tab];
        return (
          <PinnedMenus.Provider
            key={tab}
            value={{ host: rootRef, tab, shown, order, activate, release }}
          >
            <div
              className={cn(
                shown ? "flex h-ribbon border-b border-panel-line bg-background" : "hidden",
                shown && collapsed && "absolute inset-x-0 top-full z-20 shadow-md",
              )}
            >
              {shown && arrows.back}
              <div
                role="tabpanel"
                id={ribbonId + "-panel-" + tab}
                aria-labelledby={ribbonId + "-tab-" + tab}
                ref={shown ? activePanel : undefined}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.defaultPrevented || !(event.target instanceof Element) ||
                    event.target.closest('.ribbon-popup, [role="dialog"], input, textarea, select, [contenteditable]')) return;
                  event.preventDefault();
                  event.stopPropagation();
                  setPoppedOut(false);
                  document.getElementById(ribbonId + "-tab-" + tab)?.focus();
                }}
                data-ribbon-tab={tab}
                hidden={!shown}
                className="flex h-full min-w-0 flex-1 items-stretch overflow-x-auto"
              >
                {Content ? <Content /> : null}
              </div>
              {shown && arrows.next}
            </div>
          </PinnedMenus.Provider>
        );
      })}
      {quick.below && shortcuts}
    </div>
  );
}
