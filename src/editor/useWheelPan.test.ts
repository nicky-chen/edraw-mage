import { act, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { PAGE, wheelPosition, wheelTarget } from "./layout";
import { useWheelPan } from "./useWheelPan";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("按时间推进，转向时不消耗反向小步，回滚能准确回到起点", () => {
  const from = { x: 0, y: 0 };
  const to = { x: 0, y: 120 };
  expect(wheelPosition(from, to, -1)).toEqual(from);
  const mid = wheelPosition(from, to, 64);
  expect(mid.y).toBe(90);
  expect(wheelPosition(from, to, 128)).toBe(to);
  expect(wheelPosition(from, to, 240)).toBe(to);
  expect(wheelTarget(mid, to, { x: 0, y: -1 })).toEqual(mid);
  expect(wheelTarget(mid, to, { x: 0, y: -120 })).toEqual(to);
});

function setup(size = { width: 600, height: 480 }) {
  vi.useFakeTimers();
  const viewport = { current: document.createElement("div") };
  const pan = { current: { x: 0, y: 0 } };
  const zoomAt = vi.fn();
  const move = vi.fn();
  const view = renderHook(
    ({ id, drawing }) =>
      useWheelPan(viewport, pan, size, 1, { ...PAGE, id }, move, zoomAt, () => drawing),
    { initialProps: { id: "p1", drawing: false } },
  );
  const wheel = (deltaY: number, opts = {}) =>
    fireEvent.wheel(viewport.current, { deltaY, ...opts });
  const tick = (ms: number) =>
    act(() => {
      vi.advanceTimersByTime(ms);
    });
  return { pan, zoomAt, move, view, wheel, tick };
}

it("按页输入取当前画布宽高，Shift 按宽度横滚，普通行单位保持 16 像素", () => {
  const { wheel, tick, pan } = setup({ width: 300, height: 210 });
  wheel(1, { deltaMode: 2, deltaX: -1 });
  tick(144);
  expect(pan.current).toEqual({ x: -300, y: 210 });
  wheel(1, { deltaMode: 2, shiftKey: true });
  tick(144);
  expect(pan.current).toEqual({ x: 0, y: 210 });
  wheel(-2, { deltaMode: 1 });
  tick(144);
  expect(pan.current).toEqual({ x: 0, y: 178 });
});

it("滚轮连续输入合并到最新终点，细增量、绘图与减少动态效果直接响应", () => {
  const { pan, move, view, wheel, tick } = setup();
  wheel(60);
  wheel(60);
  expect(move).not.toHaveBeenCalled();
  tick(32);
  expect(pan.current.y).toBeGreaterThan(0);
  expect(pan.current.y).toBeLessThan(120);
  tick(140);
  expect(pan.current.y).toBe(120);
  wheel(3, { shiftKey: true });
  expect(pan.current.x).toBe(3);
  view.rerender({ id: "p1", drawing: true });
  wheel(-80);
  expect(pan.current.y).toBe(40);
  view.rerender({ id: "p1", drawing: false });
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  wheel(-40);
  expect(pan.current.y).toBe(0);
});

it("平移途中按下、改缩放、切页、失焦和卸载都不再回写旧位置", () => {
  const { pan, view, wheel, tick, zoomAt } = setup();
  for (const interrupt of [
    () => fireEvent.pointerDown(window),
    () => wheel(-20, { ctrlKey: true }),
    () => view.rerender({ id: "p2", drawing: false }),
    () => fireEvent.blur(window),
    () => view.unmount(),
  ]) {
    wheel(60);
    tick(32);
    const held = pan.current;
    interrupt();
    tick(300);
    expect(pan.current).toBe(held);
  }
  expect(zoomAt).toHaveBeenCalledOnce();
});
