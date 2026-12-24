import maps from "@/lib/mapCatalog.json";
import type { MapDraft } from "@/lib/types/bindings/MapDraft";

export const regions = maps.filter((m) => m.kind === "province");
export type MapRows = Record<string, string>;
const aliases = new Map<string, string>();
for (const region of regions) {
  for (const key of [region.id, ...region.names]) {
    const alias = key.toLowerCase();
    aliases.set(alias, region.id);
    aliases.set(
      alias.replace(
        /(省|市|特别行政区|特別行政區|壮族自治区|壯族自治區|回族自治区|回族自治區|维吾尔自治区|維吾爾自治區|自治区|自治區)$/u,
        "",
      ),
      region.id,
    );
  }
}

export function mapValues(rows: MapRows): MapDraft["values"] | null {
  const pairs: MapDraft["values"] = [];
  for (const [key, raw] of Object.entries(rows)) {
    const text = raw.trim();
    if (!text) continue;
    const value = Number(text);
    if (
      !/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(text) ||
      !Number.isFinite(value) ||
      Math.abs(value) > 1e100
    )
      return null;
    pairs.push([key, value]);
  }
  return pairs.length ? pairs : null;
}

export function parseMapRows(table: string[][]): MapRows | null {
  const rows: MapRows = {};
  for (const [index, row] of table.entries()) {
    if (row.every((cell) => !cell.trim())) continue;
    if (row.length > 2) return null;
    const key = row[0].trim().toLowerCase();
    if (!index && ["地区", "地區", "region", "code", "省份"].includes(key)) continue;
    const id = aliases.get(key.replace("-", "_"));
    if (!id || Object.hasOwn(rows, id)) return null;
    // CSV 导出会在带正负号的科学记数法前加单引号。仅还原合法数字。
    const raw = row[1]?.trim() ?? "";
    const escaped = raw.startsWith("'") ? raw.slice(1).trim() : "";
    rows[id] = /^[+-]/.test(escaped) && mapValues({ [id]: escaped }) ? escaped : raw;
  }
  return mapValues(rows) ? rows : null;
}
