import { describe, expect, it } from "vitest";

import { ZOOM_PRESETS, zoomOfPreset, zoomPresetOf } from "./zoomPresets";

describe("缩放预设", () => {
  it("档位是 10 / 25 / 50 / 75 / 100 / 150 / 200 / 400%，升序排列", () => {
    expect([...ZOOM_PRESETS]).toEqual([10, 25, 50, 75, 100, 150, 200, 400]);
    // 升序：下拉里从小到大排
    expect([...ZOOM_PRESETS]).toEqual([...ZOOM_PRESETS].sort((a, b) => a - b));
  });

  it("预设换成倍率：两端正好是缩放范围的 10% 与 400%", () => {
    expect(zoomOfPreset(10)).toBe(0.1);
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
    expect(zoomPresetOf(0.0999999)).toBe(10);
  });
});
