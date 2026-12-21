import { describe, expect, it } from "vitest";
import { sceneItem } from "@/lib/sceneItems";
import type { GestureFrame } from "@/lib/types/bindings/GestureFrame";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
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
