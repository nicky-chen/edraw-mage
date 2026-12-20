import { describe, expect, it } from "vitest";

import { ZOOM_PRESETS, zoomOfPreset, zoomPresetOf } from "./zoomPresets";

describe("缩放预设", () => {
  it("显示比例的八个档位按降序排列", () => {
    expect([...ZOOM_PRESETS]).toEqual([400, 200, 150, 125, 100, 75, 50, 25]);
    expect(zoomPresetOf(0.1)).toBeNull();
  });

  it("预设换成倍率", () => {
    expect(zoomOfPreset(125)).toBe(1.25);
    expect(zoomOfPreset(100)).toBe(1);
    expect(zoomOfPreset(400)).toBe(4);
  });

  it("当前缩放落在哪一档：按整数百分比比，对不上返回 null", () => {
    expect(zoomPresetOf(1)).toBe(100);
    expect(zoomPresetOf(1.5)).toBe(150);
    expect(zoomPresetOf(0.25)).toBe(25);
    // 整页适配这类算出来的缩放不是预设档
    expect(zoomPresetOf(0.96)).toBeNull();
    expect(zoomPresetOf(1.3)).toBeNull();
  });

  it("四舍五入到整数百分比后相同的缩放算同一档", () => {
    expect(zoomPresetOf(1.5000001)).toBe(150);
    expect(zoomPresetOf(1.249999)).toBe(125);
  });
});
