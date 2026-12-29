import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import { splitSymbolId } from "./symbolNames";

/** 换成的下一个形状：内置形状名 + 可选的符号包符号引用（`包/符号`）。 */
export interface ShapeChoice {
  shape: ShapeKind;
  stencil: string | null;
}

/**
 * Tab / Shift + Tab 换形状的轮换表：单个图形在自己的符号分类里换——内置形状按符号分类
 * （基本形状、流程图、箭头……），符号包符号按同一个包；到边界绕回。`symbols` 是符号目录
 * （分类 → 符号）。当前形状不在目录里、或分类里只有它一个时返回 `null`，按键不接管。
 */
export function cycleShape(
  item: { shape: ShapeKind | null; stencil: string | null },
  symbols: SymbolGroup[],
  backward = false,
): ShapeChoice | null {
  if (!item.shape) return null;
  const current = item.stencil ?? item.shape;
  const group = symbols.find((entry) => entry.symbols.some((symbol) => symbol.id === current));
  if (!group) return null;
  const index = group.symbols.findIndex((symbol) => symbol.id === current);
  if (index < 0 || group.symbols.length < 2) return null;
  const step = backward ? -1 : 1;
  const next = group.symbols[(index + step + group.symbols.length) % group.symbols.length];
  return next ? splitSymbolId(next.id) : null;
}
