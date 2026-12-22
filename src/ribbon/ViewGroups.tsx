import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/icons/Icon";

/** 右侧开关在滚动容器之外，浏览器聚焦控件时也能看到整个按钮。 */
export function ViewGroups({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const space = useRef<HTMLDivElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const groups = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ back: false, next: false });

  useLayoutEffect(() => {
    const outer = space.current!;
    const viewport = track.current!;
    const content = groups.current!;
    const refresh = () => {
      // 按放入箭头前的可用宽度判断，避免窗口变宽后箭头占位导致溢出。
      const overflow = content.offsetWidth > outer.clientWidth;
      const back = overflow && viewport.scrollLeft > 0.5;
      const next =
        overflow && viewport.scrollLeft + viewport.clientWidth < viewport.scrollWidth - 0.5;
      setEdges((old) => (old.back === back && old.next === next ? old : { back, next }));
    };
    refresh();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(refresh);
    for (const node of [outer, viewport, content]) observer.observe(node);
    viewport.addEventListener("scroll", refresh);
    return () => {
      observer.disconnect();
      viewport.removeEventListener("scroll", refresh);
    };
  }, []);

  const scroll = (forward: boolean) => {
    const viewport = track.current!;
    const bounds = viewport.getBoundingClientRect();
    const boxes = Array.from(groups.current!.children, (node) => node.getBoundingClientRect());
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
    const label = next ? t("ribbon.viewScrollNext") : t("ribbon.viewScrollBack");
    return (
      <Button
        variant="ghost"
        size="icon"
        className="shrink-0 self-center focus-visible:ring-inset"
        aria-label={label}
        title={label}
        disabled={next ? !edges.next : !edges.back}
        onClick={() => scroll(next)}
      >
        <Icon name="chevronRight" size={16} className={next ? undefined : "rotate-180"} />
      </Button>
    );
  };
  return (
    <div ref={space} className="flex min-w-0 flex-1">
      {arrows && arrow(false)}
      <div ref={track} className="min-w-0 flex-1 overflow-x-auto">
        <div ref={groups} className="view-groups flex h-full w-max">
          {children}
        </div>
      </div>
      {arrows && arrow(true)}
    </div>
  );
}
