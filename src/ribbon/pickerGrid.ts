import type { KeyboardEvent } from "react";

/** 每个分类独占若干行，最后一行可能未排满。按列跨行，不把左右键带到相邻行。 */
export function moveInPicker(
  event: KeyboardEvent<HTMLDivElement>,
  columns: number,
  afterLast?: HTMLButtonElement | null,
  beforeFirst?: HTMLButtonElement | null,
) {
  const { key, currentTarget, target } = event;
  if (!["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(key)) return;
  if (!(target instanceof HTMLButtonElement)) return;
  const groups = Array.from(currentTarget.querySelectorAll<HTMLElement>("[data-picker-group]"));
  const sections = groups.length ? groups : [currentTarget];
  const section = sections.findIndex((group) => group.contains(target));
  if (section < 0) return;
  event.stopPropagation();
  event.preventDefault();
  const cells = sections[section].querySelectorAll("button");
  const index = Array.from(cells).indexOf(target);
  const col = index % columns;
  if (key === "ArrowLeft" || key === "ArrowRight") {
    const step = key === "ArrowLeft" ? -1 : 1;
    if (col + step >= 0 && col + step < columns) cells[index + step]?.focus();
    return;
  }
  const down = key === "ArrowDown";
  const row = index - col + (down ? columns : -columns);
  if (row >= 0 && row < cells.length) {
    cells[Math.min(row + col, cells.length - 1)].focus();
    return;
  }
  const next = sections[section + (down ? 1 : -1)]?.querySelectorAll("button");
  if (!next?.length) {
    (down ? afterLast : beforeFirst)?.focus();
    return;
  }
  const start = down ? 0 : Math.floor((next.length - 1) / columns) * columns;
  next[Math.min(start + col, next.length - 1)].focus();
}
