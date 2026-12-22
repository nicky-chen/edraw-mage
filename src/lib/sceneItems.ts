import type { RenderItem } from "./types/bindings/RenderItem";

// 场景数组不可变，手势内 id 和顺序固定。各面板、画布和增量帧共用下标。
const indices = new WeakMap<RenderItem[], ReadonlyMap<string, number>>();

const changes = new WeakMap<RenderItem[], { base: WeakRef<RenderItem[]>; updates: RenderItem[] }>();
const counts = new WeakMap<RenderItem[], number>();

export function sceneShapeCount(items: RenderItem[]) {
  let count = counts.get(items);
  if (count === undefined) {
    count = 0;
    for (const item of items) if (item.kind !== "connector") count++;
    counts.set(items, count);
  }
  return count;
}

export function sceneChanges(items: RenderItem[]) {
  const delta = changes.get(items);
  const base = delta?.base.deref();
  if (base && delta) return { base, updates: delta.updates, index: positions(items) };
}

export function positions(items: RenderItem[]) {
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
  // 只保留对起手数组的弱引用，连续多次拖动不会形成整页快照链。
  if (base.length > 200) changes.set(next, { base: new WeakRef(base), updates });
  const total = counts.get(base);
  if (total !== undefined) {
    let count = total;
    for (const item of updates) {
      const prev = base[index.get(item.id)!];
      count += Number(prev.kind === "connector") - Number(item.kind === "connector");
    }
    counts.set(next, count);
  }
  return next;
}
