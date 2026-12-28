import type { OutlineRow } from "@/lib/types/bindings/OutlineRow";

/**
 * 大纲面板的文本模式：把页面上的主题树写成缩进文本，每行一个主题、每深一级缩进两个空格
 * （引擎按同一规则解析，`engine::outline_text`）。
 */
export function outlineToText(
  rows: readonly OutlineRow[],
  label: (row: OutlineRow) => string,
): string {
  return rows.map((row) => "  ".repeat(row.depth) + label(row)).join("\n");
}

/**
 * 这几行是不是同一张按代码生成的思维导图：是的话返回那张图的来源元素 id（按它「更新这张图」），
 * 不是（手工搭的、来自别的图）就返回 `undefined`，只能插一张新的。
 */
export function outlineOwner(rows: readonly OutlineRow[]): string | undefined {
  const owner = rows[0]?.owner;
  return owner && rows.every((row) => row.owner === owner) ? owner : undefined;
}
