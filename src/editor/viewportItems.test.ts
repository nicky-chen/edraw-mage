import { replaceItems } from "@/lib/sceneItems";
import { expect, it } from "vitest";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { paintWindow } from "./layout";
import { viewportItems } from "@/rendering/viewportItems";

const items = Array.from(
  { length: 500 },
  (_, i) =>
    ({
      id: String(i),
      paint_bounds: { min_x: i * 128, min_y: 0, max_x: i * 128 + 40, max_y: 40 },
    }) as RenderItem,
);

it("平移和缩放使用文档坐标，保留两侧缓冲和交互图元的图层顺序", () => {
  const view = paintWindow(512, 240, 2, { x: -1024, y: 0 });
  expect(view).toEqual({ min_x: 448, min_y: -64, max_x: 832, max_y: 192 });
  const visible = viewportItems(items, view, ["400", "1"]);
  expect(visible.map((item) => item.id)).toEqual(["1", "4", "5", "6", "400"]);
  expect(visible[1]).toBe(items[4]);
  expect(viewportItems(items, paintWindow(0, 0, 2, { x: 0, y: 0 }), [])).toHaveLength(0);
  expect(viewportItems(items, null, [])).toHaveLength(0);
});

it("跨过视口的长线、缺少边界的旧项和边缘接触的内容都不丢", () => {
  const view = paintWindow(512, 240, 1, { x: 0, y: 0 });
  const unknown = { id: "old" } as RenderItem;
  const long = {
    id: "line",
    paint_bounds: { min_x: -1000, min_y: 0, max_x: 1000, max_y: 0 },
  } as RenderItem;
  const all = [...items, unknown, long];
  expect(viewportItems(all, view, []).map((e) => e.id)).toEqual([
    "0",
    "1",
    "2",
    "3",
    "4",
    "5",
    "old",
    "line",
  ]);
  const small = items.slice(0, 20);
  expect(viewportItems(small, view, [])).toBe(small);
});

it("大图平移只读取相交块，移动后更新远端块且保留历史快照", () => {
  let reads = 0;
  const page = Array.from({ length: 10000 }, (_, i) => ({
    id: String(i),
    get paint_bounds() {
      reads++;
      return { min_x: i, min_y: 0, max_x: i + 1, max_y: 1 };
    },
  }) as RenderItem);
  const view = (x: number) => ({ min_x: x, min_y: 0, max_x: x + 1, max_y: 1 });
  viewportItems(page, view(0), []);
  reads = 0;
  const pins = ["9000", "1", "1", null, "missing", "101"];
  expect(viewportItems(page, view(100), pins).map(i => i.id)).toEqual(["1","99","100","101","9000"]);
  expect(reads).toBeLessThanOrEqual(64);
  const moved = replaceItems(page, [{ id: "9000", paint_bounds: view(150) } as RenderItem])!;
  reads = 0;
  expect(viewportItems(moved, view(100), []).map(i => i.id)).toEqual(["99","100","101"]);
  expect(viewportItems(moved, view(150), []).map(i => i.id)).toEqual(["149","150","151","9000"]);
  expect(viewportItems(moved, view(9000), []).map(i => i.id)).toEqual(["8999","9001"]);
  // 重建一个块、在 150 附近检查本地块与移入块、在 9000 附近只检查原块。
  expect(reads).toBeLessThanOrEqual(4 * 64);
  expect(viewportItems(page, view(9000), []).map(i => i.id)).toEqual(["8999","9000","9001"]);
});
