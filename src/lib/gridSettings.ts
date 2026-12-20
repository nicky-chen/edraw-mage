/** 画布视图偏好。间距以 cm 计，页边距以 mm 计。 */
export const GRID_DEFAULTS = {
  horizontal: 1,
  columns: 2,
  vertical: 1,
  rows: 2,
  left: 10,
  right: 10,
  top: 10,
  bottom: 10,
};
export type GridField = keyof typeof GRID_DEFAULTS;

export function gridLimits(field: GridField) {
  if (field === "columns" || field === "rows") return { min: 1, max: 100, digits: 0 };
  if (field === "horizontal" || field === "vertical") return { min: 1, max: 1000, digits: 0 };
  return { min: 0, max: 1000, digits: 2 };
}

function gridNumber(field: GridField, value: number) {
  const { min, max, digits } = gridLimits(field);
  return Number(Math.min(max, Math.max(min, value)).toFixed(digits));
}

export function readGridNumbers(raw: unknown) {
  const values = { ...GRID_DEFAULTS };
  if (raw && typeof raw === "object") {
    for (const field of Object.keys(values) as GridField[]) {
      const value = (raw as Record<string, unknown>)[field];
      if (typeof value === "number" && Number.isFinite(value))
        values[field] = gridNumber(field, value);
    }
  }
  return values;
}
