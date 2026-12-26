import { useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons/Icon";

/** 视图页在独立轨道内滚动，其他页直接滚动当前面板，箭头均位于轨道外。 */
export function useGroupScroll(track: RefObject<HTMLDivElement>, page: string | null, view = false) {
  const { t } = useTranslation();
  const [edges, setEdges] = useState({ back: false, next: false });

  useLayoutEffect(() => {
    const viewport = track.current;
    const outer = viewport?.parentElement;
    if (!page || !viewport || !outer) return;
    const content = view ? viewport.firstElementChild! : viewport;
    const refresh = () => {
      // 按放入箭头前的可用宽度判断，避免窗口变宽后箭头占位导致溢出。
      const overflow = content.scrollWidth > outer.clientWidth;
      const back = overflow && viewport.scrollLeft > 0.5;
      const next =
        overflow && viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - 0.5;
      setEdges((old) => (old.back === back && old.next === next ? old : { back, next }));
    };
    refresh();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(refresh);
    for (const node of [outer, viewport, ...content.children]) observer.observe(node);
    viewport.addEventListener("scroll", refresh);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", refresh);
    };
  }, [track, page, view]);

  const scroll = (forward: boolean) => {
    const viewport = track.current!;
    const bounds = viewport.getBoundingClientRect();
    const content = view ? viewport.firstElementChild! : viewport;
    const boxes = Array.from(content.children, (node) => node.getBoundingClientRect())
      .filter((box) => box.width > 0);
    // 翻到下一组的开头。单组比视口宽时按屏翻，以免跳过中间的控件。
    const target = forward
      ? boxes.find((box) => box.right > bounds.right + 0.5)
      : boxes.reverse().find((box) => box.left < bounds.left - 0.5);
    if (!target) return;
    const shift = forward ? target.left - bounds.left : bounds.right - target.right;
    viewport.scrollBy({ left: (forward ? 1 : -1) * (shift > 0.5 ? shift : bounds.width) });
  };

  const arrows = edges.back || edges.next;
  const arrow = (next: boolean) => {
    if (!page || !arrows) return null;
    const label = view
      ? next ? t("ribbon.viewScrollNext") : t("ribbon.viewScrollBack")
      : next ? t("ribbon.scrollNext") : t("ribbon.scrollBack");
    return (
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0 self-center focus-visible:ring-inset"
        aria-label={label}
        title={label}
        disabled={next ? !edges.next : !edges.back}
        onClick={(event) => {
          event.stopPropagation();
          scroll(next);
        }}
      >
        <Icon name="chevronRight" size={16} className={next ? undefined : "rotate-180"} />
      </Button>
    );
  };
  return { back: arrow(false), next: arrow(true) };
}

export function ViewGroups({ children }: { children: ReactNode }) {
  const track = useRef<HTMLDivElement>(null);
  const { back, next } = useGroupScroll(track, "view", true);
  return (
    <div className="flex min-w-0 flex-1">
      {back}
      <div ref={track} className="min-w-0 flex-1 overflow-x-auto">
        <div className="view-groups flex h-full w-max">
          {children}
        </div>
      </div>
      {next}
    </div>
  );
}
