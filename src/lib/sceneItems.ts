import type { RenderItem } from "./types/bindings/RenderItem";

// 场景数组不可变，手势内 id 和顺序固定。各面板、画布和增量帧共用下标。
const indices = new WeakMap<RenderItem[], ReadonlyMap<string, number>>();

function positions(items: RenderItem[]) {
  let index = indices.get(items);
  if (!index) {
    const entries = new Map<string, number>();
    items.forEach((item, i) => entries.set(item.id, i));
    indices.set(items, entries);
    index = entries;
  }
  return index;
}

export function sceneItem(items: RenderItem[], id: string) {
  const i = positions(items).get(id);
  return i === undefined ? undefined : items[i];
}

export function replaceItems(base: RenderItem[], updates: RenderItem[]) {
  if (!updates.length) return base;
  const index = positions(base);
  const next = base.slice();
  for (const item of updates) {
    const i = index.get(item.id);
    if (i === undefined || next[i] !== base[i]) return null;
    next[i] = item;
  }
  indices.set(next, index);
  return next;
}
