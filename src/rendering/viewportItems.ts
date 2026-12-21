import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { Bounds } from "@/lib/types/bindings/Bounds";

/**
 * 只筛编辑画布的内容层。绘制范围来自引擎，不截断路径，也不改动会话的图元表。
 * 未提供绘制范围的旧场景保留全部节点。筛选沿用原始绘制顺序。
 */
export function viewportItems(
  items: RenderItem[],
  window: Bounds | null,
  pinned: readonly (string | null)[],
) {
  if (items.length <= 200) return items;
  if (!window) return [];
  return items.filter((item) => {
    const b = item.paint_bounds;
    return (
      !b ||
      (b.min_x <= window.max_x &&
        b.min_y <= window.max_y &&
        b.max_x >= window.min_x &&
        b.max_y >= window.min_y) ||
      pinned.includes(item.id)
    );
  });
}
