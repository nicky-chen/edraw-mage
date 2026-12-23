import type { TemplateWorkspace } from "./types/bindings/TemplateWorkspace";
import type { LayoutPlan } from "./types/bindings/LayoutPlan";

/** 预览初值和直接整理使用相同的图种规则。 */
export function recommendedLayout(ws?: TemplateWorkspace): LayoutPlan {
  return {
    mode:
      ws?.category === "architecture"
        ? "layered"
        : ws?.category === "network" || ws?.subcategory === "bubble"
          ? "circle"
          : ws?.category === "mindmap" && ws.subcategory !== "tree"
            ? "tree_right"
            : "tree_down",
    gap: 32,
  };
}
