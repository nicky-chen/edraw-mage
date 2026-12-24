import { afterEach, expect, it, vi } from "vitest";
import { cancelBranchHover, followBranch, hoverRow, trackBranchExit } from "./branchHover";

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

it.each([1, -1])("离开父层仍持续斜向子菜单，停下才收起，方向 %i", (sign) => {
  const {menu, popup} = crossing();
  cancelBranchHover({currentTarget: menu});
  const close = vi.fn();
  const group = menu.firstElementChild as HTMLElement;
  popup.getBoundingClientRect = () => new DOMRect(sign > 0 ? 400 : 40, 0, 160, 280);
  const stop = trackBranchExit(group, {clientX:300,clientY:100}, close);
  for (let step = 1; step <= 4; step++) {
    vi.advanceTimersByTime(120);
    document.dispatchEvent(new MouseEvent("mousemove", {clientX:300+sign*step*20,clientY:100+step*30}));
    expect(close).not.toHaveBeenCalled();
  }
  vi.advanceTimersByTime(181);
  expect(close).toHaveBeenCalledOnce();
  stop();
});

it("进入子菜单后清除离开计时", () => {
  const {menu, popup} = crossing();
  cancelBranchHover({currentTarget:menu});
  const close = vi.fn();
  const stop = trackBranchExit(menu.firstElementChild as HTMLElement, {clientX:100, clientY:60}, close);
  popup.dispatchEvent(new MouseEvent("mousemove", {clientX:190,clientY:120,bubbles:true}));
  vi.runAllTimers();
  expect(close).not.toHaveBeenCalled();
  stop();
});
