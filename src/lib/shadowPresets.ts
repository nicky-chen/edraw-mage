import documentColors from "@/lib/documentColors.json";
import type { Shadow } from "@/lib/types/bindings/Shadow";
import type { ShadowPatch } from "@/lib/types/bindings/ShadowPatch";

const DEFAULTS = documentColors.shadow;

/** 一个预置外阴影：标识（也是词条 `shadow.<id>` 的后缀）、偏移与模糊半径（pt）。 */
export const SHADOW_PRESETS = DEFAULTS.presets;

/** 「无阴影」的标识：永远排在预置列表最前。 */
const NO_SHADOW = "none";

/** 全部阴影样式的标识：`none` 在最前，其余顺序即界面上的展示顺序。 */
export const SHADOW_PRESET_IDS: readonly string[] = [
  NO_SHADOW,
  ...SHADOW_PRESETS.map((preset) => preset.id),
];

/** 按预置取阴影补丁：`none` 去掉阴影，其余用预置的偏移与模糊，颜色与不透明度取文档数据里的默认值。 */
export function shadowPresetPatch(presetId: string): ShadowPatch {
  const preset = SHADOW_PRESETS.find((candidate) => candidate.id === presetId);
  if (!preset) return { kind: "none" };
  return {
    kind: "set",
    color: DEFAULTS.color,
    opacity: DEFAULTS.opacity,
    blur: preset.blur,
    offset_x: preset.x,
    offset_y: preset.y,
  };
}

/** 当前阴影对应的预置标识（给界面高亮）：没有阴影是 `none`，对不上任何预置的自定义阴影是
 *  null。预置都是向外投影，内阴影 / 透视阴影对不上任何预置。 */
export function shadowPresetIdOf(shadow: Shadow | null | undefined): string | null {
  if (!shadow) return NO_SHADOW;
  if ((shadow.size ?? 100) !== 100) return null;
  if ((shadow.shadow_kind ?? "outer") !== "outer") return null;
  const preset = SHADOW_PRESETS.find(
    (candidate) =>
      candidate.x === shadow.offset_x &&
      candidate.y === shadow.offset_y &&
      candidate.blur === shadow.blur,
  );
  return preset?.id ?? null;
}
