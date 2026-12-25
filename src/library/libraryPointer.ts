import type { PointerEvent as ReactPointerEvent } from "react";
import type { Point } from "@/lib/types/bindings/Point";
import type { LibraryStructure, SymbolDragPayload } from "./symbolDrag";

export type LibraryItem =
  SymbolDragPayload | { role: LibraryStructure } | { insert: (at: Point) => void };
type Press = { button: HTMLElement; down: PointerEvent; item: LibraryItem };
const PRESS = "library-pointer-press";

// 桌面宿主会接管原生文件拖放。只在左栏走窗口内指针，保留对话框槽位的 HTML 拖放。
export function pressLibraryItem(event: ReactPointerEvent<HTMLElement>, item: LibraryItem) {
  const button = event.currentTarget;
  if (
    event.button !== 0 ||
    !event.isPrimary ||
    event.pointerType === "touch" ||
    !button.closest("aside[data-pane]")
  )
    return;
  button.dispatchEvent(
    new CustomEvent<Press>(PRESS, {
      bubbles: true,
      detail: { button, down: event.nativeEvent, item },
    }),
  );
}

type Target = {
  viewport: HTMLElement;
  over: (item: LibraryItem, e: PointerEvent) => void;
  clear: () => void;
  drop: (item: LibraryItem, e: PointerEvent) => void;
};

export function listenLibraryPointer(target: Target) {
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
    const { button, down, item } = (event as CustomEvent<Press>).detail;
    active?.abort();
    const controller = new AbortController();
    active = controller;
    const { signal } = controller;
    const options = { capture: true, signal };
    const id = down.pointerId;
    let dragging = false;
    let inside = false;
    let badge: HTMLElement | undefined;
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
        document.body.append(badge);
      }
      if (!dragging) {
        if (up) {
          cancel();
          reset();
        }
        return;
      }
      const hit = target.viewport.contains(document.elementFromPoint(e.clientX, e.clientY));
      if (up) {
        cancel();
        if (hit) target.drop(item, e);
      } else {
        if (badge) {
          badge.hidden = hit && !("insert" in item);
          badge.style.transform = `translate(${e.clientX + 12}px, ${e.clientY + 12}px)`;
        }
        if (hit) target.over(item, e);
        else if (inside) target.clear();
        inside = hit;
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
  document.addEventListener(PRESS, start);
  return () => {
    window.removeEventListener("pointerdown", reset, true);
    window.removeEventListener("click", click, true);
    document.removeEventListener(PRESS, start);
    active?.abort();
  };
}
