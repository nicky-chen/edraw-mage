import { useMemo } from "react";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { viewportItems } from "./viewportItems";

/** 内容后端共用的输入。无 DOM、IPC、指针事件或编辑器会话。 */
export interface PaintFrame {
  /** 视口裁剪前的页面快照，纯平移不改变其身份。 */
  readonly source?: readonly RenderItem[];
  readonly visible: readonly RenderItem[];
  readonly selected: ReadonlySet<string>;
  readonly zoom: number;
  readonly editing: string | null;
  readonly dimmed: boolean;
  readonly showNote: boolean;
  readonly expandedNotes: RenderItem[] | null;
}

export function usePaintFrame(
  items: RenderItem[] | undefined,
  bounds: Bounds | null,
  ids: string[] | undefined,
  zoom: number,
  editing: string | null,
  hovered: string | null,
  moving: string | null,
  notes: "icon" | "expand" | "hide",
  dimmed: boolean,
): PaintFrame {
  const { min_x, min_y, max_x, max_y } = bounds ?? {};
  const area = useMemo(
    () =>
      min_x === undefined || min_y === undefined || max_x === undefined || max_y === undefined
        ? null
        : { min_x, min_y, max_x, max_y },
    [min_x, min_y, max_x, max_y],
  );
  const cropped = useMemo(() => viewportItems(items ?? [], area, []), [items, area]);
  // 指针经过视口内的图形时内容不变，无需重扫整页或重新向 GPU 请求像素。
  const visible = useMemo(() => {
    if (!items || cropped === items) return cropped;
    const pinned = [editing, hovered, moving];
    return pinned.some((id) => id && !cropped.some((item) => item.id === id))
      ? viewportItems(items, area, pinned)
      : cropped;
  }, [items, area, cropped, editing, hovered, moving]);
  const selected = useMemo(() => new Set(ids), [ids]);
  // 展开注释可能延伸至所属图形之外。
  const expandedNotes = notes === "expand" ? (items ?? null) : null;
  return useMemo(
    () => ({
      source: items,
      visible,
      selected,
      zoom,
      editing,
      dimmed,
      showNote: notes === "icon",
      expandedNotes,
    }),
    [items, visible, selected, zoom, editing, dimmed, notes, expandedNotes],
  );
}
