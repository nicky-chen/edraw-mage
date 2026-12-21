import type { ShapeKind } from "./types/bindings/ShapeKind";
import type { SymbolGroup } from "./types/bindings/SymbolGroup";
import type { TemplateWorkspace } from "./types/bindings/TemplateWorkspace";

// 仅引用目录中已有的形状。预览、点击、拖放都用原始符号，搜索仍只检索原始目录。
const palettes: Record<string, ShapeKind[]> = {
  basic: [
    "process",
    "decision",
    "terminator",
    "data",
    "document",
    "predefined_process",
    "connector",
    "stored_data",
  ],
  creative: [
    "chevron_right",
    "circle",
    "hexagon",
    "star5",
    "cloud",
    "flag",
    "arrow_right",
    "rounded_rectangle",
  ],
  data: [
    "data",
    "stored_data",
    "cylinder",
    "process",
    "document",
    "display",
    "manual_input",
    "multi_document",
  ],
  swimlane: [
    "container",
    "title_block",
    "process",
    "decision",
    "terminator",
    "document",
    "data",
    "connector",
  ],
  bpmn: ["circle", "process", "diamond", "document", "container", "data", "or", "merge"],
  event: ["circle", "decision", "process", "delay", "connector", "or", "merge", "terminator"],
  idef: [
    "rectangle",
    "arrow_right",
    "arrow_up",
    "arrow_down",
    "process",
    "data",
    "document",
    "title_block",
  ],
  sdl: [
    "terminator",
    "manual_input",
    "display",
    "process",
    "decision",
    "delay",
    "connector",
    "document",
  ],
  workflow: [
    "process",
    "predefined_process",
    "decision",
    "document",
    "manual_operation",
    "delay",
    "terminator",
    "multi_document",
  ],
  audit: [
    "document",
    "multi_document",
    "manual_input",
    "decision",
    "stored_data",
    "process",
    "delay",
    "terminator",
  ],
  classic: [
    "rounded_rectangle",
    "rectangle",
    "ellipse",
    "cloud",
    "callout_rounded",
    "star5",
    "flag",
    "note",
  ],
  tree: [
    "rectangle",
    "rounded_rectangle",
    "circle",
    "diamond",
    "flag",
    "note",
    "bracket_left",
    "bracket_right",
  ],
  bubble: ["circle", "ellipse", "cloud", "callout_ellipse", "sector", "drop", "star5", "flag"],
  logic: [
    "rounded_rectangle",
    "chevron_right",
    "rectangle",
    "diamond",
    "arrow_right",
    "flag",
    "note",
    "callout_rectangle",
  ],
  brace: [
    "brace_left",
    "brace_right",
    "bracket_left",
    "bracket_right",
    "rounded_rectangle",
    "rectangle",
    "note",
    "flag",
  ],
  company: [
    "rectangle",
    "rounded_rectangle",
    "title_block",
    "list_block",
    "card",
    "container",
    "circle",
    "callout_rectangle",
  ],
  department: [
    "rounded_rectangle",
    "rectangle",
    "list_block",
    "card",
    "title_block",
    "container",
    "flag",
    "note",
  ],
  project: [
    "card",
    "rectangle",
    "rounded_rectangle",
    "flag",
    "list_block",
    "container",
    "note",
    "callout_rounded",
  ],
  matrix: ["grid", "rectangle", "container", "title_block", "list_block", "card", "circle", "flag"],
  topology: [
    "cloud",
    "display",
    "cylinder",
    "hexagon",
    "rectangle",
    "circle",
    "shield",
    "container",
  ],
  security: [
    "shield",
    "cloud",
    "hexagon",
    "cylinder",
    "display",
    "rectangle",
    "container",
    "callout_rectangle",
  ],
  datacenter: [
    "cylinder",
    "list_block",
    "container",
    "display",
    "shield",
    "cloud",
    "hexagon",
    "rectangle",
  ],
  wireless: [
    "cloud",
    "circle",
    "display",
    "hexagon",
    "shield",
    "cylinder",
    "ellipse",
    "callout_wedge",
  ],
  system: [
    "container",
    "rectangle",
    "cylinder",
    "cloud",
    "predefined_process",
    "display",
    "data",
    "document",
  ],
  layered: [
    "container",
    "title_block",
    "list_block",
    "rectangle",
    "rounded_rectangle",
    "cylinder",
    "arrow_down",
    "arrow_up",
  ],
  microservice: [
    "hexagon",
    "rounded_rectangle",
    "cloud",
    "cylinder",
    "data",
    "shield",
    "container",
    "display",
  ],
  deployment: [
    "display",
    "cloud",
    "container",
    "cylinder",
    "list_block",
    "rectangle",
    "shield",
    "data",
  ],
  cloud: [
    "cloud",
    "cylinder",
    "container",
    "shield",
    "display",
    "hexagon",
    "rounded_rectangle",
    "data",
  ],
  list: ["list_block", "grid", "title_block", "card", "note", "square", "flag", "circle"],
  timeline: [
    "circle",
    "arrow_right",
    "chevron_right",
    "flag",
    "callout_wedge",
    "drop",
    "rectangle",
    "note",
  ],
  concept: [
    "ellipse",
    "rounded_rectangle",
    "cloud",
    "circle",
    "diamond",
    "arrow_right",
    "callout_ellipse",
    "note",
  ],
  pyramid: [
    "triangle",
    "trapezoid",
    "rectangle",
    "chevron_up",
    "arrow_up",
    "arrow_down",
    "flag",
    "callout_rectangle",
  ],
  funnel: [
    "triangle_down",
    "trapezoid",
    "rectangle",
    "chevron_down",
    "arrow_down",
    "flag",
    "data",
    "callout_rectangle",
  ],
  fishbone: [
    "arrow_right",
    "double_arrow",
    "arrow_up",
    "arrow_down",
    "rectangle",
    "rounded_rectangle",
    "flag",
    "note",
  ],
  kanban: ["container", "card", "note", "list_block", "grid", "title_block", "flag", "star5"],
  gantt: [
    "rectangle",
    "rounded_rectangle",
    "diamond",
    "flag",
    "grid",
    "list_block",
    "arrow_right",
    "delay",
  ],
};
export const WORKSPACE_GROUP = "workspace";
export function workspaceLibrary(
  catalog: SymbolGroup[],
  ws: TemplateWorkspace | undefined,
  t: (key: string) => string,
) {
  if (!ws) return catalog;
  const ids = palettes[ws.subcategory];
  if (!ids) return catalog;
  const byId = new Map(catalog.flatMap((g) => g.symbols).map((symbol) => [symbol.id, symbol]));
  const symbols = ids.flatMap((id) => byId.get(id) ?? []);
  return symbols.length
    ? [{ category: WORKSPACE_GROUP, name: t(`start.sub.${ws.subcategory}`), symbols }, ...catalog]
    : catalog;
}
export function defaultGroups(ws: TemplateWorkspace, ids: string[]) {
  const preferred = [WORKSPACE_GROUP, "basic"];
  if (ws.category === "flowchart") preferred.push("flowchart", "arrow", "pack/flowchart");
  if (ws.category === "mindmap") preferred.push("callout");
  if (["architecture", "org", "common"].includes(ws.category) || ws.subcategory === "gantt")
    preferred.push("frame");
  if (ws.category === "network") preferred.push("arrow");
  return ids.filter(
    (id) => preferred.includes(id) || id === "pack/my_library" || id.startsWith("pack/userlib_"),
  );
}

export function nextShape(ws?: TemplateWorkspace, current?: ShapeKind | null): ShapeKind {
  if (!ws) return "rounded_rectangle";
  switch (ws.category) {
    case "flowchart":
      return "process";
    case "org":
      return "rectangle";
    case "mindmap":
      return ws.subcategory === "bubble" ? "ellipse" : "rounded_rectangle";
    case "network":
      return current === "cloud" ? "display" : (current ?? "display");
    case "architecture":
      return ws.subcategory === "microservice" ? "hexagon" : "rectangle";
    case "common":
      return current ?? palettes[ws.subcategory]?.[0] ?? "rectangle";
    default:
      return "rectangle";
  }
}
