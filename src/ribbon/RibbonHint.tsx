import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { createPortal } from "react-dom";

const DELAY = 480;
const MARGIN = 8;

/** 功能区只有一个提示卡。单独挂在 body 下，不占分组宽度，也不触发菜单的焦点逻辑。 */
export function RibbonHint({ host }: { host: RefObject<HTMLDivElement | null> }) {
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const root = host.current;
    if (!root) return;
    let timer: number | undefined;
    let pending: HTMLElement | null = null;
    const clear = () => {
      if (!pending) return;
      window.clearTimeout(timer);
      pending = null;
      setAnchor(null);
    };
    const target = (el: EventTarget | null) =>
      el instanceof Element ? el.closest<HTMLElement>("button[aria-description]") : null;
    const start = (event: PointerEvent | FocusEvent) => {
      const next = target(event.target);
      if (!next || next === pending || next.closest('[role="menu"]')) return;
      clear();
      if (
        event instanceof PointerEvent
          ? event.buttons !== 0 || event.pointerType === "touch"
          : !next.matches(":focus-visible")
      )
        return;
      pending = next;
      timer = window.setTimeout(() => {
        if (
          !next.isConnected ||
          next.closest('[hidden],[data-open="true"]') ||
          next.matches('[aria-expanded="true"]') ||
          root.querySelector(".ribbon-popup:not([data-pinned])") ||
          document.querySelector('[aria-modal="true"]')
        ) {
          clear();
          return;
        }
        setAnchor(next);
      }, DELAY);
    };
    const leave = (event: PointerEvent | FocusEvent) => {
      if (target(event.relatedTarget) !== pending) clear();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && card.current) {
        event.preventDefault();
        event.stopPropagation();
      }
      clear();
    };
    root.addEventListener("pointerover", start);
    root.addEventListener("pointerout", leave);
    root.addEventListener("focusin", start);
    root.addEventListener("focusout", leave);
    window.addEventListener("keydown", key, true);
    window.addEventListener("pointerdown", clear, true);
    window.addEventListener("scroll", clear, true);
    window.addEventListener("resize", clear);
    window.addEventListener("blur", clear);
    return () => {
      window.clearTimeout(timer);
      root.removeEventListener("pointerover", start);
      root.removeEventListener("pointerout", leave);
      root.removeEventListener("focusin", start);
      root.removeEventListener("focusout", leave);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("pointerdown", clear, true);
      window.removeEventListener("scroll", clear, true);
      window.removeEventListener("resize", clear);
      window.removeEventListener("blur", clear);
    };
  }, [host]);
  useLayoutEffect(() => {
    const popup = card.current;
    if (!anchor || !popup) return;
    const rect = (anchor.closest("[data-split]") ?? anchor).getBoundingClientRect();
    const bottom =
      anchor.closest('[role="tabpanel"]')?.getBoundingClientRect().bottom ?? rect.bottom;
    popup.style.left =
      Math.max(MARGIN, Math.min(rect.left, window.innerWidth - popup.offsetWidth - MARGIN)) + "px";
    popup.style.top =
      Math.max(MARGIN, Math.min(bottom + 4, window.innerHeight - popup.offsetHeight - MARGIN)) +
      "px";
  }, [anchor]);
  return anchor
    ? createPortal(
        <div
          ref={card}
          role="tooltip"
          className="pointer-events-none fixed z-40 w-ribbon-hint max-w-full rounded-lg bg-background p-4 text-xs text-foreground shadow-sm ring-1 ring-border/40"
        >
          <div className="font-semibold">{anchor.getAttribute("aria-label")}</div>
          <div className="mt-2.5 rounded-md border border-border bg-muted px-1.5 py-1.5 text-menu leading-4">
            {anchor.getAttribute("aria-description")}
          </div>
        </div>,
        document.body,
      )
    : null;
}
