import { act, render, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { usePaintFrame } from "./paintFrame";
import { SceneSurface } from "./SceneSurface";

const items = Array.from(
  { length: 250 },
  (_, x) =>
    ({
      id: String(x),
      kind: "shape",
      x,
      y: 0,
      width: 1,
      height: 1,
      rotation: 0,
      text: [] as RenderItem["text"],
      paint_bounds: { min_x: x, min_y: 0, max_x: x + 1, max_y: 1 },
    }) as RenderItem,
);
const area = { min_x: 10, min_y: 0, max_x: 15, max_y: 1 };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("悬浮在视口内时保留绘制列表，出屏时仍能保留活动项和原始层序", () => {
  const { result, rerender } = renderHook(
    (hovered: string | null) =>
      usePaintFrame(items, area, [], 1, null, hovered, null, "icon", false),
    { initialProps: "12" },
  );
  const visible = result.current.visible;
  expect(visible.map((i) => i.x)).toEqual([9, 10, 11, 12, 13, 14, 15]);
  rerender("13");
  expect(result.current.visible).toBe(visible);
  rerender("2");
  expect(result.current.visible).toEqual([items[2], ...visible]);
});

it("仅保留一个在途请求和最新视口，过期帧和错误字节都不替换 SVG", async () => {
  vi.useFakeTimers();
  const pending: Array<(pixels: Uint8Array) => void> = [];
  const paint = vi.fn(() => new Promise<Uint8Array>((resolve) => pending.push(resolve)));
  const status = vi.fn();
  const surface = (x: number) => (
    <svg>
      <SceneSurface
        frame={{
          visible: items.slice(0, 1),
          selected: new Set(),
          zoom: 1,
          editing: null,
          dimmed: false,
          showNote: false,
          expandedNotes: null,
        }}
        docId="a"
        pageId="b"
        origin={{ x, y: 0 }}
        size={{ width: 2, height: 1 }}
        enabled
        interacting={false}
        paint={paint}
        onStatus={status}
      />
    </svg>
  );
  const { rerender } = render(surface(0));
  act(() => vi.advanceTimersByTime(100));
  for (const x of [1, 2]) {
    rerender(surface(x));
    act(() => vi.advanceTimersByTime(100));
  }
  expect(paint).toHaveBeenCalledTimes(1);
  const ctx = vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  await act(async () => pending.shift()!(new Uint8Array(8)));
  expect(ctx).not.toHaveBeenCalled();
  expect(paint).toHaveBeenCalledTimes(2);
  expect(paint).toHaveBeenLastCalledWith(expect.objectContaining({ left: 2 }));
  await act(async () => pending.shift()!(new Uint8Array(1)));
  expect(status.mock.calls.flat()).toEqual(["svg", "fallback"]);
});
