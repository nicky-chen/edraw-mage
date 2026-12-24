import { revealMenuEntry } from "./menuNavigation";
import { hoverRow } from "./branchHover";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/** 子菜单留在父菜单的 DOM 内，点击、焦点和键盘都归原菜单。 */
export function RibbonBranch({
  label,
  icon,
  opened,
  disabled = false,
  show,
  dismiss,
  cancelLeave,
  rowClass,
  popupClass,
  children,
}: {
  label: string;
  icon: ReactNode;
  opened: boolean;
  disabled?: boolean;
  show: () => void;
  dismiss: () => void;
  cancelLeave?: () => void;
  rowClass: string;
  popupClass: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const visible = opened && !disabled;
  useLayoutEffect(() => {
    const popup = ref.current;
    const anchor = popup?.parentElement;
    if (!visible || !popup || !anchor) return;
    const menu = anchor.closest('[role="menu"]');
    if (!menu) return;
    const position = () => {
      const owner = menu.getBoundingClientRect();
      const bounds = anchor.getBoundingClientRect();
      const right = window.innerWidth - owner.right;
      const x =
        right < popup.offsetWidth + 8 && owner.left > right
          ? owner.left - popup.offsetWidth + 1
          : owner.right - 1;
      popup.style.left = Math.max(8, Math.min(x, window.innerWidth - popup.offsetWidth - 8)) + "px";
      popup.style.top =
        Math.max(8, Math.min(bounds.top - 4, window.innerHeight - popup.offsetHeight - 8)) + "px";
    };
    const resizeMenu = () => {
      position();
      const focused = document.activeElement;
      if (focused instanceof HTMLElement && popup.contains(focused)) revealMenuEntry(popup, focused);
    };
    resizeMenu();
    // 父层的固定、拖动和贴边直接改行内样式，未必会触发窗口滚动或缩放。
    const movement = new MutationObserver(position);
    movement.observe(menu, { attributes: true, attributeFilter: ["style"] });
    const resize = new ResizeObserver(resizeMenu);
    resize.observe(menu);
    resize.observe(popup);
    window.addEventListener("resize", resizeMenu);
    window.addEventListener("scroll", position, true);
    return () => {
      movement.disconnect();
      resize.disconnect();
      window.removeEventListener("resize", resizeMenu);
      window.removeEventListener("scroll", position, true);
    };
  }, [visible]);

  function enter() {
    // WebKit 鼠标点击按钮后不默认聚焦，先确定父行再异步进入子层。
    trigger.current?.focus({ preventScroll: true });
    cancelLeave?.();
    show();
    requestAnimationFrame(() => {
      if (document.activeElement !== trigger.current) return;
      const popup = ref.current;
      const enabled = 'button:not(:disabled):not([aria-disabled="true"])';
      (
        popup?.querySelector<HTMLButtonElement>(
          enabled + ':is([aria-pressed="true"],[aria-checked="true"])',
        ) ?? popup?.querySelector<HTMLButtonElement>(enabled)
      )?.focus();
    });
  }
  return (
    <div
      data-branch=""
      onMouseMove={(event) => {
        // 菜单刚弹到静止的指针下也会收到 mouseenter，真正移动才接管键盘焦点。
        cancelLeave?.();
        if (visible || event.buttons) return;
        const anchor = event.currentTarget;
        hoverRow(event, anchor, () => {
          const menu = anchor.closest('[role="menu"]');
          const focused = document.activeElement;
          // 混用键盘和鼠标时，先把焦点移出将被移除的子层，避免落到画布。
          if (focused && menu?.contains(focused) && !anchor.contains(focused)) {
            const target = disabled
              ? focused
                  .closest("[data-branch]")
                  ?.querySelector<HTMLButtonElement>(":scope > button")
              : trigger.current;
            target?.focus({ preventScroll: true });
          }
          if (disabled) dismiss();
          else show();
        });
      }}
      onBlur={(event) => {
        if (
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget)
        )
          dismiss();
      }}
      onKeyDown={(e) => {
        if (
          ["ArrowRight", "Enter", " "].includes(e.key) &&
          e.target === trigger.current &&
          !disabled
        ) {
          e.preventDefault();
          e.stopPropagation();
          enter();
        } else if (
          visible &&
          (e.key === "Escape" || (e.key === "ArrowLeft" && !(e.target instanceof HTMLInputElement)))
        ) {
          e.preventDefault();
          e.stopPropagation();
          dismiss();
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        role="menuitem"
        disabled={disabled}
        className={cn(rowClass, visible && "bg-menu-hover", disabled && "pointer-events-none")}
        aria-haspopup="menu"
        aria-expanded={visible}
        onClick={enter}
      >
        {icon}
        <span className="flex-1 whitespace-nowrap">{label}</span>
        <svg aria-hidden className="ml-auto fill-current opacity-70" width="6" height="8">
          <path d="M1 1v6l4-3z" />
        </svg>
      </button>
      {visible && (
        <div
          ref={ref}
          role="group"
          aria-label={label}
          data-cascade=""
          style={{ maxHeight: "calc(100vh - 16px)", maxWidth: "calc(100vw - 16px)" }}
          className={cn(
            "fixed z-30 overflow-auto overscroll-contain rounded-md bg-background shadow-md ring-1 ring-border/40",
            popupClass,
          )}
        >
          {children}
        </div>
      )}
    </div>
  );
}
