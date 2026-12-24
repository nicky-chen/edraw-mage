import categories from "./industryCategories.json";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

/** 「我的库」在符号目录里的分类标识：用户把画布上的图形存成符号的那个包（引擎里的 `my_library` 包）。 */
export const MY_LIBRARY_CATEGORY = "pack/my_library";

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

export function isNamedLibrary(group: Pick<SymbolGroup, "category">): boolean {
  return group.category.startsWith("pack/userlib_");
}

/** 这一组是不是「我的库」。 */
export function isMyLibrary(group: Pick<SymbolGroup, "category">): boolean {
  return group.category === MY_LIBRARY_CATEGORY;
}

const INDUSTRY = "pack/industry_";
const industryCategories = new Set(categories);

export function industryGroup(category: string) {
  if (!industryCategories.has(category)) return undefined;
  const pack = category.slice(INDUSTRY.length);
  if (pack === "bpmn" || pack === "eip" || pack === "lean_mapping") return "business";
  if (pack.startsWith("networks") || pack === "rack_general") return "connectivity";
  if (pack.startsWith("mockup_") || pack === "sitemap") return "wireframe";
  if (pack.startsWith("signs_")) return "signage";
  if (pack === "cabinets" || pack.startsWith("electrical_")) return "electrical";
  if (pack.startsWith("pid_")) return "pid";
  return "other";
}

export function industryLabel(category: string) {
  return "library.industry." + category.slice(INDUSTRY.length);
}

/** 分类的显示名：「我的库」按词条翻译，其余符号包用包名，内置分类按标识翻译。 */
export function categoryName(t: Translate, group: Pick<SymbolGroup, "category" | "name">): string {
  if (industryGroup(group.category)) return t(industryLabel(group.category));
  if (isMyLibrary(group)) return t("library.myLib");
  return group.name || t(`library.cat.${group.category}`);
}
