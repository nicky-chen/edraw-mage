import { fromRulerUnit, toRulerUnit, type RulerUnit } from "@/lib/rulerUnits";
import type { Axis } from "@/lib/types/bindings/SnapAxis";
import type { GuideLine } from "@/lib/types/bindings/GuideLine";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";

type Sheet = Pick<PageSummary, "id" | "width" | "height">;
export const guideLimit = (page: Sheet, axis: Axis) => (axis === "x" ? page.width : page.height);

export function guideDrop(
  page: Sheet,
  axis: Axis,
  from: number | null,
  at: number,
  returned: boolean,
): PageAction | null {
  const to = returned ? null : at;
  if (
    to === from ||
    (to !== null && (!Number.isFinite(to) || to < 0 || to > guideLimit(page, axis)))
  )
    return null;
  return { kind: "edit_guide", page_id: page.id, axis, from, to };
}

export function guideKey(page: Sheet, guide: GuideLine, key: string, shift: boolean) {
  const { axis, at } = guide;
  if (key === "Delete" || key === "Backspace") return guideDrop(page, axis, at, at, true);
  const [back, forward] = axis === "x" ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
  const step = shift ? 10 : 1;
  if (key !== back && key !== forward) return null;
  const next = Math.min(guideLimit(page, axis), Math.max(0, at + (key === back ? -step : step)));
  return guideDrop(page, axis, at, next, false);
}

/** 显示值保留四位小数，恰好输入标尺末端时还原精确纸边。 */
export function guidePosition(
  page: Sheet,
  axis: Axis,
  raw: string,
  unit: RulerUnit,
  scale: number,
) {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value) || value < 0) return null;
  const limit = guideLimit(page, axis);
  const max = Number(toRulerUnit(limit * scale, unit).toFixed(4));
  if (value > max) return null;
  return value === max ? limit : fromRulerUnit(value, unit) / scale;
}
