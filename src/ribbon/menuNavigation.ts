/** 只卷动浮层本身，避免子层的固定定位把功能区或主窗口一起带走。 */
export function revealMenuEntry(menu: HTMLElement, entry: HTMLElement) {
  const outer = menu.getBoundingClientRect();
  const inner = entry.getBoundingClientRect();
  const top = outer.top + menu.clientTop;
  const bottom = top + menu.clientHeight;
  if (inner.top < top) menu.scrollTop += inner.top - top;
  else if (inner.bottom > bottom) menu.scrollTop += inner.bottom - bottom;
}

/** 菜单里可能混排标题、按钮和多列色块。按实际高度翻页，同行尽量留在原列。 */
export function pageEntry(
  entries: HTMLElement[],
  index: number,
  height: number,
  direction: 1 | -1,
): HTMLElement {
  const start = entries[index];
  if (!start) return entries[direction === 1 ? 0 : entries.length - 1];
  const at = start.getBoundingClientRect();
  const distance = Math.max(at.height, height - at.height);
  let next = start;
  let best = Infinity;
  let column = Infinity;
  for (const entry of entries) {
    const box = entry.getBoundingClientRect();
    const travel = (box.top - at.top) * direction;
    if (travel <= 0 || !box.height) continue;
    const gap = Math.abs(travel - distance);
    const offset = Math.abs(at.left - box.left);
    if (gap < best || (gap === best && offset < column)) {
      next = entry;
      best = gap;
      column = offset;
    }
  }
  return next;
}
