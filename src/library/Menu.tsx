import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";

import { Icon, type IconName } from "@/components/icons/Icon";

/** 菜单里的一项：点一下（或回车）执行 `onSelect`。 */
export interface MenuItem {
  id: string;
  label: string;
  icon?: IconName;
  onSelect: () => void;
}

/** 浮层离窗口边缘至少留这么多（px）。 */
const POPUP_MARGIN = 8;

const itemsOf = (popup: HTMLElement | null) =>
  Array.from(popup?.querySelectorAll<HTMLButtonElement>("[role='menuitem']") ?? []);

/**
 * 菜单浮层：符号库面板里的小菜单（「管理」下拉、符号的右键菜单）。`library` 不能依赖 `ribbon`，
 * 所以这里是一份局部实现，行为与功能区的下拉对齐——fixed 定位（面板里开了 overflow 的滚动区裁不掉它）、
 * 靠近窗口右缘 / 下缘自动往回收、点外面收起、Esc 收起并把焦点还给触发它的控件、上下键在各项间移动。
 */
export function MenuPopup({
  label,
  items,
  left,
  top,
  onClose,
  returnFocusTo,
}: {
  /** 无障碍名称：这个菜单是干什么的。 */
  label: string;
  items: readonly MenuItem[];
  /** 浮层左上角在视口里的位置（px）。 */
  left: number;
  top: number;
  /** 收起浮层（点外面、Esc、选中一项、焦点离开之后）。 */
  onClose: () => void;
  /** 收起后焦点回到哪（触发它的按钮）。点外面收起时不动焦点。 */
  returnFocusTo: () => HTMLElement | null;
}) {
  const popupRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => {
    onClose();
    returnFocusTo()?.focus();
  }, [onClose, returnFocusTo]);

  // 打开时焦点落到第一项：之后的上下键、回车、Esc 都在浮层里处理
  useEffect(() => {
    itemsOf(popupRef.current)[0]?.focus();
  }, []);

  // 点外面收起：焦点跟着点击走，不抢
  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (!popupRef.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [onClose]);

  // 贴边：浮层伸出窗口右缘 / 下缘就直接把样式挪回来（只动 DOM，不进状态）
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!popup) return;
    const box = popup.getBoundingClientRect();
    popup.style.left = `${Math.max(POPUP_MARGIN, Math.min(left, window.innerWidth - POPUP_MARGIN - box.width))}px`;
    popup.style.top = `${Math.max(POPUP_MARGIN, Math.min(top, window.innerHeight - POPUP_MARGIN - box.height))}px`;
  }, [left, top]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const items = itemsOf(popupRef.current);
    const at = items.findIndex((item) => item === document.activeElement);
    const focus = (index: number) => items[(index + items.length) % items.length]?.focus();
    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        focus(at + 1);
        break;
      case "ArrowUp":
        event.preventDefault();
        focus(at - 1);
        break;
      case "Home":
        event.preventDefault();
        focus(0);
        break;
      case "End":
        event.preventDefault();
        focus(items.length - 1);
        break;
      case "Escape":
        // 只关菜单：不再冒泡到 window 上的编辑器快捷键（那会连选中一起清掉）
        event.preventDefault();
        event.stopPropagation();
        close();
        break;
      default:
    }
  };

  return (
    <div
      ref={popupRef}
      role="menu"
      aria-label={label}
      style={{ position: "fixed", left, top }}
      onKeyDown={onKeyDown}
      // 焦点离开浮层（Tab 走了）：收起，不抢焦点
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
      className="z-50 min-w-32 rounded-md border border-border bg-background p-1 text-xs text-foreground shadow-lg"
    >
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          onClick={() => {
            close();
            item.onSelect();
          }}
          className="flex w-full items-center gap-1.5 rounded-sm px-2 py-1 text-left hover:bg-accent hover:text-primary"
        >
          {item.icon && <Icon name={item.icon} size={14} />}
          {item.label}
        </button>
      ))}
    </div>
  );
}

/**
 * 带触发按钮的下拉菜单：点按钮（或在其上按下箭头键）展开，浮层贴着按钮下沿。
 */
export function DropdownMenu({
  label,
  icon,
  items,
}: {
  label: string;
  icon: IconName;
  items: readonly MenuItem[];
}) {
  const [anchor, setAnchor] = useState<{ left: number; top: number } | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setAnchor(null), []);

  const open = () => {
    const rect = triggerRef.current?.getBoundingClientRect();
    setAnchor(
      rect ? { left: rect.left, top: rect.bottom } : { left: POPUP_MARGIN, top: POPUP_MARGIN },
    );
  };

  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={anchor !== null}
        onClick={() => (anchor ? setAnchor(null) : open())}
        onKeyDown={(event) => {
          if (event.key !== "ArrowDown" || anchor) return;
          event.preventDefault();
          open();
        }}
        className="flex items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:bg-secondary"
      >
        <Icon name={icon} size={14} />
        {label}
        <Icon name="caretDown" size={10} className="text-tertiary" />
      </button>
      {anchor && (
        <MenuPopup
          label={label}
          items={items}
          left={anchor.left}
          top={anchor.top}
          onClose={close}
          returnFocusTo={() => triggerRef.current}
        />
      )}
    </div>
  );
}
