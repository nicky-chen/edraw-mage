import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

// 一列表只注册一组监听。用独立图片展示模板，防止 SVG 中的渐变、箭头 id 与画布冲突。
export function useMaterialPreview() {
  const panel = useRef<HTMLElement>(null);
  const [tip, show] = useState<{ name: string; src: string; left: number; top: number }>();
  useEffect(() => {
    const root = panel.current;
    if (!root) return;
    let active: HTMLElement | undefined;
    let timer: number | undefined;
    const hide = () => {
      window.clearTimeout(timer);
      active = undefined;
      show(undefined);
    };
    const over = (event: Event) => {
      const target = event.target;
      const button =
        target instanceof Element ? target.closest<HTMLElement>("[data-preview-name]") : null;
      if (
        !button ||
        button === active ||
        (event instanceof PointerEvent && (event.buttons || event.pointerType === "touch"))
      )
        return;
      if (event.type === "focusin" && !button.matches(":focus-visible")) return;
      hide();
      active = button;
      timer = window.setTimeout(() => {
        if (!root.contains(button)) return;
        const svg = button.querySelector("svg");
        const src =
          button.querySelector("img")?.src ??
          (svg
            ? "data:image/svg+xml;charset=utf-8," +
              encodeURIComponent(new XMLSerializer().serializeToString(svg))
            : "");
        const rect = button.getBoundingClientRect();
        const left = root.getBoundingClientRect().right + 8;
        if (!src || !rect.height || window.innerWidth - left < 184 || window.innerHeight < 220)
          return;
        show({
          src,
          name: button.dataset.previewName ?? "",
          left,
          top: Math.max(8, Math.min(window.innerHeight - 206, rect.top + rect.height / 2 - 94)),
        });
      }, 360);
    };
    const leave = (e: MouseEvent | FocusEvent) => {
      if (active && !(e.relatedTarget instanceof Node && active.contains(e.relatedTarget))) hide();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };
    const stop = new AbortController();
    const opt = { signal: stop.signal };
    root.addEventListener("pointerover", over, opt);
    root.addEventListener("focusin", over, opt);
    root.addEventListener("pointerout", leave, opt);
    root.addEventListener("focusout", leave, opt);
    root.addEventListener("scroll", hide, { ...opt, capture: true });
    window.addEventListener("blur", hide, opt);
    window.addEventListener("pointerdown", hide, { ...opt, capture: true });
    window.addEventListener("keydown", key, { ...opt, capture: true });
    window.addEventListener("resize", hide, opt);
    return () => {
      window.clearTimeout(timer);
      stop.abort();
    };
  }, []);
  return {
    panel,
    preview:
      tip &&
      createPortal(
        <div
          role="tooltip"
          className="pointer-events-none fixed z-50 w-56 select-none rounded-md border border-border bg-background p-2 text-center text-xs shadow-lg"
          style={{ left: tip.left, top: tip.top, maxWidth: window.innerWidth - tip.left - 8 }}
        >
          <img src={tip.src} className="h-40 w-full object-contain" alt="" />
          <p className="mt-1 truncate">{tip.name}</p>
        </div>,
        document.body,
      ),
  };
}
