import type { PointerEvent as ReactPointerEvent } from "react";
import type { Point } from "@/lib/types/bindings/Point";
import type { LibraryStructure, SymbolDragPayload } from "./symbolDrag";

export type LibraryItem =
  SymbolDragPayload | { role: LibraryStructure } | { insert: (at: Point) => void };
type PointerItem = LibraryItem | { slot: "repeated" | "main" };
type Press = { button: HTMLElement; down: PointerEvent; item: PointerItem; onDrop?: () => void };
const PRESS = "library-pointer-press";

// 桌面宿主会接管原生文件拖放。左栏和智能形状对话框各自接收窗口内指针。
export function pressLibraryItem(
  event: ReactPointerEvent<HTMLElement>,
  item: PointerItem,
  onDrop?: () => void,
) {
  const button = event.currentTarget;
  if (event.button !== 0 || !event.isPrimary || event.pointerType === "touch") return;
  button.dispatchEvent(
    new CustomEvent<Press>(PRESS, {
      bubbles: true,
      detail: { button, down: event.nativeEvent, item, onDrop },
    }),
  );
}

type Target<Zone> = {
  scope?: HTMLElement;
  hit: (element: Element) => Zone | null;
  over: (item: PointerItem, e: PointerEvent, zone: Zone) => void;
  clear: () => void;
  drop: (item: PointerItem, e: PointerEvent, zone: Zone) => void;
};

export function listenLibraryPointer<Zone>(target: Target<Zone>) {
  const scope = target.scope ?? document;
  let active: AbortController | undefined;
  // 捕获指针后，松手可能在源按钮补发 click。只拦截本次指针，不影响键盘和下一次点击。
  let suppressed: HTMLElement | undefined;
  const reset = () => {
    suppressed = undefined;
  };
  const click = (e: MouseEvent) => {
    if (e.detail && e.target instanceof Node && suppressed?.contains(e.target)) {
      e.preventDefault();
      e.stopImmediatePropagation();
      reset();
    }
  };
  const start = (event: Event) => {
    const { button, down, item, onDrop } = (event as CustomEvent<Press>).detail;
    // 内层接收自己的图库与槽位交换，不让落点透过弹窗命中画布。
    if (
      !target.scope &&
      (!button.closest("aside[data-pane], [data-focus-tools]") || "slot" in item)
    )
      return;
    event.stopPropagation();
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const options = { capture: true, signal };
    const id = down.pointerId;
    let dragging = false;
    let inside = false;
    let badge: HTMLElement | undefined;
    let badgeWidth = 0;
    let badgeHeight = 0;
    const draggable = button.draggable;
    button.setPointerCapture(id);
    button.draggable = false;
    const cancel = () => controller.abort();
    signal.addEventListener("abort", () => {
      suppressed = button;
      badge?.remove();
      button.draggable = draggable;
      if (button.hasPointerCapture(id)) button.releasePointerCapture(id);
      if (dragging) target.clear();
      active = undefined;
    });
    const track = (e: PointerEvent) => {
      if (id !== e.pointerId) return;
      if (!button.isConnected) return cancel();
      const up = e.type === "pointerup";
      if (!dragging && Math.hypot(e.clientX - down.clientX, e.clientY - down.clientY) >= 4) {
        dragging = true;
        // 符号进画布后只显示引擎轮廓。其余素材用本地化名称提示正在拖哪一项。
        badge = document.createElement("div");
        badge.setAttribute("aria-hidden", "true");
        badge.dataset.libraryDrag = "";
        badge.className =
          "pointer-events-none fixed left-0 top-0 z-50 max-w-xs truncate rounded-sm border border-border bg-background px-2 py-1 text-xs text-foreground";
        badge.textContent = button.getAttribute("aria-label") || button.textContent;
        const source = button.querySelector<HTMLImageElement>("img[data-drag-preview]");
        if (source) {
          const preview = document.createElement("img");
          preview.src = source.src;
          preview.alt = "";
          preview.className = "mr-2 inline-block size-8 object-contain align-middle";
          badge.prepend(preview);
        }
        document.body.append(badge);
        badgeWidth = badge.offsetWidth;
        badgeHeight = badge.offsetHeight;
      }
      if (!dragging) {
        if (up) {
          cancel();
          reset();
        }
        return;
      }
      const element = document.elementFromPoint(e.clientX, e.clientY);
      const zone = element && target.hit(element);
      if (up) {
        cancel();
        if (zone !== null) {
          target.drop(item, e, zone);
          onDrop?.();
        }
      } else {
        if (badge) {
          badge.hidden = zone !== null && !("insert" in item);
          const x =
            e.clientX + 12 + badgeWidth > window.innerWidth
              ? e.clientX - 12 - badgeWidth
              : e.clientX + 12;
          const y =
            e.clientY + 12 + badgeHeight > window.innerHeight
              ? e.clientY - 12 - badgeHeight
              : e.clientY + 12;
          badge.style.transform = `translate(${Math.max(0, x)}px, ${Math.max(0, y)}px)`;
        }
        if (zone !== null) target.over(item, e, zone);
        else if (inside) target.clear();
        inside = zone !== null;
      }
    };
    window.addEventListener("pointermove", track, options);
    window.addEventListener("pointerup", track, options);
    button.addEventListener(
      "lostpointercapture",
      (e) => {
        if (e.pointerId === id) cancel();
      },
      options,
    );
    window.addEventListener(
      "pointercancel",
      (e) => {
        if (e.pointerId === id) cancel();
      },
      options,
    );
    window.addEventListener("blur", cancel, { signal });
    window.addEventListener(
      "keydown",
      (e) => {
        if (e.key !== "Escape") return;
        e.preventDefault();
        e.stopImmediatePropagation();
        cancel();
      },
      options,
    );
  };
  window.addEventListener("pointerdown", reset, true);
  window.addEventListener("click", click, true);
  scope.addEventListener(PRESS, start);
  return () => {
    window.removeEventListener("pointerdown", reset, true);
    window.removeEventListener("click", click, true);
    scope.removeEventListener(PRESS, start);
    active?.abort();
  };
}
