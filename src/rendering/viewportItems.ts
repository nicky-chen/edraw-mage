import { positions, sceneChanges, sceneItem } from "@/lib/sceneItems";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { Bounds } from "@/lib/types/bindings/Bounds";

const BLOCK = 64;
type Frame = { bounds: Bounds; visible: RenderItem[]; blocks: (Bounds | null)[] };
const cropped = new WeakMap<RenderItem[], Frame>();

function overlaps(a: Bounds, b: Bounds) {
  return a.min_x <= b.max_x && a.min_y <= b.max_y && a.max_x >= b.min_x && a.max_y >= b.min_y;
}

function same(a: Bounds, b: Bounds) {
  return a.min_x === b.min_x && a.min_y === b.min_y && a.max_x === b.max_x && a.max_y === b.max_y;
}

// 按绘制顺序分块，只汇总引擎提供的绘制范围。旧项缺少范围时保守地逐项检查该块。
function readBlock(items: RenderItem[], start: number) {
  const end = Math.min(start + BLOCK, items.length);
  let min_x = Infinity, min_y = Infinity, max_x = -Infinity, max_y = -Infinity;
  for (let i = start; i < end; i++) {
    const b = items[i].paint_bounds;
    if (!b) return null;
    min_x = Math.min(min_x, b.min_x);
    min_y = Math.min(min_y, b.min_y);
    max_x = Math.max(max_x, b.max_x);
    max_y = Math.max(max_y, b.max_y);
  }
  return { min_x, min_y, max_x, max_y };
}

function crop(items: RenderItem[], bounds: Bounds): Frame {
  const cache = cropped.get(items);
  if (cache && same(cache.bounds, bounds)) return cache;
  const delta = cache ? undefined : sceneChanges(items);
  const prior = delta && cropped.get(delta.base);
  let blocks = cache?.blocks;
  if (delta && prior) {
    blocks = prior.blocks.slice();
    const dirty = new Set(delta.updates.map(item => Math.floor(delta.index.get(item.id)! / BLOCK)));
    for (const index of dirty) blocks[index] = readBlock(items, index * BLOCK);
  }
  blocks ??= Array.from({ length: Math.ceil(items.length / BLOCK) }, (_, i) => readBlock(items, i * BLOCK));
  const visible: RenderItem[] = [];
  const include = (item: RenderItem) => {
    const b = item.paint_bounds;
    if (!b || overlaps(b, bounds)) visible.push(item);
  };
  if (delta && prior && same(prior.bounds, bounds) && delta.updates.length < 512) {
    const changed = new Set(delta.updates.map(item => item.id));
    for (const item of prior.visible) if (!changed.has(item.id)) visible.push(item);
    for (const item of delta.updates) include(item);
    visible.sort((a, b) => delta.index.get(a.id)! - delta.index.get(b.id)!);
  } else {
    for (let i = 0; i < blocks.length; i++) {
      const block = blocks[i];
      if (block && !overlaps(block, bounds)) continue;
      const end = Math.min(items.length, (i + 1) * BLOCK);
      for (let j = i * BLOCK; j < end; j++) include(items[j]);
    }
  }
  const frame = { bounds, visible, blocks };
  cropped.set(items, frame);
  return frame;
}

/** 视口外正在编辑、悬停或移动的元素仍按层序绘制，不能混入缓存的普通视口。 */
export function viewportItems(
  items: RenderItem[],
  window: Bounds | null,
  pinned: readonly (string | null)[],
) {
  if (items.length <= 200) return items;
  if (!window) return [];
  const { visible } = crop(items, window);
  if (!pinned.length) return visible;
  const index = positions(items);
  let result = visible;
  for (const id of new Set(pinned)) {
    if (!id) continue;
    const i = index.get(id);
    if (i === undefined || visible.includes(items[i])) continue;
    if (result === visible) result = visible.slice();
    const at = result.findIndex(item => index.get(item.id)! > i);
    result.splice(at < 0 ? result.length : at, 0, items[i]);
  }
  return result;
}

/** 原件留在内容层。只补画当前帧中更改位置或形状的线，已选中的线由移动层呈现。 */
export function moveRoutes(
  base: RenderItem[],
  items: RenderItem[],
  window: Bounds | null,
  selected: ReadonlySet<string>,
) {
  if (base === items || !window) return [];
  const delta = sceneChanges(items);
  const updates = delta?.base === base ? delta.updates : viewportItems(items, window, []);
  return updates.filter(item => {
    if (item.kind !== "connector" || selected.has(item.id) ||
        (item.paint_bounds && !overlaps(item.paint_bounds, window))) return false;
    const old = sceneItem(base, item.id);
    return old && (old.x !== item.x || old.y !== item.y || old.path !== item.path ||
      old.marker_path !== item.marker_path);
  });
}
