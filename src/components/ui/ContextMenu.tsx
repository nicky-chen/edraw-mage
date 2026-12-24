import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
} from "react";
import { createPortal } from "react-dom";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

/** 普通菜单项：点一下执行并关闭菜单。 */
export interface MenuItem {
  kind: "item";
  id: string;
  label: ReactNode;
  icon?: IconName;
  /** 右端的快捷键提示（已按平台格式化好，如「⌘C」）。 */
  shortcut?: string;
  disabled?: boolean;
  onPreview?: (active: boolean) => void;
  onPick: () => void;
}

/** 勾选项（显示开关这类）：左列是勾选框，`aria-checked` 跟着 `checked`。 */
export interface MenuCheckbox {
  kind: "checkbox";
  id: string;
  label: ReactNode;
  icon?: IconName;
  shortcut?: string;
  disabled?: boolean;
  checked: boolean;
  onPreview?: (active: boolean) => void;
  /** 选中后要做的动作；没有就只是收起菜单（状态由调用方的数据决定）。 */
  onPick?: () => void;
}

/** 子菜单：悬停展开，键盘上按 → 展开、按 ← 收回。 */
export interface MenuSubmenu {
  kind: "submenu";
  id: string;
  label: ReactNode;
  icon?: IconName;
  /** 右端的快捷键提示（如「粘贴 ▸ ⌘V」）：提示的是子菜单里第一项的快捷键。 */
  shortcut?: string;
  disabled?: boolean;
  items: ContextMenuEntry[];
}

export interface MenuSeparator {
  kind: "separator";
}

/** 菜单项；建模型时用 `false` / `null` / `undefined` 表达「这一项现在不出」。 */
export type ContextMenuEntry =
  MenuItem | MenuCheckbox | MenuSubmenu | MenuSeparator | false | null | undefined;

/** 分隔线。 */
export const menuSeparator: MenuSeparator = { kind: "separator" };

export interface ContextMenuProps {
  /** 浮层的无障碍名称：这份菜单是针对什么弹出来的（「图形菜单」「缩放」）。 */
  label: string;
  /** 锚点（视口坐标）：浮层的左上角落在它右下方 1px 处。 */
  anchor: { x: number; y: number };
  items: ContextMenuEntry[];
  /** 关闭：选中一项、点外面、Esc、窗口失焦都会调。 */
  onClose: () => void;
  /** 关闭后把焦点还给谁（画布视口、触发按钮）；不给就不动焦点。 */
  returnFocusTo?: RefObject<HTMLElement>;
}

type Row = MenuItem | MenuCheckbox | MenuSubmenu;

/** 浮层离窗口边缘至少留的间距（px）。 */
const EDGE_MARGIN = 8;
/** 指针从子菜单项挪到同级的别的项上，子菜单等这么久再收（留给斜着挪进子菜单的时间）。 */
const SUBMENU_CLOSE_DELAY = 200;
/** 浮层比触发点让开 1px：随后的松开 / 点击落在下面的元素上，不会落在浮层自己身上。 */
const ANCHOR_INSET = 1;

const ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"]';

/** 菜单自己处理的按键：拦下来，不再往下传给编辑器的快捷键。 */
const HANDLED_KEYS = [
  "ArrowDown",
  "ArrowUp",
  "ArrowLeft",
  "ArrowRight",
  "PageUp",
  "PageDown",
  "Home",
  "End",
  "Enter",
  " ",
  "Escape",
];

function isRow(entry: ContextMenuEntry): entry is Row | MenuSeparator {
  return !!entry && entry.kind !== undefined;
}

/** 去掉条件项之后剩下的行，并收掉多余的分隔线：贴着开头、结尾或另一条分隔线的不画。 */
export function tidyMenuRows(entries: ContextMenuEntry[]): Array<Row | MenuSeparator> {
  const rows: Array<Row | MenuSeparator> = [];
  for (const entry of entries) {
    if (!isRow(entry)) continue;
    if (entry.kind === "separator") {
      const previous = rows[rows.length - 1];
      if (!previous || previous.kind === "separator") continue;
    }
    rows.push(entry);
  }
  while (rows.length > 0 && rows[rows.length - 1].kind === "separator") rows.pop();
  return rows;
}

const itemsOf = (root: HTMLElement | null) =>
  root ? Array.from(root.querySelectorAll<HTMLElement>(ITEM_SELECTOR)) : [];

/** 焦点挪到 `active` 的下 / 上一项（跳过不可用的项，到头绕回另一头）；`active` 为空就是第一 / 最后一项。 */
function focusSibling(root: HTMLElement | null, active: Element | null, step: 1 | -1) {
  const items = itemsOf(root);
  const at = active instanceof HTMLElement ? items.indexOf(active) : step === 1 ? -1 : items.length;
  for (let hop = 1; hop <= items.length; hop++) {
    const next = items[(((at + step * hop) % items.length) + items.length) % items.length];
    if (next.getAttribute("aria-disabled") !== "true") {
      next.focus();
      return;
    }
  }
}

/** 聚焦这一层里 `data-menu-id` 等于 `id` 的那一项。 */
function focusRow(root: HTMLElement | null, id: string) {
  itemsOf(root)
    .find((item) => item.dataset.menuId === id)
    ?.focus();
}

type Anchor = { kind: "point"; x: number; y: number } | { kind: "beside"; element: Element };

/** 打开着的子菜单：哪一项、贴着它的哪儿展开、展开后焦点进不进去（键盘展开才进）。 */
interface OpenSubmenu {
  id: string;
  element: Element;
  focus: boolean;
}

interface LevelProps {
  /** 这一层 `role="menu"` 的无障碍名称。 */
  name: string | undefined;
  items: ContextMenuEntry[];
  anchor: Anchor;
  /** 关掉整份菜单（连同所有层级）。 */
  closeAll: () => void;
  /** 关掉自己这一层（Esc / ←），焦点还给上一级的那一项；最外层没有。 */
  closeLevel?: () => void;
  /** 挂上之后焦点进第一项（最外层、键盘展开的子菜单）；悬停展开的不抢焦点。 */
  focusOnMount: boolean;
  /** 指针进了这一层：上一层挂起的「移开就收」作废。 */
  onEnter?: () => void;
}

const ROW_CLASS =
  "flex h-8 w-full items-center gap-2 rounded-sm px-2 text-left text-xs outline-none";

function MenuRow({
  row,
  leading,
  opened,
  onHover,
  onPick,
}: {
  row: Row;
  leading: boolean;
  opened: boolean;
  onHover: (row: Row, element: HTMLElement) => void;
  onPick: (row: Row, element: HTMLElement) => void;
}) {
  const disabled = !!row.disabled;
  const submenu = row.kind === "submenu";
  const checkbox = row.kind === "checkbox";
  return (
    <button
      type="button"
      role={checkbox ? "menuitemcheckbox" : "menuitem"}
      aria-description={row.shortcut}
      aria-disabled={disabled || undefined}
      aria-checked={checkbox ? row.checked : undefined}
      aria-haspopup={submenu ? "menu" : undefined}
      aria-expanded={submenu ? opened : undefined}
      data-menu-id={row.id}
      tabIndex={-1}
      onPointerEnter={(event) => {
        onHover(row, event.currentTarget);
        if (!submenu && !disabled) row.onPreview?.(true);
      }}
      onPointerLeave={() => { if (!submenu) row.onPreview?.(false); }}
      onFocus={() => { if (!submenu && !disabled) row.onPreview?.(true); }}
      onBlur={() => { if (!submenu) row.onPreview?.(false); }}
      onClick={(event) => {
        event.stopPropagation();
        onPick(row, event.currentTarget);
      }}
      className={cn(
        ROW_CLASS,
        disabled
          ? "cursor-default text-disabled"
          : "text-foreground hover:bg-accent hover:text-primary focus:bg-accent focus:text-primary",
      )}
    >
      {leading && (
        <span className="flex w-4 shrink-0 items-center justify-center">
          {checkbox ? (
            <span
              aria-hidden="true"
              className={cn(
                "flex h-3 w-3 items-center justify-center rounded-sm border",
                row.checked ? "border-primary bg-primary" : "border-muted-foreground/50",
              )}
            >
              {row.checked && (
                <Icon
                  name="check"
                  size={10}
                  strokeWidth={3.5}
                  className="text-primary-foreground"
                />
              )}
            </span>
          ) : (
            row.icon && (
              <Icon name={row.icon} size={16} className={disabled ? "text-disabled" : undefined} />
            )
          )}
        </span>
      )}
      <span className="whitespace-nowrap">{row.label}</span>
      {row.shortcut && <span aria-hidden="true" className="ml-auto pl-6 text-tertiary">{row.shortcut}</span>}
      {submenu && (
        <span className={cn("flex pl-1.5", !row.shortcut && "ml-auto pl-6")}>
          <Icon name="chevronRight" size={10} className="text-tertiary" />
        </span>
      )}
    </button>
  );
}

function MenuLevel({
  name,
  items,
  anchor,
  closeAll,
  closeLevel,
  focusOnMount,
  onEnter,
}: LevelProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => tidyMenuRows(items), [items]);
  // 左列（图标 / 勾选框）：整份菜单都没有图标也没有勾选项时不出这一列
  const leading = rows.some(
    (row) => row.kind === "checkbox" || (row.kind !== "separator" && !!row.icon),
  );
  const [sub, setSub] = useState<OpenSubmenu | null>(null);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const cancelClose = () => {
    if (closeTimer.current === null) return;
    clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  /** 收掉这一层的子菜单；`refocus`：焦点还给它的父项。 */
  const closeSub = (refocus: boolean) => {
    cancelClose();
    if (!sub) return;
    setSub(null);
    if (refocus) focusRow(rootRef.current, sub.id);
  };
  const open = (row: MenuSubmenu, element: HTMLElement, focus: boolean) => {
    cancelClose();
    setSub((current) =>
      current?.id === row.id && (!focus || current.focus)
        ? current
        : { id: row.id, element, focus },
    );
  };

  // 最新的状态给键盘处理用：监听只在挂上时登记一次，每次提交之后刷新这份快照
  const latest = useRef({ rows, sub, closeSub, closeLevel, closeAll, cancelClose });
  useLayoutEffect(() => {
    latest.current = { rows, sub, closeSub, closeLevel, closeAll, cancelClose };
  });

  // 位置：贴着锚点，伸出窗口右缘 / 下缘就往回收。只动 DOM、不进状态——渲染一次贴一次，
  // 内容变了（打开后才取到的项、子菜单）由尺寸监听再贴一次
  useLayoutEffect(() => {
    const element = rootRef.current;
    if (!element) return;
    const place = () => {
      const width = element.offsetWidth;
      const height = element.offsetHeight;
      let left: number;
      let top: number;
      if (anchor.kind === "beside") {
        // 子菜单贴着父项的右侧、顶边对齐；右边放不下就翻到左侧
        const rect = anchor.element.getBoundingClientRect();
        left =
          rect.right + width > window.innerWidth - EDGE_MARGIN
            ? rect.left - width
            : rect.right;
        top = rect.top;
      } else {
        left = anchor.x + ANCHOR_INSET;
        top = anchor.y + ANCHOR_INSET;
      }
      element.style.left = `${Math.max(EDGE_MARGIN, Math.min(left, window.innerWidth - EDGE_MARGIN - width))}px`;
      element.style.top = `${Math.max(EDGE_MARGIN, Math.min(top, window.innerHeight - EDGE_MARGIN - height))}px`;
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(element);
    // 先移动父菜单，再从当前父项读取子菜单锚点。
    let frame = 0;
    const resize = () => {
      place();
      if (anchor.kind === "beside") {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(place);
      }
    };
    window.addEventListener("resize", resize);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", resize);
      if (frame) cancelAnimationFrame(frame);
    };
  });

  useLayoutEffect(() => {
    if (focusOnMount) focusSibling(rootRef.current, null, 1);
  }, [focusOnMount]);

  // 键盘：↑ ↓ Home End 移动、→ 展开子菜单、← 收回上一级、Enter / Space 激活、Esc 关最上面的一层。
  // 挂在 document 的捕获阶段并截断传播：菜单开着时方向键不会变成编辑器的微调、Esc 不会清掉选择。
  // 只认落在本层里的按键——子菜单是独立的一层，各有各的处理。
  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const root = rootRef.current;
      const active = document.activeElement;
      if (!root || !active || !root.contains(active)) return;
      const { rows, sub, closeSub, closeLevel, closeAll, cancelClose } = latest.current;
      if (event.key === "Tab") {
        closeAll();
        return;
      }
      if (!HANDLED_KEYS.includes(event.key)) return;
      event.preventDefault();
      event.stopPropagation();
      switch (event.key) {
        case "ArrowDown":
          closeSub(false);
          focusSibling(root, active, 1);
          break;
        case "ArrowUp":
          closeSub(false);
          focusSibling(root, active, -1);
          break;
        case "PageDown":
        case "PageUp": {
          closeSub(false);
          const enabled = itemsOf(root).filter(item => item.getAttribute("aria-disabled") !== "true");
          const at = enabled.indexOf(active as HTMLElement);
          const count = Math.max(1, Math.floor(root.clientHeight / (active.clientHeight || 32)) - 1);
          const next = at + (event.key === "PageDown" ? count : -count);
          enabled[Math.max(0, Math.min(next, enabled.length - 1))]?.focus();
          break;
        }
        case "Home":
          closeSub(false);
          focusSibling(root, null, 1);
          break;
        case "End":
          closeSub(false);
          focusSibling(root, null, -1);
          break;
        case "ArrowRight": {
          const id = active.closest<HTMLElement>("[data-menu-id]")?.dataset.menuId;
          const row = rows.find(
            (candidate): candidate is Row => candidate.kind !== "separator" && candidate.id === id,
          );
          if (row?.kind === "submenu" && !row.disabled) {
            cancelClose();
            setSub({ id: row.id, element: active, focus: true });
          }
          break;
        }
        case "ArrowLeft":
          closeLevel?.();
          break;
        case "Enter":
        case " ":
          if (active.getAttribute("aria-disabled") !== "true") (active as HTMLElement).click();
          break;
        case "Escape":
          // 悬停展开着的子菜单先收它；本层是子菜单就关本层；都没有才关整份菜单
          if (sub) closeSub(true);
          else if (closeLevel) closeLevel();
          else closeAll();
          break;
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => document.removeEventListener("keydown", onKey, true);
  }, []);

  const hover = (row: Row, element: HTMLElement) => {
    if (row.kind === "submenu" && !row.disabled) open(row, element, false);
    else if (sub && closeTimer.current === null)
      closeTimer.current = setTimeout(() => closeSub(false), SUBMENU_CLOSE_DELAY);
  };
  const pick = (row: Row, element: HTMLElement) => {
    if (row.disabled) return;
    if (row.kind === "submenu") {
      // 悬停后第一次点击只接管焦点，避免鼠标按下前的 pointerenter 抵消本次展开。
      if (sub?.id === row.id && sub.focus) closeSub(true);
      else open(row, element, true);
      return;
    }
    closeAll();
    row.onPick?.();
  };

  const submenu = sub
    ? rows.find((row): row is MenuSubmenu => row.kind === "submenu" && row.id === sub.id)
    : undefined;
  return (
    <>
      <div
        ref={rootRef}
        role="menu"
        aria-label={name}
        style={{
          position: "fixed",
          maxHeight: `calc(100vh - ${2 * EDGE_MARGIN}px)`,
          maxWidth: `calc(100vw - ${2 * EDGE_MARGIN}px)`,
          overflow: "auto",
          overscrollBehavior: "contain",
        }}
        onScroll={() => { if (sub) closeSub(false); }}
        className="z-50 min-w-32 rounded-md border border-border bg-background p-1 text-xs text-foreground shadow-lg"
        onPointerEnter={onEnter}
      >
        {rows.map((row, index) =>
          row.kind === "separator" ? (
            <div
              key={`separator-${index}`}
              role="separator"
              className="-mx-1 my-1 h-px bg-border"
            />
          ) : (
            <MenuRow
              key={row.id}
              row={row}
              leading={leading}
              opened={sub?.id === row.id}
              onHover={hover}
              onPick={pick}
            />
          ),
        )}
      </div>
      {sub && submenu && (
        <MenuLevel
          name={typeof submenu.label === "string" ? submenu.label : name}
          items={submenu.items}
          anchor={{ kind: "beside", element: sub.element }}
          closeAll={closeAll}
          closeLevel={() => closeSub(true)}
          focusOnMount={sub.focus}
          onEnter={cancelClose}
        />
      )}
    </>
  );
}

/** 浮层里的指针 / 点击事件不往外冒：React 的事件跟着组件树走（哪怕挂到了 body 下），
 *  不拦的话画布会把菜单里的按下当成画布上的按下。右键在菜单里也不弹网页的默认菜单。 */
function stopPropagation(event: SyntheticEvent) {
  event.stopPropagation();
}

/**
 * 右键菜单 / 下拉菜单的浮层（业务无关的菜单原语）：挂在 body 下、`position: fixed`，贴着锚点的
 * 右下方；伸出窗口就往回收。打开后焦点进第一个可用项，↑ ↓ Home End 移动、→ ← 进出子菜单、
 * Enter / Space 激活；Esc 只关菜单（按键在 document 的捕获阶段截断，不传给别的快捷键）。
 * 选中一项、点外面（那一下事件照常传给底下的元素）、窗口失焦都会关闭。
 */
export function ContextMenu({ label, anchor, items, onClose, returnFocusTo }: ContextMenuProps) {
  const hostRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (hostRef.current?.contains(event.target as Node)) return;
      onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  // 关掉之后把焦点还给触发处（画布视口 / 触发按钮）；不让浏览器为聚焦而滚动
  useEffect(() => {
    const target = returnFocusTo;
    return () => {
      // 同一次点击可能已经挂载了确认框或行内输入框，不能把焦点抢回菜单外。
      if (document.activeElement === document.body) target?.current?.focus({ preventScroll: true });
    };
  }, [returnFocusTo]);

  return createPortal(
    <div
      ref={hostRef}
      data-context-menu=""
      onPointerDown={stopPropagation}
      onPointerUp={stopPropagation}
      onPointerMove={stopPropagation}
      onPointerOver={stopPropagation}
      onPointerOut={stopPropagation}
      onClick={stopPropagation}
      onDoubleClick={stopPropagation}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
      }}
    >
      <MenuLevel
        name={label}
        items={items}
        anchor={{ kind: "point", x: anchor.x, y: anchor.y }}
        closeAll={onClose}
        focusOnMount
      />
    </div>,
    document.body,
  );
}

/**
 * 「点按钮弹菜单」的锚点状态：关着就贴着按钮的左下角打开；按下时菜单已经开着，这次点击只是把它关掉
 * （点外面会先关菜单，不记这一下的话随后的 click 又会把它打开）。
 */
export function useContextMenuAnchor() {
  const [anchor, setAnchor] = useState<{ x: number; y: number } | null>(null);
  const openAtPress = useRef(false);
  const close = useCallback(() => setAnchor(null), []);
  return {
    anchor,
    open: anchor !== null,
    close,
    /** 在给定的屏幕坐标打开（右键菜单落在指针处）。 */
    openAt: (point: { x: number; y: number }) => setAnchor(point),
    /** 触发按钮的 pointerdown：记下这时菜单开没开。 */
    onPress: () => {
      openAtPress.current = anchor !== null;
    },
    /** 触发按钮的 click：贴着按钮的左下角弹出；按下时开着的就是把它关掉。 */
    toggle: (trigger: HTMLElement) => {
      if (openAtPress.current) {
        openAtPress.current = false;
        close();
        return;
      }
      const rect = trigger.getBoundingClientRect();
      setAnchor({ x: rect.left, y: rect.bottom });
    },
  };
}
