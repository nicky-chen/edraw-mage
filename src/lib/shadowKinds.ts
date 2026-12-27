import { styleSelection } from "@/lib/styleSelection";
import type { SelectionCaps } from "./selectionCaps";
import documentColors from "@/lib/documentColors.json";
import { SHADOW_PRESETS } from "@/lib/shadowPresets";
import type { Shadow } from "@/lib/types/bindings/Shadow";
import type { ShadowKind } from "@/lib/types/bindings/ShadowKind";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";

/**
 * 阴影种类的辅助：读当前种类、在保留参数的前提下换种类，以及偏移 ↔ 「距离 / 角度」的换算
 * （内阴影与透视阴影的面板参数用距离 + 角度表达，向外投影仍用 X / Y 偏移）。
 */

/** 阴影的种类；旧数据没有 `shadow_kind` 字段时按向外投影（从前只有这一种）。 */
export function shadowKindOf(shadow: Shadow | null | undefined): ShadowKind {
  return shadow?.shadow_kind ?? "outer";
}

/** 阴影的种类是否一致（多选回显用）。 */
export function sameShadowKind(a: Shadow | null, b: Shadow | null): boolean {
  return a === null || b === null ? a === b : shadowKindOf(a) === shadowKindOf(b);
}

/** 没有阴影时换种类从第一个预置起步（保留「点一下就有个合理的阴影」的惯例）。 */
const firstPresetShadow = (): Shadow => {
  const preset = SHADOW_PRESETS[0];
  return {
    color: documentColors.shadow.color,
    opacity: documentColors.shadow.opacity,
    blur: preset.blur,
    offset_x: preset.x,
    offset_y: preset.y,
    shadow_kind: "outer",
  };
};

/** 换阴影的种类，颜色 / 不透明度 / 模糊 / 偏移都留着；没有阴影时从第一个预置起步。 */
export function withShadowKind(shadow: Shadow | null, kind: ShadowKind): ShadowPatch {
  const base: Shadow = shadow ?? firstPresetShadow();
  return { kind: "set", ...base, shadow_kind: kind };
}

/** 偏移 → 距离（pt）与角度（度）：0° 朝右、90° 朝下（屏幕坐标，顺时针为正），与界面一致。 */
export function offsetToPolar(
  offsetX: number,
  offsetY: number,
): { distance: number; angle: number } {
  const distance = Math.hypot(offsetX, offsetY);
  const angle = (Math.atan2(offsetY, offsetX) * 180) / Math.PI;
  return { distance, angle: (angle + 360) % 360 };
}

/** 距离与角度 → 偏移：角度按屏幕坐标顺时针为正。 */
export function polarToOffset(
  distance: number,
  angle: number,
): { offset_x: number; offset_y: number } {
  const radians = (angle * Math.PI) / 180;
  return { offset_x: distance * Math.cos(radians), offset_y: distance * Math.sin(radians) };
}

/** 阴影是否一致（多选回显用）：种类、颜色、不透明度、模糊、偏移任一不同就不高亮预置。 */
export const sameShadow = (a: Shadow | null, b: Shadow | null) =>
  a === null || b === null
    ? a === b
    : (a.shadow_kind ?? "outer") === (b.shadow_kind ?? "outer") &&
      a.color.toLowerCase() === b.color.toLowerCase() &&
      Math.abs(a.opacity - b.opacity) < 1e-6 &&
      (a.size ?? 100) === (b.size ?? 100) &&
      Math.abs(a.blur - b.blur) < 1e-6 &&
      Math.abs(a.offset_x - b.offset_x) < 1e-6 &&
      Math.abs(a.offset_y - b.offset_y) < 1e-6;

export function selectedShadow(sel: SelectionCaps) {
  const targets = styleSelection(sel).shadows;
  const focus = targets.at(-1);
  const shadow = focus?.shadow ?? null;
  const present = targets.flatMap(item => item.shadow ? [item.shadow] : []);
  const sample = present.at(-1);
  const differs = (read: (s: Shadow) => number | string) =>
    !!sample && (present.length !== targets.length || present.some(s => read(s) !== read(sample)));
  return {
    shadow,
    focus,
    mixed: targets.some((item) => !sameShadow(item.shadow ?? null, shadow)),
    sample,
    fields: {
      size: differs(s => s.size ?? 100),
      color: differs(s => s.color.toLowerCase()),
      opacity: differs(s => s.opacity),
      blur: differs(s => s.blur),
      x: differs(s => s.offset_x),
      y: differs(s => s.offset_y),
      angle: differs(s => offsetToPolar(s.offset_x, s.offset_y).angle.toFixed(2)),
      distance: differs(s => Math.hypot(s.offset_x, s.offset_y).toFixed(2)),
    },
    kindMixed: targets.some((item) => !sameShadowKind(item.shadow ?? null, shadow)),
  };
}
