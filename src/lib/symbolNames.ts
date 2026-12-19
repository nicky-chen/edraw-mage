import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

/** 翻译函数的最小形态（i18next 的 `t` 直接可用）。 */
type Translate = (key: string) => string;

/** 符号目录里的标识 → 插入 / 替换用的两个字段：`包/符号` 是符号包里的符号（替身按矩形），其余是内置形状。 */
export function splitSymbolId(id: string): { shape: ShapeKind; stencil: string | null } {
  return id.includes("/")
    ? { shape: "rectangle", stencil: id }
    : { shape: id as ShapeKind, stencil: null };
}

/** 符号的显示名：符号包里的符号用包里写的名字，内置符号按标识翻译。 */
export function symbolName(t: Translate, symbol: Pick<SymbolSummary, "id" | "name">): string {
  return symbol.name || t(`shape.${symbol.id}`);
}

/** 分类的显示名：符号包用包名，内置分类按标识翻译。 */
export function categoryName(t: Translate, group: Pick<SymbolGroup, "category" | "name">): string {
  return group.name || t(`library.cat.${group.category}`);
}
