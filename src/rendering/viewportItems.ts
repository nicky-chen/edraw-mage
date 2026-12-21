import { sceneChanges } from "@/lib/sceneItems";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { Bounds } from "@/lib/types/bindings/Bounds";

const cropped = new WeakMap<RenderItem[], { bounds: Bounds; visible: RenderItem[] }>();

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
  const inWindow = (item: RenderItem) => {
    const b = item.paint_bounds;
    return (
      !b ||
      (b.min_x <= window.max_x &&
        b.min_y <= window.max_y &&
        b.max_x >= window.min_x &&
        b.max_y >= window.min_y)
    );
  };
  const delta = sceneChanges(items);
  const prior = delta && cropped.get(delta.base);
  let visible: RenderItem[];
  if (
    delta &&
    prior &&
    prior.bounds.min_x === window.min_x &&
    prior.bounds.min_y === window.min_y &&
    prior.bounds.max_x === window.max_x &&
    prior.bounds.max_y === window.max_y &&
    delta.updates.length < 512
  ) {
    const changed = new Set(delta.updates.map((i) => i.id));
    visible = prior.visible.filter((i) => !changed.has(i.id));
    for (const item of delta.updates) if (inWindow(item)) visible.push(item);
    visible.sort((a, b) => delta.index.get(a.id)! - delta.index.get(b.id)!);
  } else {
    visible = items.filter(inWindow);
  }
  cropped.set(items, { bounds: window, visible });
  if (!pinned.length) return visible;
  return items.filter((item) => inWindow(item) || pinned.includes(item.id));
}
