import { useCallback, useEffect, useRef, useState, type PointerEvent } from "react";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";

type Drag = { pointer: number; index: number; order: string[]; x: number; active: boolean };
type RowEvent = PointerEvent<HTMLDivElement>;

/** 标签与缩略图共用同一阈值和插入位置。只有收到原指针的松开且页序未变才提交。
 *  `targetSection` 给出时：松开处落在哪一节（`null` 是未分节）随移动一起带出去——页面标签跨分节
 *  拖拽就是靠它把页面移进那一节的。 */
export function usePageReorder(
  pages: PageSummary[],
  move: (index: number, to: number, section?: string | null) => void,
  targetSection?: (e: RowEvent, index: number, to: number) => string | null,
) {
  const drag = useRef<Drag | null>(null);
  const swallowClickRef = useRef(false);
  const [drop, setDrop] = useState<{ index: number; to: number } | null>(null);
  const cancel = useCallback(() => {
    if (drag.current?.active) swallowClickRef.current = true;
    drag.current = null;
    setDrop(null);
  }, []);
  useEffect(() => {
    function escape(e: KeyboardEvent) {
      if (e.key !== "Escape" || !drag.current?.active) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      cancel();
    }
    window.addEventListener("keydown", escape, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", cancel);
    };
  }, [cancel]);

  function destination(e: RowEvent, index: number) {
    const rows = Array.from(
      e.currentTarget.querySelectorAll<HTMLElement>("[data-page-order]"),
    ).filter((row) => Number(row.dataset.pageOrder) !== index);
    // 收起的分节里标签宽为 0：不参与比较，但仍占着页序里的位置（下标照样数得到）
    let before = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const box = rows[i].getBoundingClientRect();
      if (box.width <= 0) continue;
      if ((box.left + box.right) / 2 >= e.clientX) {
        before = i;
        break;
      }
    }
    return before;
  }
  function track(e: RowEvent, commit: boolean) {
    const d = drag.current;
    if (!d || e.pointerId !== d.pointer) return;
    if (
      (!commit && !e.buttons) ||
      pages.length !== d.order.length ||
      pages.some((page, i) => page.id !== d.order[i])
    )
      return cancel();
    if (commit) {
      cancel();
      if (!d.active) return;
      const to = destination(e, d.index);
      if (targetSection) {
        const section = targetSection(e, d.index, to);
        if (to !== d.index || section !== (pages[d.index]?.section_id ?? null))
          move(d.index, to, section);
      } else if (to !== d.index) {
        move(d.index, to);
      }
      return;
    }
    if (!d.active) {
      if (Math.abs(e.clientX - d.x) < 4) return;
      d.active = true;
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // 捕获失效时仍可在列表内松开。
      }
    }
    const list = e.currentTarget;
    const bounds = list.getBoundingClientRect();
    if (list.scrollWidth > list.clientWidth) {
      if (e.clientX < bounds.left + 20) list.scrollLeft -= 16;
      if (e.clientX > bounds.right - 20) list.scrollLeft += 16;
    }
    setDrop({ index: d.index, to: destination(e, d.index) });
  }
  const abort = (e: RowEvent) => {
    if (drag.current?.pointer === e.pointerId) cancel();
  };
  return {
    drop,
    swallowClickRef,
    markBefore:
      !drop || drop.index === drop.to ? null : drop.to < drop.index ? drop.to : drop.to + 1,
    handlers: {
      onPointerDown(e: RowEvent) {
        swallowClickRef.current = false;
        const target = e.target as Element;
        const row = target.closest<HTMLElement>("[data-page-order]");
        if (e.button !== 0 || !row || target.closest("input,[data-page-close]") || pages.length < 2)
          return;
        drag.current = {
          pointer: e.pointerId,
          index: Number(row.dataset.pageOrder),
          order: pages.map((page) => page.id),
          x: e.clientX,
          active: false,
        };
      },
      onPointerMove: (e: RowEvent) => track(e, false),
      onPointerUp: (e: RowEvent) => track(e, true),
      onPointerCancel: abort,
      onLostPointerCapture: abort,
    },
  };
}
