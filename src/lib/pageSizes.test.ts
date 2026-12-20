import { describe, expect, it } from "vitest";

import { PAGE_PRESETS, PAGE_SIZE_LIMITS, matchPreset, presetSize } from "./pageSizes";

describe("纸型表", () => {
  it("代号唯一，宽高都是纵向（宽不超过高）", () => {
    const ids = PAGE_PRESETS.map((preset) => preset.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const preset of PAGE_PRESETS) {
      expect(preset.width).toBeLessThanOrEqual(preset.height);
      expect(preset.width).toBeGreaterThanOrEqual(PAGE_SIZE_LIMITS.min);
      expect(preset.height).toBeLessThanOrEqual(PAGE_SIZE_LIMITS.max);
    }
  });

  it("补齐了 A0–A6、B0–B6、Letter、Legal、Tabloid（原有的 7 种都在）", () => {
    const ids = new Set(PAGE_PRESETS.map((preset) => preset.id));
    for (const id of [
      "A0",
      "A1",
      "A2",
      "A3",
      "A4",
      "A5",
      "A6",
      "B0",
      "B1",
      "B2",
      "B3",
      "B4",
      "B5",
      "B6",
      "Letter",
      "Legal",
      "Tabloid",
    ]) {
      expect(ids.has(id), id).toBe(true);
    }
    expect(ids.size).toBe(17);
  });

  it("matchPreset 对每一种纸型都能往返：纵向与横向都认得出同一个代号", () => {
    for (const preset of PAGE_PRESETS) {
      expect(matchPreset(preset.width, preset.height)).toEqual({
        id: preset.id,
        orientation: "portrait",
      });
      expect(matchPreset(preset.height, preset.width)).toEqual({
        id: preset.id,
        orientation: "landscape",
      });
    }
  });

  it("新建文档的 A4 横向 842×595 认得出是 A4", () => {
    expect(matchPreset(842, 595)).toEqual({ id: "A4", orientation: "landscape" });
  });

  it("容差 2pt：取整误差不碍事，超出就是自定义尺寸", () => {
    expect(matchPreset(844, 597)?.id).toBe("A4");
    expect(matchPreset(846, 595)).toBeNull();
    expect(matchPreset(1000, 700)).toBeNull();
  });

  it("presetSize 按方向给出宽高；不认识的代号按 A4 算", () => {
    expect(presetSize("A4", "portrait")).toEqual({ width: 595, height: 842 });
    expect(presetSize("A4", "landscape")).toEqual({ width: 842, height: 595 });
    expect(presetSize("Tabloid", "landscape")).toEqual({ width: 1224, height: 792 });
    expect(presetSize("no-such-paper", "landscape")).toEqual({ width: 842, height: 595 });
  });

  it("presetSize 的结果都能被 matchPreset 认回原来的纸型", () => {
    for (const preset of PAGE_PRESETS) {
      for (const orientation of ["portrait", "landscape"] as const) {
        const size = presetSize(preset.id, orientation);
        expect(matchPreset(size.width, size.height)).toEqual({ id: preset.id, orientation });
      }
    }
  });
});
