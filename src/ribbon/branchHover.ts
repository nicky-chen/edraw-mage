import type { MouseEvent } from "react";

type PointerPosition = Pick<MouseEvent, "clientX" | "clientY">;

interface Trail {
  trigger: HTMLElement;
  x: number;
  y: number;
  pending?: { row: HTMLElement; activate: () => void; timer: number };
}

const trails = new WeakMap<Element, Trail>();

function clear(menu: Element) {
  const trail = trails.get(menu);
  if (trail?.pending) window.clearTimeout(trail.pending.timer);
  trails.delete(menu);
}

// 只保护从父行到子菜单近边的三角区域。固定面板被拖动后也按实时位置判断。
function aiming(trail: Pick<Trail, "x" | "y">, popup: Element, event: PointerPosition) {
  const rect = popup.getBoundingClientRect();
  const edge = rect.left > trail.x ? rect.left : rect.right;
  const ratio = (event.clientX - trail.x) / (edge - trail.x);
  if (!(ratio > 0 && ratio <= 1)) return false;
  const projected = trail.y + (event.clientY - trail.y) / ratio;
  return projected >= rect.top - 12 && projected <= rect.bottom + 12;
}

function delay(trail: Trail, menu: Element, row: HTMLElement, activate: () => void) {
  if (trail.pending) window.clearTimeout(trail.pending.timer);
  const timer = window.setTimeout(() => {
    clear(menu);
    if (row.isConnected && row.matches(":hover")) activate();
  }, 300);
  trail.pending = { row, activate, timer };
}

export function hoverRow(event: PointerPosition, row: HTMLElement, activate: () => void) {
  const menu = row.closest('[role="menu"]');
  if (!menu) return activate();
  const trail = trails.get(menu);
  const popup = trail?.trigger.querySelector("[data-cascade]");
  if (trail && popup && trail.trigger !== row && aiming(trail, popup, event)) {
    delay(trail, menu, row, activate);
    return;
  }
  clear(menu);
  activate();
}

// 在父层更新鼠标焦点之前调用。正在斜穿的行不能拿到焦点，否则原分支会通过 blur 收起。
export function followBranch(event: PointerPosition & { currentTarget: HTMLElement; target: EventTarget }) {
  const menu = event.currentTarget;
  const target = event.target as HTMLElement;
  const trail = trails.get(menu);
  const branch = target.closest<HTMLElement>("[data-branch]");
  if (target.closest("[data-cascade]")) {
    clear(menu);
  } else if (trail?.pending && trail.pending.row.contains(target)) {
    const { row, activate } = trail.pending;
    const popup = trail.trigger.querySelector("[data-cascade]");
    if (popup && aiming(trail, popup, event)) {
      delay(trail, menu, row, activate);
      return true;
    }
    clear(menu);
    activate();
  } else if (trail && !branch) {
    // 矮窗中子层会上移，途中经过的色板行没有 data-branch，也不能抢走焦点。
    const popup = trail.trigger.querySelector("[data-cascade]");
    if (popup && aiming(trail, popup, event)) return true;
    clear(menu);
  } else if (branch) {
    clear(menu);
    trails.set(menu, { trigger: branch, x: event.clientX, y: event.clientY });
  }
  return false;
}

export function cancelBranchHover(event: { currentTarget: Element }) {
  clear(event.currentTarget);
}

// 子层可能比父菜单长，指针在两者之间的空白上移动时父菜单收不到 mousemove。
// 只在这段过渡期间跟踪，停止靠近时沿用原来的离开延时。
export function trackBranchExit(group: HTMLElement, from: PointerPosition, close: () => void) {
  const popup = group.querySelector("[data-cascade]");
  const origin = { x: from.clientX, y: from.clientY };
  let lastX = origin.x;
  let timer: number;
  const cancel = () => {
    window.clearTimeout(timer);
    document.removeEventListener("mousemove", move, true);
  };
  const schedule = () => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      cancel();
      if (group.isConnected && !group.querySelector("[data-cascade]:focus-within")) close();
    }, 180);
  };
  const move = (event: globalThis.MouseEvent) => {
    if (!popup?.isConnected || (event.target instanceof Node && group.contains(event.target))) {
      cancel();
      return;
    }
    if (Math.abs(event.clientX - origin.x) > Math.abs(lastX - origin.x) &&
        aiming(origin, popup, event)) {
      lastX = event.clientX;
      schedule();
    }
  };
  if (popup) document.addEventListener("mousemove", move, true);
  schedule();
  return cancel;
}
