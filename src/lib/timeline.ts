import type { TemplateCategory } from "./types/bindings/TemplateCategory";

/** 只取插入面板支持的横纵向样式，跳过同分类的整页示例。 */
export function timelineTemplates(categories: TemplateCategory[]) {
  const group = categories
    .find((c) => c.id === "common")
    ?.subcategories.find((s) => s.id === "timeline");
  return group?.templates.filter((item) => /^timeline_[hv]_/.test(item.id)) ?? [];
}
