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
    const position = () => {
      const owner = anchor.closest('[role="menu"]')!.getBoundingClientRect();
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
    position();
    window.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      window.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [visible]);

  function enter() {
    cancelLeave?.();
    show();
    requestAnimationFrame(() => {
      if (document.activeElement !== trigger.current) return;
      const popup = ref.current;
      (
        popup?.querySelector<HTMLButtonElement>('button[aria-pressed="true"]:not(:disabled)') ??
        popup?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      )?.focus();
    });
  }
  return (
    <div
      data-branch=""
      onMouseEnter={() => {
        cancelLeave?.();
        if (disabled) dismiss();
        else show();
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
        className={cn(rowClass, visible && "bg-menu-hover")}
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
          style={{ maxHeight: "min(20rem, calc(100vh - 16px))", maxWidth: "calc(100vw - 16px)" }}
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
