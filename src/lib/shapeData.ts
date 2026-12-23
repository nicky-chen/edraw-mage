import documentColors from "./documentColors.json";
import type { ShapeProperty } from "./types/bindings/ShapeProperty";
import type { PropertyType } from "./types/bindings/PropertyType";
import type { PagePreview } from "./types/bindings/PagePreview";
import type { RenderItem } from "./types/bindings/RenderItem";

export const kinds = [
  "text",
  "number",
  "date_time",
  "duration",
  "currency",
  "boolean",
  "list",
  "color",
  "percent",
  "scientific",
] as const;
type DisplayKind = (typeof kinds)[number];
export function nextName(rows: ShapeProperty[], base: string) {
  const names = new Set(rows.map((f) => f.name.toLowerCase()));
  let n = 1;
  while (names.has(base.toLowerCase() + n)) n++;
  return base + n;
}
export function propertyKind(f: ShapeProperty): DisplayKind {
  return f.kind === "number" && f.format !== "decimal" ? f.format : f.kind;
}
export function property(name: string, display: DisplayKind = "text"): ShapeProperty {
  const format =
    display === "currency" || display === "percent" || display === "scientific"
      ? display
      : "decimal";
  const kind: PropertyType =
    display === "currency" || display === "percent" || display === "scientific"
      ? "number"
      : display;
  const value = {
    text: "",
    number: "0",
    list: "",
    boolean: "true",
    date_time: "",
    duration: "0",
    color: documentColors.palette[1],
  }[kind];
  return {
    name,
    kind,
    value,
    prompt: "",
    choices: [],
    unit: "",
    decimals: 0,
    format,
    grouping: true,
  };
}
export function listChoices(text: string) {
  return text
    .split(/[;；]/)
    .map((v) => v.trim())
    .filter(Boolean);
}
export function propertyValue(field: ShapeProperty, bool: (v: string) => string, locale: string) {
  const { kind, value, unit, format, decimals, grouping } = field;
  if (kind === "text" && field.uppercase !== undefined)
    return field.uppercase ? value.toLocaleUpperCase(locale) : value.toLocaleLowerCase(locale);
  if (kind === "boolean") return bool(value);
  if (kind === "date_time") return value.replace("T", " ");
  if (kind !== "number" && kind !== "duration") return value;
  if (!value || !Number.isFinite(Number(value))) return "";
  const number = Number(value).toLocaleString(locale, {
    style: format === "percent" ? "percent" : "decimal",
    notation: format === "scientific" ? "scientific" : "standard",
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
    useGrouping: grouping,
  });
  return format === "currency" ? (unit || "¥") + number : [number, unit].filter(Boolean).join(" ");
}

export type DataScope = "selected" | "page" | "document";
interface PropertyRow {
  page: number;
  item: RenderItem;
  cells: string[];
}
export function propertyTable(
  pages: PagePreview[],
  active: string,
  ids: string[],
  scope: DataScope,
  merge: boolean,
  label: (key: string) => string,
  format: (v: ShapeProperty) => string,
) {
  const selected = new Set(ids);
  const fields = new Set<string>();
  const entries: { page: PagePreview; item: RenderItem; count: number }[] = [];
  for (const page of pages) {
    if (scope !== "document" && page.id !== active) continue;
    const groups = new Map<string, number>();
    for (const item of page.items) {
      if (!item.properties?.length || (scope === "selected" && !selected.has(item.id))) continue;
      if (merge) {
        // 合并限定在同一页，同一形状、文字、外观和属性。位置与编号不参与。
        const key = JSON.stringify([
          item.kind,
          item.shape,
          item.stencil,
          item.connector_kind,
          item.href,
          item.path,
          item.detail_path,
          item.raw_text,
          item.width,
          item.height,
          item.rotation,
          item.flip_h,
          item.flip_v,
          item.fill,
          item.gradient,
          item.pattern,
          item.fill_opacity,
          item.stroke,
          item.stroke_opacity,
          item.stroke_width,
          item.dash,
          item.line_cap,
          item.compound,
          item.stroke_gradient,
          item.shadow,
          item.text_style,
          item.begin_arrow,
          item.end_arrow,
          item.properties,
        ]);
        const prev = groups.get(key);
        if (prev !== undefined) {
          entries[prev].count++;
          continue;
        }
        groups.set(key, entries.length);
      }
      entries.push({ page, item, count: 1 });
      item.properties.forEach((f) => fields.add(f.name));
    }
  }
  const headers = [label("pageName"), label(merge ? "count" : "id"), label("caption"), ...fields];
  const rows: PropertyRow[] = entries.map(({ page, item, count }) => {
    const values = new Map(item.properties?.map((f) => [f.name, format(f)]));
    return {
      page: page.index,
      item,
      cells: [
        page.name,
        String(merge ? count : (item.shape_number ?? item.id)),
        item.raw_text ?? "",
        ...Array.from(fields, (f) => values.get(f) ?? ""),
      ],
    };
  });
  return { headers, rows };
}

export function delimitedData(rows: string[][], separator: string) {
  const cell = (v: string) => {
    const text = /^\s*[=+\-@]/u.test(v) && !/^[-+]?\d+(\.\d+)?$/.test(v) ? "'" + v : v;
    return '"' + text.replaceAll('"', '""') + '"';
  };
  return new TextEncoder().encode(
    "\uFEFF" + rows.map((r) => r.map(cell).join(separator)).join("\r\n") + "\r\n",
  );
}

/** 条件编辑器只列可改样式的选中图形共有的属性，实际修改与判断由引擎处理。 */
export function ruleFields(items: RenderItem[], ids: string[]) {
  const selected = new Set(ids);
  const shapes = items.filter(item =>
    selected.has(item.id) && item.kind === "shape" && !item.locked && !item.protection?.style &&
    !(ids.length > 1 && (item.protection?.group_fill || item.protection?.group_style))
  );
  const names = new Set(shapes[0]?.properties?.map(f=>f.name));
  for (const item of shapes.slice(1)) {
    const fields = new Set(item.properties?.map(f=>f.name));
    for (const name of names) if (!fields.has(name)) names.delete(name);
    if (!names.size) break;
  }
  return {names:[...names], count: shapes.length, current: shapes.length===1 ? shapes[0].data_rule : undefined, hasRule:shapes.some(item=>item.data_rule)};
}
