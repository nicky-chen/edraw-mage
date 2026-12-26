import type { KeyboardEvent } from "react";

const choice = "button[draggable=true],button[data-library-choice],button[data-material-action]";
const navigation = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"];

/** 在符号、文字以及素材库里只导航当前展开的结果，不把方向键交给画布微调。 */
export function materialKeys(event: KeyboardEvent<HTMLElement>) {
  const target = event.target;
  if (
    !(target instanceof HTMLElement) ||
    event.defaultPrevented ||
    event.nativeEvent.isComposing ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey
  )
    return;
  const panel = event.currentTarget;
  const search = panel.querySelector<HTMLInputElement>('input[type="search"]');
  const input = target === search;
  if (input && event.key !== "ArrowDown") return;
  if (!input && !target.matches("button, summary")) {
    if (target instanceof HTMLSelectElement) event.stopPropagation();
    return;
  }
  if (event.key === "Escape" && !input && search) {
    event.preventDefault();
    event.stopPropagation();
    search.focus();
    return;
  }
  if (!navigation.includes(event.key)) {
    // 保留原生按钮的激活行为。
    if ([" ", "Enter", "Delete", "Backspace"].includes(event.key)) event.stopPropagation();
    return;
  }
  event.stopPropagation();
  if (event.shiftKey) return;
  const options = Array.from(panel.querySelectorAll<HTMLButtonElement>(choice)).filter(
    (el) => !el.disabled && !el.closest("details:not([open]), [hidden], [inert]"),
  );
  if (input) {
    if (options.length) {
      event.preventDefault();
      options[0].focus();
    }
    return;
  }
  const index = options.findIndex((el) => el === target);
  if (index < 0) {
    if (event.key === "ArrowDown") {
      const group = target.closest("section,details");
      const first = target.hasAttribute("data-pack-back")
        ? options[0]
        : options.find((el) => group?.contains(el));
      if (first) {
        event.preventDefault();
        first.focus();
      }
    }
    return;
  }
  event.preventDefault();
  if (event.key === "Home" || event.key === "End") {
    (event.key === "Home" ? options[0] : options.at(-1))?.focus();
    return;
  }
  const grid = target.parentElement!;
  const columns = getComputedStyle(grid).gridTemplateColumns.trim().split(/\s+/).length;
  const forward = event.key === "ArrowDown" || event.key === "ArrowRight";
  if (panel.dataset.pane === "sticker" && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
    // 分组末行常常不满四列。先按可见网格分行，再从相邻行选最近的一列。
    const rows: HTMLButtonElement[][] = [];
    for (const option of options) {
      const row = rows.at(-1);
      if (!row || row.length === columns || row[0].parentElement !== option.parentElement)
        rows.push([option]);
      else row.push(option);
    }
    const current = rows.findIndex((row) => row.includes(options[index]));
    const column = rows[current].indexOf(options[index]);
    const adjacent = rows[current + (forward ? 1 : -1)];
    if (adjacent) adjacent[Math.min(column, adjacent.length - 1)].focus();
    else if (!forward) search?.focus();
    return;
  }
  const step = event.key === "ArrowDown" || event.key === "ArrowUp" ? columns : 1;
  const neighbor = options[index + (forward ? step : -step)];
  const next =
    neighbor?.parentElement === grid
      ? neighbor
      : forward
        ? options.slice(index + 1).find((el) => el.parentElement !== grid)
        : options
            .slice(0, index)
            .reverse()
            .find((el) => el.parentElement !== grid);
  if (next) next.focus();
  else if (!forward) search?.focus();
}

export function clearMaterialSearch(event: KeyboardEvent<HTMLInputElement>, clear?: () => void) {
  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
  event.preventDefault();
  event.stopPropagation();
  if (clear) clear();
  else
    document.querySelector<HTMLElement>("[data-canvas-viewport]")?.focus({ preventScroll: true });
}
