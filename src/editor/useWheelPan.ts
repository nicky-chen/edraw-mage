import { useLayoutEffect, useRef, type MutableRefObject, type RefObject } from "react";
import { PAGE, scrolledPan, wheelPosition, wheelTarget, type PageSize, type Pan } from "./layout";

/** 平移、标尺和命中共享实际视口。只插补大步滚轮，不给指针拖动附加惯性。 */
export function useWheelPan(
  viewport: RefObject<HTMLDivElement>,
  pan: MutableRefObject<Pan>,
  size: PageSize,
  zoom: number,
  page: (PageSize & { id: string }) | undefined,
  onPanChange: (at: Pan) => void,
  onZoomAt: (zoom: number, at: Pan) => void,
  drawing: () => boolean,
) {
  const actions = useRef({ onPanChange, onZoomAt, drawing });
  useLayoutEffect(() => {
    actions.current = { onPanChange, onZoomAt, drawing };
  });
  const pageId = page?.id,
    width = page?.width,
    height = page?.height;
  useLayoutEffect(() => {
    const el = viewport.current;
    if (!el) return;
    const paper = pageId && width && height ? { width, height } : PAGE;
    let frame: number | undefined;
    let target: Pan | undefined;
    let lastFrame: number | undefined;
    const stop = () => {
      if (frame !== undefined) cancelAnimationFrame(frame);
      frame = undefined;
      target = undefined;
      lastFrame = undefined;
    };
    const apply = (next: Pan) => {
      if (next.x === pan.current.x && next.y === pan.current.y) return;
      pan.current = next;
      actions.current.onPanChange(next);
    };
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      if (event.ctrlKey || event.metaKey) {
        stop();
        const rect = el.getBoundingClientRect();
        actions.current.onZoomAt(zoom * Math.exp(-event.deltaY * unit * 0.002), {
          x: event.clientX - rect.left,
          y: event.clientY - rect.top,
        });
        return;
      }
      const horizontal = event.shiftKey && event.deltaX === 0;
      const delta = {
        x: (horizontal ? event.deltaY : event.deltaX) * (event.deltaMode === 2 ? size.width : unit),
        y: horizontal ? 0 : event.deltaY * (event.deltaMode === 2 ? size.height : unit),
      };
      const from = pan.current;
      const immediate =
        actions.current.drawing() ||
        window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
      const base = immediate ? from : wheelTarget(from, target, delta);
      const to = scrolledPan(size, zoom, paper, base, delta);
      const fine = event.deltaMode === 0 && Math.max(Math.abs(delta.x), Math.abs(delta.y)) < 40;
      if (immediate || (fine && !target)) {
        stop();
        apply(to);
        return;
      }
      if (to.x === target?.x && to.y === target.y) return;
      if (from.x === to.x && from.y === to.y) return stop();
      // 同一帧内多次滚动只更新终点。不能持续重置起始时间，否则高频输入会一直停在起点。
      const start = lastFrame ?? performance.now();
      if (frame !== undefined) cancelAnimationFrame(frame);
      lastFrame = start;
      target = to;
      const tick = (now: number) => {
        lastFrame = Math.max(start, now);
        const next = wheelPosition(from, to, now - start);
        apply(next);
        if (next === to) stop();
        else frame = requestAnimationFrame(tick);
      };
      frame = requestAnimationFrame(tick);
    };
    // React 的 wheel 是被动监听，无法拦住浏览器自身的缩放。
    el.addEventListener("wheel", wheel, { passive: false });
    window.addEventListener("pointerdown", stop, true);
    window.addEventListener("keydown", stop, true);
    window.addEventListener("blur", stop);
    document.addEventListener("visibilitychange", stop);
    return () => {
      stop();
      el.removeEventListener("wheel", wheel);
      window.removeEventListener("pointerdown", stop, true);
      window.removeEventListener("keydown", stop, true);
      window.removeEventListener("blur", stop);
      document.removeEventListener("visibilitychange", stop);
    };
  }, [viewport, pan, size, zoom, pageId, width, height]);
}
