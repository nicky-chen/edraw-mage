import type { RenderItem } from "./types/bindings/RenderItem";

// 选择和可见性来自场景。相同符号只显示首项的缩略图，不按尺寸重复分组。
export function groupStatistics(items: RenderItem[]) {
  return (["shapes", "lines", "texts"] as const).map((name) => {
    const matches = new Map<string, { item: RenderItem; n: number }>();
    let count = 0;
    for (const item of items) {
      const group = item.kind === "connector" ? "lines" : item.kind === "text" ? "texts" : "shapes";
      if (group !== name) continue;
      count++;
      const key = JSON.stringify([
        item.kind,
        item.stencil ?? item.shape ?? (item.kind === "shape" ? item.path : null),
        item.connector_kind,
        item.href,
      ]);
      const row = matches.get(key);
      if (row) row.n++;
      else matches.set(key, { item, n: 1 });
    }
    return { name, count, rows: [...matches.values()] };
  });
}
