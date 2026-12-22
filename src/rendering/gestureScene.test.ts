import { describe, expect, it } from "vitest";
import { sceneItem } from "@/lib/sceneItems";
import type { GestureFrame } from "@/lib/types/bindings/GestureFrame";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { moveRoutes } from "./viewportItems";
import { gestureScene } from "./gestureScene";

const a = { id: "a", x: 20 } as RenderItem;
const b = { id: "b", x: 40 } as RenderItem;
const base = { doc: { id: "d" }, page: { id: "p" }, items: [a, b], gesture_token: "t" } as SceneDto;
const frame: GestureFrame = {
  token: "t",
  doc_id: "d",
  page_id: "p",
  dirty: true,
  items: [{ ...b, x: 85 }],
  selection: null,
  marquee: null,
  guides: [],
  glue_points: [],
  waypoints: [],
  custom_ports: [],
  content_bounds: null,
};

describe("手势增量", () => {
  it("重用静态项和顺序，起手快照保持不变", () => {
    const next = gestureScene(base, frame)!;
    expect(next.items[0]).toBe(a);
    expect(next.items[1]).toBe(frame.items[0]);
    expect(sceneItem(next.items, "b")?.x).toBe(85);
    expect(sceneItem(base.items, "b")?.x).toBe(40);
    expect(next.doc.dirty).toBe(true);
    expect(gestureScene(base, { ...frame, items: [] })?.items).toBe(base.items);
  });
  it.each([2, 10000])("只预览视口内改道的线，排除移动层中的选中线（%i 项）", (count) => {
    const items = Array.from({ length: count }, (_, i) => ({
      ...a, id: String(i), kind: "connector" as const, path: "M0 0 L10 0",
    }));
    const view = { min_x: 0, max_x: 50, min_y: 0, max_y: 50 };
    const changed = { ...items[0], path: "M0 0 L0 10" };
    const offscreen = { ...items[1], x: 100, paint_bounds: { ...view, min_x: 100, max_x: 120 } };
    const next = gestureScene({ ...base, items }, { ...frame, items: [changed, offscreen] })!;
    expect(moveRoutes(items, next.items, view, new Set())).toEqual([changed]);
    expect(moveRoutes(items, next.items, view, new Set(["0"]))).toEqual([]);
    expect(moveRoutes(items, items, view, new Set())).toEqual([]);
  });
  it("松手后切到新基准，历史和快捷按钮与引擎同步", () => {
    const history = { undo: [{ kind: "move" as const, count: 1 }], redo: [], limit: 20 };
    const result = gestureScene(base, { ...frame, scene_key: "idle", dirty: false, history })!;
    expect(result.gesture_token).toBeUndefined();
    expect(result.scene_key).toBe("idle");
    expect(result.history).toBe(history);
    expect(result.doc.can_undo).toBe(true);
    expect(result.doc.can_redo).toBe(false);
    expect(result.doc.dirty).toBe(false);
  });
  it("拒绝串页、迟到或与基准图元不匹配的帧", () => {
    for (const invalid of [
      null,
      { ...frame, doc_id: "other" },
      { ...frame, page_id: "other" },
      { ...frame, token: "past" },
      { ...frame, items: [{ ...b, id: "missing" }] },
      { ...frame, items: [...frame.items, ...frame.items] },
    ]) {
      expect(gestureScene(base, invalid)).toBeNull();
    }
  });
});
