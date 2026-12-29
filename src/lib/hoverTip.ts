// 悬停卡片显示什么：图形自己设了提示就显示它；没设就把属性拼成「名 = 值」；两样都没有不出卡片。

import type { RenderItem } from "@/lib/types/bindings/RenderItem";

export interface HoverTip {
  /** 自定义提示；没有为 `null`。 */
  text: string | null;
  /** 属性的名与值（值为空的不列）。 */
  rows: [string, string][];
}

export function hoverTipOf(item: Pick<RenderItem, "tooltip" | "properties">): HoverTip | null {
  const text = item.tooltip?.trim() || null;
  const rows = (item.properties ?? [])
    .map((property) => [property.name, property.value.trim()] as [string, string])
    .filter(([, value]) => value);
  return text || rows.length ? { text, rows } : null;
}
