import { useCallback, useRef, useState, type RefObject } from "react";

import { Icon, type IconName } from "@/components/icons/Icon";
import { ContextMenu } from "@/components/ui/ContextMenu";

/** 菜单里的一项：点一下（或回车）执行 `onSelect`。 */
export interface MenuItem {
  id: string;
  label: string;
  icon?: IconName;
  disabled?: boolean;
  checked?: boolean;
  onSelect: () => void;
}

/**
 * 符号库面板里的小菜单（「管理」下拉、符号的右键菜单）。
 * 浮层本身用通用的 `components/ui/ContextMenu`（fixed 定位、贴边回收、点外面 / Esc 收起、
 * 上下键在各项间走、关闭后把焦点还给触发处）——`library` 只把落点与项转成它的入参，不再自己实现一份。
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
  /** 收起后焦点回到哪（触发它的按钮）。 */
  returnFocusTo?: RefObject<HTMLElement>;
}) {
  return (
    <ContextMenu
      label={label}
      anchor={{ x: left, y: top }}
      items={items.map((item) => ({
        ...(item.checked === undefined
          ? { kind: "item" as const }
          : { kind: "checkbox" as const, checked: item.checked }),
        disabled: item.disabled,
        id: item.id,
        label: item.label,
        icon: item.icon,
        onPick: item.onSelect,
      }))}
      onClose={onClose}
      returnFocusTo={returnFocusTo}
    />
  );
}

/** 浮层离窗口边缘至少留这么多（px，只给触发按钮量位置时的兜底用）。 */
const POPUP_MARGIN = 8;

/**
 * 带触发按钮的下拉菜单：点按钮（或在其上按下箭头键）展开，浮层贴着按钮下沿。
 */
export function DropdownMenu({
  compact,
  label,
  icon,
  items,
}: {
  label: string;
  icon: IconName;
  compact?: boolean;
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
        aria-label={label}
        title={label}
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
        <Icon name={icon} size={16} className="text-current" />
        {!compact && label}
      </button>
      {anchor && (
        <MenuPopup
          label={label}
          items={items}
          left={anchor.left}
          top={anchor.top}
          onClose={close}
          returnFocusTo={triggerRef}
        />
      )}
    </div>
  );
}
