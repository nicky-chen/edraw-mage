import { describe, expect, it } from "vitest";

import documentColors from "./documentColors.json";
import { shadowPresetPatch, SHADOW_PRESETS } from "./shadowPresets";
import {
  offsetToPolar,
  polarToOffset,
  sameShadowKind,
  shadowKindOf,
  withShadowKind,
} from "./shadowKinds";
import type { Shadow } from "./types/bindings/Shadow";

const near = (a: number, b: number) => Math.abs(a - b) < 1e-9;

describe("shadowKinds · 阴影的种类", () => {
  it("旧数据没有种类字段时按向外投影；种类一致才算一致", () => {
    expect(shadowKindOf(null)).toBe("outer");
    expect(shadowKindOf({ color: "#000000", opacity: 0.3, blur: 6, offset_x: 3, offset_y: 3 })).toBe(
      "outer",
    );
    expect(
      shadowKindOf({
        color: "#000000",
        opacity: 0.3,
        blur: 6,
        offset_x: 3,
        offset_y: 3,
        shadow_kind: "perspective",
      }),
    ).toBe("perspective");
    expect(sameShadowKind(null, presetShadow())).toBe(false);
    expect(sameShadowKind(null, { ...presetShadow(), shadow_kind: "inner" })).toBe(false);
    expect(sameShadowKind(presetShadow(), { ...presetShadow(), shadow_kind: "outer" })).toBe(true);
  });

  it("换种类保留颜色 / 不透明度 / 模糊 / 偏移；没有阴影时从第一个预置起步", () => {
    const inner: Shadow = { ...presetShadow(), shadow_kind: "inner" };
    expect(withShadowKind(inner, "perspective")).toEqual({ kind: "set", ...inner, shadow_kind: "perspective" });
    // 没有阴影：一套「右下阴影」的参数，只把种类换掉
    expect(withShadowKind(null, "inner")).toEqual({
      kind: "set",
      color: documentColors.shadow.color,
      opacity: documentColors.shadow.opacity,
      blur: SHADOW_PRESETS[0].blur,
      offset_x: SHADOW_PRESETS[0].x,
      offset_y: SHADOW_PRESETS[0].y,
      shadow_kind: "inner",
    });
  });

  it("偏移 ↔ 距离 / 角度：0° 朝右、90° 朝下（屏幕坐标顺时针）", () => {
    expect(offsetToPolar(3, 0)).toEqual({ distance: 3, angle: 0 });
    const down = offsetToPolar(0, 3);
    expect(down.distance).toBe(3);
    expect(down.angle).toBe(90);
    const diagonal = offsetToPolar(3, 3);
    expect(near(diagonal.distance, Math.hypot(3, 3))).toBe(true);
    expect(near(diagonal.angle, 45)).toBe(true);
    // 左上：225°（或 -135° 折算过来）
    expect(near(offsetToPolar(-2, -2).angle, 225)).toBe(true);
    const back = polarToOffset(diagonal.distance, diagonal.angle);
    expect(near(back.offset_x, 3)).toBe(true);
    expect(near(back.offset_y, 3)).toBe(true);
    const left = polarToOffset(5, 180);
    expect(near(left.offset_x, -5)).toBe(true);
    expect(near(left.offset_y, 0)).toBe(true);
  });

  /** 一套外阴影参数（预置「右下阴影」）。 */
  function presetShadow(): Shadow {
    const patch = shadowPresetPatch(SHADOW_PRESETS[0].id);
    if (patch.kind !== "set") throw new Error("预置应是 set 补丁");
    return patch;
  }
});