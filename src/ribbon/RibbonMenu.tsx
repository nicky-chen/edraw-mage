import { pageEntry, revealMenuEntry } from "./menuNavigation";
import { cancelBranchHover, followBranch } from "./branchHover";
import { createPortal } from "react-dom";
import type { RibbonTabId } from "@/lib/editorActions";
import { Pin, PinOff } from "lucide-react";
import {
  Fragment,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  type RefObject,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from "react";

import { useTranslation } from "react-i18next";

import { Icon, type IconName } from "@/components/icons/Icon";
import { ColorSwatch, SwatchGrid } from "@/components/SwatchGrid";
import { cn } from "@/lib/utils";

import { BigButton, MediumButton, SmallButton } from "./RibbonControls";

/** 菜单里的分隔线。 */
export interface RibbonMenuSeparator {
  separator: true;
}

interface RibbonMenuItem {
  label: string;
  onPick: () => void;
  /** 当前值：在列表里高亮。 */
  active?: boolean;
  /** 复选项：左侧打勾；没勾时留一个勾位。 */
  checked?: boolean;
  /** 左侧的图标（图标库里的名字）。 */
  icon?: IconName;
  /** 左侧自绘的图标（不在图标库里的），与 `icon` 二选一。 */
  iconNode?: ReactNode;
  disabled?: boolean;
  /** 鼠标悬浮时随命令名称显示的快捷键。 */
  shortcut?: string;
}

/** 菜单条目：菜单项或分隔线。 */
export type RibbonMenuEntry = RibbonMenuItem | RibbonMenuSeparator;

/** 菜单里的一条分隔线。 */
export function menuSeparator(): RibbonMenuSeparator {
  return { separator: true };
}

const isSeparator = (entry: RibbonMenuEntry): entry is RibbonMenuSeparator =>
  "separator" in entry && entry.separator === true;

/** 浮层内容的收起回调：色板、选项这类自定义内容取值后经它收起（与列表项一致）。 */
const CloseMenu = createContext<() => void>(() => {});

/** 给功能区其他文件里的自定义浮层内容用：取值后收起菜单（如阴影选择器）。 */
export function useCloseRibbonMenu() {
  return useContext(CloseMenu);
}

/** 浮层与窗口边缘至少留的间距。 */
const POPUP_MARGIN = 8;

/**
 * 方向键能落上去的项：没禁用的按钮与输入框（菜单项、单选项、色块、滑杆都在内）。
 * 置灰的「即将推出」项带着 `aria-disabled`，跳过。
 */
const NAVIGABLE =
  'button:not([data-pin-control]):not(:disabled):not([aria-disabled="true"]), input:not(:disabled):not([aria-disabled="true"]), select:not(:disabled)';

/** 只算按钮（不含输入框）：搜索框要把焦点交给「第一项」时用。 */
const NAVIGABLE_ITEM = 'button:not([data-pin-control]):not(:disabled):not([aria-disabled="true"])';

/** 触发器组件的入参：菜单状态 + 无障碍名称；默认触发器还带图标与纯图标模式。 */
export interface RibbonMenuTriggerProps {
  label: string;
  disabled?: boolean;
  open: boolean;
  toggle: () => void;
  icon?: IconName;
  iconOnly?: boolean;
  /** 一句说明：触发器的悬浮提示是「名称：说明」。 */
  description?: string;
}

/** 默认触发器：带下拉箭头的小按钮。 */
function ButtonTrigger({
  label,
  disabled,
  open,
  toggle,
  icon = "caretDown",
  iconOnly = false,
  description,
}: RibbonMenuTriggerProps) {
  return (
    <SmallButton
      icon={icon}
      label={label}
      menu
      iconOnly={iconOnly}
      disabled={disabled}
      active={open}
      expanded={open}
      description={description}
      onClick={toggle}
    />
  );
}

/** 将已固定菜单的 DOM 放在选项卡外，保留所属页的动作和选择上下文。 */
export const PinnedMenus = createContext<{
  host: RefObject<HTMLDivElement>;
  tab: RibbonTabId;
  shown: boolean;
  order: readonly string[];
  activate: (id: string, tab: RibbonTabId) => void;
  release: (id: string) => void;
} | null>(null);

/**
 * 功能区下拉菜单：触发器（小按钮或自定义组件）点开是浮层。浮层用 fixed 定位——功能区选项卡面板
 * 为了横向滚动开了 overflow，绝对定位的浮层会被裁掉。点外面 / Esc / 选中一项后收起；
 * 靠近窗口右缘或下缘时自动往回收。
 *
 * 键盘：打开时焦点落到第一项（或带 `data-autofocus` 的控件），上下方向键在菜单项之间循环，
 * Esc 收起并把焦点还给触发器；开着的时候方向键归菜单，不再挪动画布上的元素。
 *
 * 锚点与开合共用状态，隐藏的选项卡只保留固定面板。
 */
export function RibbonMenu<T extends RibbonMenuTriggerProps = RibbonMenuTriggerProps>({
  label,
  icon,
  disabled,
  items,
  children,
  iconOnly = false,
  trigger,
  triggerProps,
  searchCommand,
  onOpen,
  popupClassName,
  keepTriggerFocus = false,
  pinTitle,
  align = "start",
  description,
}: {
  label: string;
  /** 默认触发器（小按钮）的图标；给了 `trigger` 时不需要。 */
  icon?: IconName;
  disabled?: boolean;
  /** 一句说明：触发器的悬浮提示是「名称：说明」（悬浮提示要求每个按钮都有）。 */
  description?: string;
  /** 菜单条目：点一下执行并收起；分隔线画一条横线。 */
  items?: RibbonMenuEntry[];
  popupClassName?: string;
  /** 搜索等可输入触发器展开时继续接收键盘输入。 */
  keepTriggerFocus?: boolean;
  pinTitle?: string;
  align?: "start" | "end";
  /** 自定义浮层内容（色板、线宽这类非列表内容）。 */
  children?: ReactNode;
  /** 默认触发器只显示图标。 */
  iconOnly?: boolean;
  /** 自定义触发器组件（下拉框样式的字体 / 字号）。 */
  trigger?: ComponentType<T>;
  /** 给自定义触发器的额外入参（当前值、宽度）。 */
  triggerProps?: Omit<T, keyof RibbonMenuTriggerProps>;
  searchCommand?: string;
  /** 浮层每次打开时调用（按需取数据，如字体列表）。 */
  onOpen?: () => void;
}) {
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
  const { t } = useTranslation();
  const [pinned, setPinned] = useState(false);
  const pins = useContext(PinnedMenus);
  const id = useId();
  const release = pins?.release;
  const activate = pins?.activate;
  const tab = pins?.tab;
  const moved = useRef<{ x: number; y: number } | null>(null);
  const fromEnd = useRef(false);
  const dragOrigin = useRef<{ dx: number; dy: number } | null>(null);
  const isOpen = anchor !== null;
  if (pins?.shown === false && isOpen && !pinned) setAnchor(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const dismiss = useCallback(() => {
    setAnchor(null);
    setPinned(false);
    moved.current = null;
    dragOrigin.current = null;
    fromEnd.current = false;
  }, []);
  useLayoutEffect(() => {
    if (!pinned || !isOpen || !tab || !activate || !release) return;
    activate(id, tab);
    return () => release(id);
  }, [id, tab, pinned, isOpen, activate, release]);

  /** 收起；`refocus` 为真时把焦点还给触发器（Esc）。 */
  const close = useCallback(
    (refocus: boolean) => {
      dismiss();
      // 分离按钮有两半：还给它开弹层的那一半（箭头），没有就还给第一个按钮
      if (refocus) {
        (
          rootRef.current?.querySelector<HTMLElement>(
            '[aria-haspopup="menu"],[aria-haspopup="listbox"]',
          ) ?? rootRef.current?.querySelector<HTMLElement>("button")
        )?.focus();
      }
    },
    [dismiss],
  );

  const toggle = () => {
    if (disabled) return;
    if (isOpen) {
      dismiss();
      return;
    }
    const rect = rootRef.current?.getBoundingClientRect();
    setAnchor(rect ? { left: rect.left, top: rect.bottom } : { left: 0, top: 0 });
    onOpen?.();
  };

  useEffect(() => {
    if (!isOpen) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!pinned && !rootRef.current?.contains(event.target as Node)) dismiss();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (
        pinned &&
        !rootRef.current?.contains(event.target as Node) &&
        !popupRef.current?.contains(event.target as Node)
      )
        return;
      // 菜单打开时 Esc 只关菜单：不再冒泡到 window 上的编辑器快捷键（那会连选中一起清掉）
      event.stopPropagation();
      close(true);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!pinned && !rootRef.current?.contains(event.target as Node)) dismiss();
    };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [isOpen, dismiss, close, pinned]);

  // 打开后焦点落到第一项（或带 data-autofocus 的控件）：浮层挂上来的那一刻跑一次
  useLayoutEffect(() => {
    // 浮层要等有了锚点才挂上来
    if (!isOpen || keepTriggerFocus) return;
    const popup = popupRef.current;
    if (!popup) return;
    // 正在画布上编辑文字时不动焦点：编辑框一失焦就把文字提交、退出编辑，
    // 这时从「字体符号」里挑的字符就插不进正在编辑的那段文字了
    if (document.activeElement?.closest("[data-canvas-viewport] [contenteditable='true']")) return;
    // 异步菜单尚无可选项时，让它在取得内容后沿用这次打开的方向。
    if (fromEnd.current) popup.querySelector("[data-menu-pending]")?.setAttribute("data-from-end", "");
    const last = fromEnd.current
      ? Array.from(popup.querySelectorAll<HTMLElement>(NAVIGABLE)).at(-1)
      : null;
    fromEnd.current = false;
    const target =
      last ??
      popup.querySelector<HTMLElement>("[data-autofocus]") ??
      popup.querySelector<HTMLElement>(
        'button:is([role="menuitemradio"][aria-checked="true"],[aria-current="true"],[data-palette-chip][aria-pressed="true"]):not(:disabled):not([aria-disabled="true"])',
      ) ??
      popup.querySelector<HTMLElement>(NAVIGABLE) ??
      popup.querySelector<HTMLElement>("[data-pin-control]") ??
      // 全部只读时仍让键盘进入菜单，Esc 回到分体按钮的箭头。
      popup.querySelector<HTMLElement>('button[role^="menuitem"][aria-disabled="true"]:not(:disabled)');
    target?.focus();
  }, [isOpen,keepTriggerFocus]);

  // 贴边：浮层伸出窗口右缘 / 下缘就直接把样式挪回来（只动 DOM，不进状态）。
  // 打开后才取到的内容（字体列表）把浮层撑大时要再贴一次，所以盯着它的尺寸。
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!isOpen || !popup) return;
    const keepInside = () => {
      const trigger = rootRef.current?.getBoundingClientRect();
      if (!trigger) return;
      const location = pinned ? moved.current : null;
      const rail = !location && rootRef.current?.closest("[data-focus-tools]")?.getBoundingClientRect();
      const menuWidth = popup.offsetWidth;
      const side = rail && rail.right + 4 + menuWidth <= window.innerWidth - POPUP_MARGIN
        ? rail.right + 4
        : rail && rail.left - 4 - menuWidth >= POPUP_MARGIN
        ? rail.left - 4 - menuWidth : undefined;
      // 普通下拉不能为了显示整份列表盖住触发器，短窗保留锚点，内容在内部滚动。
      const below = window.innerHeight - POPUP_MARGIN - trigger.bottom - 2;
      const above = trigger.top - POPUP_MARGIN - 2;
      const upwards = !location && above > below && popup.scrollHeight > below;
      const available = location || side !== undefined ? window.innerHeight - POPUP_MARGIN * 2 : upwards ? above : below;
      popup.style.maxHeight = Math.max(0, available) + "px";
      const { width, height } = popup.getBoundingClientRect();
      const fit = (at: number, extent: number, limit: number) =>
        Math.max(POPUP_MARGIN, Math.min(at, limit - extent - POPUP_MARGIN));
      popup.style.left =
        fit(
          location?.x ?? side ?? (align === "end" ? trigger.right - width : trigger.left),
          width,
          window.innerWidth,
        ) + "px";
      const y = side !== undefined ? trigger.top : upwards ? trigger.top - height - 2 : trigger.bottom + 2;
      popup.style.top = fit(location?.y ?? y, height, window.innerHeight) + "px";
    };
    const resize = () => {
      keepInside();
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && popup.contains(focused)) {
        const branch = focused.closest("[data-cascade]");
        if (branch) {
          const row = branch.parentElement?.querySelector<HTMLElement>(":scope > button");
          if (row) revealMenuEntry(popup, row);
        } else focused.scrollIntoView?.({ block:"nearest", inline:"nearest" });
      }
    };
    resize();
    const observer = new ResizeObserver(keepInside);
    observer.observe(popup);
    if (rootRef.current) observer.observe(rootRef.current);
    window.addEventListener("resize", resize);
    window.addEventListener("scroll", keepInside, true);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      window.removeEventListener("scroll", keepInside, true);
    };
  }, [isOpen, align, pinned]);

  const pick = (onPick: () => void) => {
    if (!pinned) dismiss();
    onPick();
  };

  /** 方向键归菜单：在菜单项之间循环；焦点在输入框里时不抢（那是输入框自己的步进）。 */
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const key = event.key;
    if (key !== "Escape") event.stopPropagation();
    const paging = key === "PageDown" || key === "PageUp";
    if (event.defaultPrevented || (paging && (event.altKey || event.ctrlKey || event.metaKey))) return;
    if (!paging && key !== "ArrowDown" && key !== "ArrowUp" && key !== "Home" && key !== "End") return;

    if (
      event.target instanceof Element &&
      event.target.closest("input, textarea, select, [contenteditable]")
    ) {
      return;
    }
    const branch = (event.target as Element).closest("[data-cascade]");
    const entries = Array.from(
      (branch ?? event.currentTarget).querySelectorAll<HTMLElement>(NAVIGABLE),
    ).filter((el) => !!branch || !el.closest("[data-cascade]"));
    if (entries.length === 0) return;
    event.preventDefault();
    const current = entries.indexOf(document.activeElement as HTMLElement);
    if (paging) {
      const menu = branch ?? event.currentTarget;
      pageEntry(entries, current, menu.clientHeight, key === "PageDown" ? 1 : -1).focus();
      return;
    }
    const last = entries.length - 1;
    const next =
      key === "Home"
        ? 0
        : key === "End"
          ? last
          : key === "ArrowDown"
            ? (current + 1) % entries.length
            : current <= 0
              ? last
              : current - 1;
    entries[next]?.focus();
  };

  const bringForward = () => {
    if (pinned && pins) pins.activate(id, pins.tab);
  };
  const Body = pinned ? "fieldset" : Fragment;
  const popup = anchor && (
    <div
      ref={popupRef}
      data-pinned={pinned || undefined}
      onPointerDownCapture={event => {
        cancelBranchHover(event);
        bringForward();
      }}
      onMouseDown={(event) => {
        // WebKit 按下按钮会把焦点交给外层模态框，触发离开菜单，松开前选项就被卸载。
        if (event.button !== 0 || event.defaultPrevented || !(event.target instanceof Element)) return;
        const button = event.target.closest<HTMLButtonElement>("button:enabled");
        if (!button || !event.currentTarget.contains(button) || !button.closest('[aria-modal="true"]')) return;
        event.preventDefault();
        button.focus({ preventScroll: true });
      }}
      onKeyDownCapture={cancelBranchHover}
      onMouseLeave={cancelBranchHover}
      onMouseMove={(event) => {
        // 菜单项跟着鼠标走，随后按回车或方向键从这一行接续。输入框和色板保留自己的导航。
        if (event.buttons || !(event.target instanceof Element)) return;
        if (followBranch(event)) return;
        const rowSelector = 'button[role^="menuitem"],button[role="option"]';
        const row = event.target.closest<HTMLButtonElement>(rowSelector);
        const current = document.activeElement;
        if (
          !row ||
          row === current ||
          row.disabled ||
          row.getAttribute("aria-disabled") === "true" ||
          !current?.matches(rowSelector) ||
          !event.currentTarget.contains(current)
        )
          return;
        row.focus({ preventScroll: true });
      }}
      onFocusCapture={bringForward}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      style={{
        position: "fixed",
        zIndex: pinned && pins ? 20 + Math.max(0, pins.order.indexOf(id)) : 35,
        left: anchor.left,
        top: anchor.top,
        maxHeight: "calc(100vh - " + POPUP_MARGIN * 2 + "px)",
        maxWidth: "calc(100vw - " + POPUP_MARGIN * 2 + "px)",
      }}
      className={cn(
        "ribbon-popup z-20 w-max min-w-32 overflow-auto overscroll-contain rounded-md bg-background px-1.5 py-2 text-xs text-foreground shadow-md ring-1 ring-border/40",
        popupClassName,
      )}
    >
      {pinTitle && (
        <div
          className={cn(
            "mb-1 flex h-tool-row shrink-0 select-none items-center justify-between border-b border-border px-2 text-menu font-semibold",
            pinned && "cursor-move",
          )}
          onPointerDown={(e) => {
            if (!pinned || e.button !== 0 || (e.target as Element).closest("button")) return;
            e.preventDefault();
            const box = popupRef.current!.getBoundingClientRect();
            dragOrigin.current = { dx: e.clientX - box.left, dy: e.clientY - box.top };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            const delta = dragOrigin.current,
              popup = popupRef.current;
            if (!popup || !delta || !e.currentTarget.hasPointerCapture(e.pointerId)) return;
            const x = Math.max(
              POPUP_MARGIN,
              Math.min(e.clientX - delta.dx, window.innerWidth - popup.offsetWidth - POPUP_MARGIN),
            );
            const y = Math.max(
              POPUP_MARGIN,
              Math.min(
                e.clientY - delta.dy,
                window.innerHeight - popup.offsetHeight - POPUP_MARGIN,
              ),
            );
            moved.current = { x, y };
            popup.style.left = x + "px";
            popup.style.top = y + "px";
          }}
          onLostPointerCapture={() => {
            dragOrigin.current = null;
          }}
        >
          {pinTitle}
          <button
            type="button"
            title={t(pinned ? "color.unpin" : "color.pin")}
            data-pin-control=""
            aria-pressed={pinned}
            className="rounded-sm p-1 hover:bg-menu-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-border"
            onClick={() => {
              if (pinned) {
                moved.current = null;
                close(true);
              } else {
                const box = popupRef.current!.getBoundingClientRect();
                moved.current = { x: box.left, y: box.top };
                setPinned(true);
              }
            }}
          >
            {pinned ? (
              <PinOff size={14} />
            ) : (
              <Pin size={14} fill="currentColor" className="rotate-45" />
            )}
          </button>
        </div>
      )}
      <Body {...(pinned ? { className: "contents", disabled } : {})}>
        {items?.map((item, index) =>
          isSeparator(item) ? (
            <div key={`separator-${index}`} role="separator" className="my-1 h-px bg-border" />
          ) : (
            <button
              key={item.label}
              title={item.shortcut ? item.label + " " + item.shortcut : undefined}
              type="button"
              role="menuitem"
              aria-current={item.active ? "true" : undefined}
              aria-checked={item.checked}
              disabled={item.disabled}
              onClick={() => pick(item.onPick)}
              className={cn(
                "flex h-tool-row w-full items-center gap-1.5 rounded-sm px-3 text-left text-menu hover:bg-menu-hover focus-visible:bg-menu-hover disabled:text-disabled disabled:hover:bg-transparent",
                item.active && "bg-menu-hover",
              )}
            >
              {item.iconNode ? (
                <span
                  className={cn(
                    "flex h-4 w-4 shrink-0 items-center justify-center",
                    item.disabled && "opacity-40",
                  )}
                >
                  {item.iconNode}
                </span>
              ) : item.checked !== undefined ? (
                <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                  {item.checked && <Icon name="check" size={12} strokeWidth={3} />}
                </span>
              ) : item.icon ? (
                <Icon name={item.icon} size={16} />
              ) : null}
              <span className="flex-1 whitespace-nowrap">{item.label}</span>
            </button>
          ),
        )}
        <CloseMenu.Provider
          value={() => {
            if (!pinned) dismiss();
          }}
        >
          {children}
        </CloseMenu.Provider>
      </Body>
    </div>
  );
  // 调用处的 triggerProps 已按 `trigger` 的入参校验过；这里按公共入参渲染，额外入参原样透传
  const Trigger = (trigger ?? ButtonTrigger) as ComponentType<RibbonMenuTriggerProps>;
  return (
    <div
      ref={rootRef}
      data-search-command={searchCommand}
      className="relative"
      onKeyDown={(e) => {
        if (
          isOpen ||
          disabled ||
          !(e.target instanceof HTMLElement) ||
          e.ctrlKey ||
          e.metaKey ||
          e.shiftKey
        )
          return;
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        const target = e.target.closest("button");
        const arrow = e.currentTarget.querySelector<HTMLButtonElement>(
          'button[aria-haspopup="menu"],button[aria-haspopup="listbox"]',
        );
        if (
          !target ||
          !arrow ||
          target.parentElement !== arrow.parentElement ||
          arrow.disabled ||
          target.disabled ||
          target.getAttribute("aria-disabled") === "true"
        )
          return;
        e.preventDefault();
        e.stopPropagation();
        fromEnd.current = e.key === "ArrowUp" && !e.altKey;
        toggle();
      }}
    >
      <Trigger
        label={label}
        disabled={disabled}
        open={isOpen}
        toggle={toggle}
        icon={icon}
        iconOnly={iconOnly}
        description={description}
        {...(triggerProps as object)}
      />
      {pinned && pins?.host.current && popup ? createPortal(popup, pins.host.current) : popup}
    </div>
  );
}

/** 中按钮触发器（工具分组里的「形状」下拉）。 */
export function MediumButtonTrigger({
  label,
  disabled,
  open,
  toggle,
  icon = "shapes",
}: RibbonMenuTriggerProps) {
  return (
    <MediumButton
      icon={icon}
      label={label}
      menu
      disabled={disabled}
      active={open}
      expanded={open}
      onClick={toggle}
    />
  );
}

/** 菜单里的一行小标题（把色板、线宽、线型分段）。 */
export function RibbonMenuHeading({ children }: { children: ReactNode }) {
  return <div className="px-2 pb-0.5 pt-1.5 text-tertiary">{children}</div>;
}

/** 菜单里的长列表（字体、字号）：可滚动，当前值高亮。 */
export function RibbonMenuList<T extends string | number>({
  options,
  value,
  onPick,
}: {
  options: Array<{ value: T; label: string; style?: CSSProperties }>;
  value: T | undefined;
  onPick: (value: T) => void;
}) {
  const close = useContext(CloseMenu);
  return (
    <div role="listbox" className="max-h-64 overflow-y-auto px-1 py-0.5">
      {options.map((option) => (
        <button
          key={String(option.value)}
          type="button"
          role="option"
          aria-selected={option.value === value}
          data-autofocus={option.value === value ? "" : undefined}
          title={option.label}
          style={option.style}
          onClick={() => {
            onPick(option.value);
            close();
          }}
          className={cn(
            "block w-full truncate rounded-sm px-2 py-0.5 text-left hover:bg-accent hover:text-primary",
            option.value === value && "bg-accent text-primary",
          )}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/** 大按钮触发器的额外入参。 */
export interface BigButtonTriggerExtra {
  /**
   * 按下时不抢焦点：浮层里的东西要插进正在编辑的文字框时用（「字体符号」）——
   * 焦点留在编辑框里，字符才插得进光标处。
   */
  keepFocus?: boolean;
}

/** 大按钮触发器（插入·图部件的「容器 / 形状」、页面设置的方向 / 页面大小）：图标在上、标签在下。 */
export function BigButtonTrigger({
  label,
  disabled,
  open,
  toggle,
  icon = "shapes",
  keepFocus = false,
}: RibbonMenuTriggerProps & BigButtonTriggerExtra) {
  const button = (
    <BigButton
      icon={icon}
      label={label}
      menu
      disabled={disabled}
      active={open}
      expanded={open}
      onClick={toggle}
    />
  );
  return keepFocus ? (
    // 按下时的默认行为是把焦点挪到按钮上（编辑框随之失焦提交）：拦下它，点击照常
    <span className="flex" onMouseDown={(event) => event.preventDefault()}>
      {button}
    </span>
  ) : (
    button
  );
}

/** 菜单里的分隔线：把文件弹层这类菜单分段。 */
export function RibbonMenuSeparator() {
  return <div role="separator" className="my-1 h-px bg-border" />;
}

/**
 * 菜单里的一行：图标 + 文案，右侧可带附加内容（子菜单箭头、快捷键）。
 * 禁用的行外面套一层带提示的 `span`——禁用按钮上的 `title` 在 WebKit 里不一定显示；
 * 提示默认是「即将推出」那条统一文案。
 */
export function RibbonMenuRow({
  icon,
  label,
  disabled = false,
  hint,
  trailing,
  onPick,
}: {
  /** 行首图标（16px）；不给就没有。 */
  icon?: ReactNode;
  label: string;
  disabled?: boolean;
  /** 禁用时的提示文案；不给就是「即将推出」。 */
  hint?: string;
  /** 文字右侧的附加内容（如子菜单箭头）。 */
  trailing?: ReactNode;
  /** 点一下执行；禁用的行不给。执行前菜单先收起。 */
  onPick?: () => void;
}) {
  const { t } = useTranslation();
  const close = useContext(CloseMenu);
  const row = (
    <button
      type="button"
      role="menuitem"
      disabled={disabled}
      onClick={() => {
        close();
        onPick?.();
      }}
      className={cn(
        "flex h-8 w-full items-center gap-1.5 rounded-sm px-2 text-left",
        disabled
          ? "text-disabled"
          : "text-foreground hover:bg-menu-hover focus-visible:bg-menu-hover",
      )}
    >
      {icon && <span className="flex w-4 shrink-0 items-center justify-center">{icon}</span>}
      <span className="flex-1 whitespace-nowrap">{label}</span>
      {trailing}
    </button>
  );
  return disabled ? (
    <span title={hint ?? t("ribbon.comingSoon")} className="block">
      {row}
    </span>
  ) : (
    row
  );
}

/**
 * 菜单里的色板，标出当前值：当前色用品牌蓝描边（色块本身只有 1px 边框，分不出高下）。
 * 取值后收起菜单。
 */
export function RibbonMenuSwatchGrid({
  colors,
  value,
  onPick,
}: {
  colors: string[];
  /** 当前色；`null` / `undefined` 表示还没设（没有哪个色块高亮）。 */
  value: string | null | undefined;
  onPick: (color: string) => void;
}) {
  const close = useContext(CloseMenu);
  return (
    <div role="group" className="px-2 py-1">
      <SwatchGrid columns={10} count={colors.length}>
        {colors.map((color) => (
          <ColorSwatch
            key={color}
            color={color}
            active={color === value}
            onPick={(picked) => {
              onPick(picked);
              close();
            }}
          />
        ))}
      </SwatchGrid>
    </div>
  );
}
// ---------------------------------------------------------------------------
// 参考软件式下拉的基础件：分隔线、带图标项、复选项、单选项、搜索框，以及分体按钮触发器。
// 都是浮层里的「内容」：点一下执行并收起；键盘上下在各项之间挪焦点，回车选中，Esc 收起。
// ---------------------------------------------------------------------------

/** 浮层里第一个能点的项（搜索框按回车 / 方向键下时交给它）。 */
function firstNavigableOf(root: HTMLElement): HTMLElement | undefined {
  const menu = root.closest('[role="menu"]');
  return menu?.querySelector<HTMLElement>(NAVIGABLE_ITEM) ?? undefined;
}

/** 菜单项共用的入参。 */
interface RibbonMenuEntryProps {
  label: string;
  /** 悬停提示；不给就是 `label`。 */
  title?: string;
  /** 暂不可用：仍能聚焦、读得出名字与提示，点了没有反应。 */
  disabled?: boolean;
  /** 选中后执行。 */
  onPick: () => void;
}

/** 项的文字之外的图标：图标表里的名字，或自绘的 SVG。 */
function EntryIcon({ icon, iconNode }: { icon?: IconName; iconNode?: ReactNode }) {
  return (
    iconNode ?? (
      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
        {icon && <Icon name={icon} size={16} />}
      </span>
    )
  );
}

/** 复选 / 单选标记前的那个小格子。 */
function EntryMark({ checked, children }: { checked: boolean; children?: ReactNode }) {
  return (
    <span
      className={cn(
        "mx-px flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded-sm border",
        checked
          ? "border-primary bg-primary text-primary-foreground"
          : "border-border bg-background",
      )}
    >
      {children}
    </span>
  );
}

export function MenuCheckMark({ checked }: { checked: boolean | "mixed" }) {
  return (
    <EntryMark checked={!!checked}>
      {checked === "mixed" ? (
        <span aria-hidden className="h-0.5 w-2 bg-primary-foreground" />
      ) : (
        checked && (
          <Icon name="check" size={12} className="text-primary-foreground" strokeWidth={3} />
        )
      )}
    </EntryMark>
  );
}

/** 菜单项共用的外壳：角色、高亮、不可用态、点击即收起。 */
function MenuEntry({
  role,
  label,
  title,
  disabled = false,
  active = false,
  stateAttr,
  children,
  onPick,
}: RibbonMenuEntryProps & {
  role: "menuitem" | "menuitemcheckbox" | "menuitemradio";
  active?: boolean;
  /** `aria-checked`（复选 / 单选项）。 */
  stateAttr?: { "aria-checked": boolean | "mixed" };
  children: ReactNode;
}) {
  const close = useContext(CloseMenu);
  return (
    <button
      type="button"
      role={role}
      aria-current={active ? "true" : undefined}
      tabIndex={disabled ? -1 : undefined}
      {...stateAttr}
      aria-disabled={disabled || undefined}
      title={title ?? label}
      onClick={() => {
        if (disabled) return;
        close();
        onPick();
      }}
      className={cn(
        "flex h-tool-row w-full items-center gap-1.5 whitespace-nowrap rounded-sm px-3 text-left text-menu",
        disabled
          ? "cursor-default text-disabled"
          : "text-foreground hover:bg-menu-hover focus-visible:bg-menu-hover",
        active && !disabled && "bg-menu-hover",
      )}
    >
      {children}
    </button>
  );
}

/** 带图标的菜单项：`active` 高亮（当前工具 / 当前线型）；`disabled` 时仍可聚焦、读得出名字。 */
export function RibbonMenuIconItem({
  label,
  title,
  disabled,
  active,
  icon,
  iconNode,
  onPick,
}: RibbonMenuEntryProps & { active?: boolean; icon?: IconName; iconNode?: ReactNode }) {
  return (
    <MenuEntry
      role="menuitem"
      label={label}
      title={title}
      disabled={disabled}
      active={active}
      onPick={onPick}
    >
      <EntryIcon icon={icon} iconNode={iconNode} />
      <span className="flex-1 truncate">{label}</span>
    </MenuEntry>
  );
}

/** 可勾选的菜单项（拾取模式、重复工具这类开关）。 */
export function RibbonMenuCheckItem({
  label,
  title,
  disabled,
  checked,
  icon,
  iconNode,
  onPick,
}: RibbonMenuEntryProps & { checked: boolean | "mixed"; icon?: IconName; iconNode?: ReactNode }) {
  return (
    <MenuEntry
      role="menuitemcheckbox"
      label={label}
      title={title}
      disabled={disabled}
      onPick={onPick}
      stateAttr={{ "aria-checked": checked }}
    >
      <MenuCheckMark checked={checked} />
      {iconNode ?? (icon && <Icon name={icon} size={16} />)}
      <span className="flex-1 truncate">{label}</span>
    </MenuEntry>
  );
}

/** 单选的菜单项（文本框大小这类多选一）；同一组里用 `checked` 标出当前项。 */
export function RibbonMenuRadioItem({
  label,
  title,
  disabled,
  checked,
  icon,
  iconNode,
  onPick,
}: RibbonMenuEntryProps & { checked: boolean; icon?: IconName; iconNode?: ReactNode }) {
  return (
    <MenuEntry
      role="menuitemradio"
      label={label}
      title={title}
      disabled={disabled}
      active={checked}
      onPick={onPick}
      stateAttr={{ "aria-checked": checked }}
    >
      {!iconNode && !icon && (
        <EntryMark checked={checked}>
          {checked && (
            <Icon name="check" size={12} className="text-primary-foreground" strokeWidth={3} />
          )}
        </EntryMark>
      )}
      {iconNode ?? (icon && <Icon name={icon} size={16} />)}
      <span className="flex-1 truncate">{label}</span>
    </MenuEntry>
  );
}

/**
 * 浮层顶部的过滤输入框：打开即聚焦，输入交给浮层内容去过滤。
 * 回车选中浮层里的第一项，方向键下把焦点交给第一项。
 */
export function RibbonMenuSearch({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  /** 无障碍名称（「搜索」）。 */
  label: string;
  placeholder?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
  }, []);
  return (
    <div className="px-2 pb-1 pt-1">
      <label className="flex h-6 items-center gap-1.5 rounded-sm border border-border px-2 focus-within:border-primary">
        <Icon name="search" size={14} className="text-tertiary" />
        <input
          ref={ref}
          type="search"
          value={value}
          aria-label={label}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            const first = firstNavigableOf(event.currentTarget);
            if (event.key === "Enter" && first) {
              event.preventDefault();
              first.click();
            } else if (event.key === "ArrowDown" && first) {
              event.preventDefault();
              first.focus();
            }
          }}
          className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
        />
      </label>
    </div>
  );
}

/** 分体按钮的尺寸：`icon` 只有 24px 图标（快捷访问栏的撤销 / 重做）、`compact` 16px 图标 + 文字（样式），
 *  `small` 只有 16px 图标，`medium` 20px 图标 + 文字（工具组），`large` 图标在上、文字在下（高 36）。 */
type SplitTriggerSize = "icon" | "compact" | "small" | "medium" | "large" | "design";

/** 分体按钮触发器的入参：菜单状态（`RibbonMenu` 给）+ 主体动作。 */
export interface SplitTriggerProps extends RibbonMenuTriggerProps {
  /** 主体：用当前工具 / 执行当前动作。 */
  onMain: () => void;
  size?: SplitTriggerSize;
  /** 主体此刻是否生效（当前工具）。 */
  active?: boolean;
  /** 主体的无障碍名称；不给就是 `label`。 */
  "aria-label"?: string;
  /** 主体的名称（与 `aria-label` 分开时用：历史按钮的主体是「撤销」、箭头是「撤销历史」）。 */
  mainLabel?: string;
  /** 主体单独禁用（箭头还可以点开看历史）。 */
  mainDisabled?: boolean;
  /** 箭头单独禁用（历史按钮：没有可列的步骤时只禁箭头）；`disabled` 仍然管两半。 */
  arrowDisabled?: boolean;
  /** 箭头的无障碍名称（「更多选项」这类文案）；不给就是 `label`。 */
  arrowLabel?: string;
  /** 自绘图标（图标表里没有的）；给了就不用 `icon`。 */
  iconNode?: ReactNode;
  /** 图标下方的色条（样式分离按钮）：undefined 不画、null 画「无颜色」。 */
  indicator?: string | null;
  /** 一句说明（悬浮提示「名称：说明」）。 */
  description?: string;
  /** 外面套一圈描边（悬停 / 打开时显示）——样式分离按钮用它把自己与相邻控件分开。 */
  framed?: boolean;
}

const SPLIT_SIZES: Record<
  SplitTriggerSize,
  { frame: string; icon: number; body: string; arrow: string; label: boolean }
> = {
  design: {
    frame: "design-split h-design-action flex-col rounded-md hover:bg-menu-hover",
    icon: 20,
    body: "flex-1 flex-col gap-2 px-2 pt-1.5 leading-4",
    arrow: "h-3 items-start rounded-b-md hover:bg-border",
    label: true,
  },
  icon: { frame: "h-6", icon: 16, body: "w-6 justify-center px-0", arrow: "w-4", label: false },
  compact: {
    frame: "h-6",
    icon: 16,
    body: "gap-1 pl-1.5 pr-1",
    arrow: "w-5",
    label: true,
  },
  small: { frame: "h-6", icon: 16, body: "w-7 justify-center px-0", arrow: "w-4", label: false },
  medium: { frame: "h-7", icon: 20, body: "gap-1 px-1.5", arrow: "w-4", label: true },
  large: {
    frame: "h-9",
    icon: 20,
    body: "flex-1 flex-col justify-center gap-0 px-1.5",
    arrow: "w-4",
    label: true,
  },
};

/** 分离按钮图标下方的色条：有颜色是一根实色条，「无颜色」是一根带斜线的空条。 */
export function ColorBar({ color }: { color?: string }) {
  if (!color) {
    return (
      <svg viewBox="0 0 16 3" width={16} height={3} aria-hidden="true">
        <rect
          x="0.5"
          y="0.5"
          width="15"
          height="2"
          className="fill-background stroke-muted-foreground"
        />
        <path d="M2 2.5 4 0.5" className="stroke-muted-foreground" strokeWidth="1" />
      </svg>
    );
  }
  return (
    <span
      data-color-bar
      className="block h-0.5 w-4 shrink-0 rounded-sm"
      style={{ backgroundColor: color }}
    />
  );
}

/**
 * 分体按钮：主体执行当前动作（用当前工具、粘贴、套用上次使用的样式、撤销一步），右侧的箭头点开下拉。
 * 直接当 `RibbonMenu` 的 `trigger` 用（`open` / `toggle` 由它给）：箭头带 `aria-haspopup="menu"`，
 * 主体不带；主体用 `aria-pressed` 表示「当前就是它」。所有分体按钮（工具、样式、撤销历史）都是这一个实现。
 */
export function SplitTrigger({
  label,
  disabled,
  open,
  toggle,
  icon,
  iconNode,
  onMain,
  size = "medium",
  active = false,
  mainLabel,
  mainDisabled,
  arrowDisabled,
  arrowLabel,
  indicator,
  description,
  framed = false,
  ...rest
}: SplitTriggerProps) {
  const { t } = useTranslation();
  const spec = SPLIT_SIZES[size];
  const vertical = size === "design";
  const bodyLabel = mainLabel ?? rest["aria-label"] ?? label;
  const arrow = arrowLabel ?? (size === "compact" ? t("ribbon.moreOptions", { label }) : label);
  const triggerState = (on: boolean) =>
    on ? "bg-accent text-primary hover:bg-accent" : "text-foreground hover:bg-secondary";
  return (
    <span
      data-open={open}
      data-split={size}
      className={cn(
        "inline-flex items-stretch align-top",
        spec.frame,
        vertical && (active || open) && "bg-menu-hover",
        framed &&
          "rounded-md border border-transparent hover:border-border data-[open=true]:border-border",
        disabled && "text-disabled",
      )}
    >
      <button
        type="button"
        title={description ? undefined : bodyLabel}
        aria-description={description}
        aria-label={bodyLabel}
        aria-pressed={active}
        disabled={disabled || mainDisabled}
        onClick={() => {
          if (open) toggle();
          onMain();
        }}
        className={cn(
          "flex items-center text-xs",
          !vertical && "rounded-l-md",
          spec.body,
          disabled || mainDisabled ? "text-disabled" : !vertical && triggerState(active),
        )}
      >
        {indicator === undefined ? (
          (iconNode ??
          (icon && <Icon name={icon} size={spec.icon} className={cn((disabled || mainDisabled) && "opacity-50")} />))
        ) : (
          <span className="flex h-4 w-4 flex-col items-center justify-center gap-px">
            <Icon name={icon ?? "caretDown"} size={14} className={cn(disabled && "opacity-50")} />
            <ColorBar color={indicator ?? undefined} />
          </span>
        )}
        {spec.label && <span className="whitespace-nowrap">{label}</span>}
      </button>
      {framed && <span className="my-1 w-px bg-transparent" aria-hidden="true" />}
      <button
        type="button"
        title={description ? undefined : arrow}
        aria-description={description}
        aria-label={arrow}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled || arrowDisabled}
        onClick={toggle}
        className={cn(
          "flex justify-center text-xs",
          !vertical && "items-center rounded-r-md",
          spec.arrow,
          disabled || arrowDisabled ? "text-disabled" : !vertical && triggerState(open),
        )}
      >
        <Icon name="menuTriangle" size={10} className={disabled || arrowDisabled ? "text-disabled" : "text-tertiary"} />
      </button>
    </span>
  );
}

/**
 * 分体按钮（快捷访问栏的撤销 / 重做）：主体是 24×24 的图标按钮（与相邻的快捷栏图标按钮同规格），
 * 执行一步；右侧 16 宽的箭头点开历史下拉——浮层与功能区下拉菜单是同一套（点外面 / Esc / 选中后收起），
 * 左缘对齐主体。`menuDisabled` 是箭头的禁用态（没有可列的步骤）。
 */
export function HistorySplitTrigger({
  label,
  menuLabel,
  icon,
  disabled,
  menuDisabled,
  onAction,
  children,
}: {
  /** 主体的名称（「撤销」「重做」）。 */
  label: string;
  /** 箭头与浮层的无障碍名称（「撤销历史」）。 */
  menuLabel: string;
  icon: IconName;
  /** 主体禁用。 */
  disabled?: boolean;
  /** 箭头禁用：没有可列出的步骤。 */
  menuDisabled?: boolean;
  /** 点主体：撤销 / 重做一步（与快捷键相同）。 */
  onAction?: () => void;
  /** 浮层内容（历史列表）。 */
  children?: ReactNode;
}) {
  return (
    <RibbonMenu
      label={menuLabel}
      icon={icon}
      trigger={SplitTrigger}
      triggerProps={{
        size: "icon",
        mainLabel: label,
        mainDisabled: disabled,
        arrowDisabled: menuDisabled,
        arrowLabel: menuLabel,
        onMain: onAction ?? (() => undefined),
      }}
    >
      {children}
    </RibbonMenu>
  );
}
