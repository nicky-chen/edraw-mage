import type { ShapeKind } from "./types/bindings/ShapeKind";
import type { SymbolGroup } from "./types/bindings/SymbolGroup";
import type { TemplateWorkspace } from "./types/bindings/TemplateWorkspace";

export function hasLanes(ws?: TemplateWorkspace | null) {
  return ws?.category === "flowchart" &&
    (["swimlane", "bpmn"].includes(ws.subcategory) || ws.template === "invoice");
}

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
  bpmn: ["bpmn_start", "bpmn_user", "bpmn_service", "bpmn_exclusive", "bpmn_parallel", "bpmn_intermediate", "bpmn_end", "container"],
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
    "org_position",
    "org_card",
    "org_portrait",
    "org_team",
    "rectangle",
    "rounded_rectangle",
    "container",
    "callout_rectangle",
  ],
  department: [
    "org_team",
    "org_position",
    "org_card",
    "org_portrait",
    "rounded_rectangle",
    "container",
    "flag",
    "note",
  ],
  project: [
    "org_card",
    "org_position",
    "org_team",
    "org_portrait",
    "flag",
    "container",
    "note",
    "callout_rounded",
  ],
  matrix: [
    "grid",
    "org_team",
    "org_position",
    "org_card",
    "org_portrait",
    "container",
    "title_block",
    "list_block",
  ],
  topology: [
    "cloud",
    "network_router",
    "network_switch",
    "firewall",
    "server_rack",
    "workstation",
    "wireless_ap",
    "cylinder",
  ],
  security: [
    "firewall",
    "shield",
    "network_router",
    "network_switch",
    "server_rack",
    "cloud",
    "workstation",
    "container",
  ],
  datacenter: [
    "server_rack",
    "cylinder",
    "network_switch",
    "network_router",
    "firewall",
    "load_balancer",
    "storage_array",
    "container",
  ],
  wireless: [
    "wireless_ap",
    "network_switch",
    "network_router",
    "cloud",
    "workstation",
    "firewall",
    "server_rack",
    "ellipse",
  ],
  system: [
    "container",
    "rectangle",
    "server_rack",
    "cloud",
    "cylinder",
    "network_router",
    "workstation",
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
  microservice: ["hexagon","api_gateway","message_queue","cache_service","cylinder","identity_service","container","load_balancer"],
  deployment: [
    "server_rack",
    "cloud",
    "workstation",
    "network_switch",
    "container",
    "cylinder",
    "firewall",
    "data",
  ],
  cloud: [
    "cloud",
    "server_rack",
    "cylinder",
    "firewall",
    "load_balancer",
    "identity_service",
    "cache_service",
    "message_queue",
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
const WORKSPACE_GROUP = "workspace";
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
  if (["architecture","network"].includes(ws.category)) preferred.push("equipment");
  if(ws.category==="architecture") preferred.push("cloud_services", "uml");
  if(ws.category==="org")preferred.push("organization");
  return ids.filter(
    (id) => preferred.includes(id) || id === "pack/my_library" || id.startsWith("pack/userlib_"),
  );
}

// 浮栏提供可直接接出的后继节点。框架、分隔线和标题不作为普通步骤参与连接。
const successors: Record<string, ShapeKind[]> = {
  basic: ["process", "decision", "terminator"],
  creative: ["chevron_right", "circle", "flag"],
  data: ["process", "data", "stored_data"],
  swimlane: ["process", "decision", "document"],
  bpmn: ["bpmn_user", "bpmn_exclusive", "bpmn_parallel"],
  event: ["circle", "decision", "delay"],
  idef: ["rectangle", "process", "data"],
  sdl: ["manual_input", "process", "display"],
  workflow: ["process", "predefined_process", "decision"],
  audit: ["document", "decision", "stored_data"],
  topology: ["network_switch", "network_router", "workstation"],
  security: ["network_switch", "firewall", "server_rack"],
  wireless: ["wireless_ap", "network_switch", "workstation"],
  datacenter: ["server_rack", "network_switch", "cylinder"],
  system: ["rectangle", "cylinder", "server_rack"],
  layered: ["rectangle", "list_block", "cylinder"],
  microservice: ["hexagon", "message_queue", "cylinder"],
  deployment: ["server_rack", "workstation", "network_switch"],
  cloud: ["cloud", "server_rack", "cylinder"],
  concept: ["ellipse", "rounded_rectangle"],
  fishbone: ["rectangle", "arrow_right"],
};

export function connectedShapes(ws: TemplateWorkspace, current?: ShapeKind|null) {
  if (ws.subcategory==="sdl" && current) {
    if (current==="manual_input"||current==="data") return ["process","decision","display"] as const;
    if (current==="process") return ["display","decision","manual_input"] as const;
    if (current==="display") return ["manual_input","terminator","process"] as const;
  }
  return successors[ws.subcategory] ?? [];
}

export function nextShape(ws?: TemplateWorkspace, current?: ShapeKind | null): ShapeKind {
  if (!ws) return "rounded_rectangle";
  switch (ws.category) {
    case "flowchart":
      return connectedShapes(ws,current)[0] ?? "process";
    case "org":
      return current?.startsWith("org_") ? current : "org_position";
    case "mindmap":
      return ws.subcategory === "bubble" ? "ellipse" : "rounded_rectangle";
    case "network":
      return current === "cloud"
        ? "network_router"
        : current === "network_router"
          ? "network_switch"
          : current === "network_switch"
            ? "workstation"
            : (current ?? "workstation");
    case "architecture":
      return connectedShapes(ws)[0] ?? "rectangle";
    case "common":
      return current ?? palettes[ws.subcategory]?.[0] ?? "rectangle";
    default:
      return "rectangle";
  }
}
