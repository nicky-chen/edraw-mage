import { afterEach, expect, it, vi } from "vitest";
import { cancelBranchHover, followBranch, hoverRow } from "./branchHover";

afterEach(() => {
  vi.useRealTimers();
  document.body.replaceChildren();
});

function crossing() {
  vi.useFakeTimers();
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  menu.innerHTML = "<div data-branch><div data-cascade></div></div><button></button>";
  document.body.append(menu);
  const row = menu.querySelector("button")!;
  const popup = menu.querySelector<HTMLElement>("[data-cascade]")!;
  popup.getBoundingClientRect = () => new DOMRect(180, 0, 160, 280);
  const matches = row.matches.bind(row);
  vi.spyOn(row, "matches").mockImplementation((s) => s === ":hover" || matches(s));
  const event = (target: Element, clientX: number, clientY: number) =>
    ({ currentTarget: menu, target, clientX, clientY });
  const activate = vi.fn();
  followBranch(event(menu.firstElementChild!, 60, 40));
  const next = event(row, 90, 68);
  hoverRow(next, row, activate);
  expect(followBranch(next)).toBe(true);
  return { event, row, menu, popup, activate };
}

it("慢速斜穿父行进入子层，途中不会切换分支", () => {
  const { event, row, popup, activate } = crossing();
  vi.advanceTimersByTime(230);
  expect(followBranch(event(row, 140, 100))).toBe(true);
  vi.advanceTimersByTime(220);
  followBranch(event(popup, 202, 150));
  vi.runAllTimers();
  expect(activate).not.toHaveBeenCalled();
});

it("停在其他行只切换一次，按键取消则不切换", () => {
  const first = crossing();
  vi.advanceTimersByTime(310);
  expect(first.activate).toHaveBeenCalledTimes(1);
  const second = crossing();
  cancelBranchHover({ currentTarget: second.menu });
  vi.runAllTimers();
  expect(second.activate).not.toHaveBeenCalled();
});

it("反向移动立即切换父行", () => {
  const { event, row, activate } = crossing();
  expect(followBranch(event(row, 38, 70))).toBe(false);
  expect(activate).toHaveBeenCalledTimes(1);
});
