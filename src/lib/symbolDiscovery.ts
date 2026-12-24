import { industryGroup, industryLabel } from "./symbolNames";
import { preferences } from "@/preferences";
import { createRecentList } from "./recentList";
import type { SymbolGroup } from "./types/bindings/SymbolGroup";
import type { SymbolSummary } from "./types/bindings/SymbolSummary";

const aliases: Record<string, string[]> = {
  decision: ["判定", "条件", "條件", "分支", "branch"],
  process: ["步骤", "步驟", "处理", "處理", "step"],
  terminator: ["开始", "開始", "结束", "結束", "start", "end"],
  cylinder: ["数据库", "資料庫", "数据库表", "database", "db", "sql"],
  wireless_ap: ["ap", "wifi", "无线", "無線", "接入点", "存取點"],
  network_router: ["路由", "router"],
  network_switch: ["交换", "交換", "switch"],
  server_rack: ["服务器", "伺服器", "机柜", "機櫃", "server"],
  firewall: ["fw"],
  cloud: ["云服务", "雲端", "cloud service"],
  bpmn_start: ["start event", "启动事件", "啟動事件"],
  bpmn_end: ["end event", "终止事件", "終止事件"],
  bpmn_intermediate: ["intermediate event", "中间捕获", "中間捕獲"],
  bpmn_user: ["user task", "人工任务", "人工任務"],
  bpmn_service: ["service task", "自动任务", "自動任務"],
  bpmn_exclusive: ["xor", "排他", "互斥"],
  bpmn_parallel: ["and", "并行", "平行"],
  load_balancer: ["lb", "slb", "elb"],
  message_queue: ["mq"],
  api_gateway: ["api", "gateway", "网关", "閘道"],
  identity_service: ["iam", "sso", "身份", "身分"],
  cache_service: ["redis", "缓存", "快取"],
  storage_array: ["san", "nas"],
  vpn_gateway: ["vpn", "虚拟专用网络", "虚拟专网", "虛擬私人網路"],
  dns_server: ["dns", "域名解析", "網域名稱解析"],
  intrusion_sensor: ["ids", "ips", "入侵防御", "入侵防禦"],
  optical_terminal: ["ont", "onu", "光纤", "光纖", "光猫"],
  radio_tower: ["bts", "5g", "天线", "天線", "基站"],
  edge_node: ["边缘计算", "邊緣運算", "edge computing"],
  cloud_vm: ["vm", "ecs", "虚拟机", "虛擬機", "云服务器", "雲端伺服器"],
  object_storage: ["oss", "s3", "blob", "对象桶", "物件儲存桶"],
  cloud_function: ["faas", "serverless", "无服务器", "無伺服器"],
  container_cluster: ["k8s", "kubernetes", "容器编排", "容器編排"],
  content_delivery: ["cdn", "内容分发", "內容分發"],
  managed_database: ["rds", "db", "sql", "托管数据库", "雲端資料庫"],
  uml_actor: ["角色", "参与者", "參與者"],
  uml_use_case: ["用例图", "使用案例圖", "use case"],
  uml_component: ["构件", "元件圖", "组件图"],
  uml_package: ["包图", "套件圖"],
  uml_node: ["部署图", "部署圖"],
  logic_and: ["数字电路", "數位電路", "logic", "AND"],
  logic_nand: ["数字电路", "數位電路", "logic", "NAND"],
  logic_or: ["数字电路", "數位電路", "logic", "OR"],
  logic_nor: ["数字电路", "數位電路", "logic", "NOR"],
  logic_xor: ["数字电路", "數位電路", "logic", "XOR"],
  logic_xnor: ["数字电路", "數位電路", "logic", "XNOR"],
  logic_buffer: ["数字电路", "數位電路", "logic", "Buffer"],
  logic_not: ["数字电路", "數位電路", "logic", "Inverter", "NOT"],
  logic_mux: ["数字电路", "數位電路", "logic", "Multiplexer", "MUX"],
  logic_demux: ["数字电路", "數位電路", "logic", "Demultiplexer", "DEMUX"],
  logic_dff: ["数字电路", "數位電路", "logic", "D", "DFF"],
  logic_adder: ["数字电路", "數位電路", "logic", "Full"],
  er_entity: ["ER", "ERD", "数据库", "資料庫", "Entity"],
  er_weak_entity: ["ER", "ERD", "数据库", "資料庫", "Weak"],
  er_relationship: ["ER", "ERD", "数据库", "資料庫", "Relationship"],
  er_identifying: ["ER", "ERD", "数据库", "資料庫", "Identifying"],
  er_attribute: ["ER", "ERD", "数据库", "資料庫", "Attribute"],
  er_key: ["ER", "ERD", "数据库", "資料庫", "Key", "PK"],
  er_multivalued: ["ER", "ERD", "数据库", "資料庫", "Multivalued"],
  er_table: ["ER", "ERD", "数据库", "資料庫", "Database"],
  uml_state: ["状态机", "狀態機", "state machine"],
};
const normalized = (s: string) =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\s_-]/g, "");
const acronyms = new Set([
  "ap",
  "er",
  "fk",
  "pk",
  "db",
  "lb",
  "fw",
  "mq",
  "iam",
  "sso",
  "uml",
  "erd",
  "xor", "and", "or", "not", "nor", "nand", "mux", "dff",
  "api",
  "slb",
  "elb",
  "sql",
  "san",
  "nas",
  "ids", "ips", "ont", "onu", "vm", "ecs", "oss", "cdn", "dns", "vpn", "rds", "bts", "s3", "k8s",
]);
/** 缩写按完整词匹配，保留 AP-1 等设备编号，避免命中 Trapezoid 或 API。 */
export function matchesSymbolLabel(label: string, query: string) {
  const term = normalized(query);
  if (!term) return false;
  return acronyms.has(term)
    ? normalized(label) === term ||
        label
          .normalize("NFKC")
          .toLowerCase()
          .split(/[^a-z]+/)
          .includes(term)
    : normalized(label).includes(term);
}
export function searchSymbols(
  groups: SymbolGroup[],
  query: string,
  labels: (s: SymbolSummary) => string[],
  recommended: string[],
  translations?: (key: string) => string[],
) {
  const term = normalized(query);
  const primary = new Set(recommended);
  const seen = new Set<string>();
  const found = groups.map((group) => {
    // 行业符号保留上游名称和编号，分类词条同时覆盖三种界面语言。
    const family = industryGroup(group.category);
    const categoryMatch = family && translations &&
      [industryLabel(group.category), "library.industry." + family].some((key) =>
        translations(key).some((label) => matchesSymbolLabel(label, term)),
      );
    const symbols = group.symbols
      .flatMap((symbol) => {
        if (seen.has(symbol.id)) return [];
        const words = [...labels(symbol), symbol.id, ...(aliases[symbol.id] ?? [])];
        if (!categoryMatch && !words.some((word) => matchesSymbolLabel(word, term))) return [];
        seen.add(symbol.id);
        const rank =
          (words.some((word) => normalized(word) === term) ? 0 : 2) +
          (primary.has(symbol.id) ? 0 : 1);
        return [{ symbol, rank }];
      })
      .sort((a, b) => a.rank - b.rank);
    return {
      group: { ...group, symbols: symbols.map((v) => v.symbol) },
      rank: symbols[0]?.rank ?? 4,
    };
  });
  return found
    .filter((x) => x.group.symbols.length)
    .sort((a, b) => a.rank - b.rank)
    .map((x) => x.group);
}
const labelPreference = "editor.symbolLabels";
export function showSymbolLabels() {
  return preferences.getItem(labelPreference) === "true";
}
export function saveSymbolLabels(visible: boolean) {
  preferences.setItem(labelPreference, String(visible));
}

const listeners = new Set<() => void>();
const recent = createRecentList("editor.recentSymbols", 8);
const key = "editor.pinnedSymbols";
const pins = createRecentList(key, Number.MAX_SAFE_INTEGER);
export function symbolLists() {
  return { pinned: pins.read(), recent: recent.read() };
}
export function observeSymbolLists(update: () => void) {
  listeners.add(update);
  return () => {
    listeners.delete(update);
  };
}
export function rememberSymbol(id: string) {
  recent.push(id);
  listeners.forEach((fn) => fn());
}
export function saveSymbolPins(ids: string[]) {
  preferences.setItem(key, JSON.stringify([...new Set(ids)]));
  listeners.forEach((fn) => fn());
}
export function toggleSymbolPin(id: string) {
  const current = pins.read();
  saveSymbolPins(current.includes(id) ? current.filter((k) => k !== id) : [id, ...current]);
}
export function templateCapability(id: string) {
  if (id === "common_pyramid") return "tier";
  if (id === "common_kanban") return "board";
  if (id.startsWith("timeline_") || id === "common_timeline") return "events";
  if (id === "common_table" || id === "common_compare") return "table";
  if (id === "chart_gantt") return "task";
  if (id.startsWith("chart_")) return "chart";
  if (id.startsWith("mind_")) return "tree";
  if (id.startsWith("org_")) return "org";
  if (id === "invoice" || id === "purchase") return "swim";
  return "basic";
}
export function symbolCapability(id: string, category: string) {
  if (id === "decision" || id === "bpmn_exclusive" || id === "bpmn_parallel") return "branch";
  if (id === "bpmn_start" || id === "bpmn_end" || id === "bpmn_intermediate") return "eventSymbol";
  if (id === "bpmn_user" || id === "bpmn_service") return "taskSymbol";
  if (id === "server_rack") return "rackSymbol";
  if (category === "equipment" || category === "cloud_services") return "device";
  if (id === "org_card" || id === "org_portrait") return "card";
  return "standard";
}

/** 与模板分类的可见性分开存放，常开库也能出现在之前关闭过它的其他工作区。 */
export const alwaysOpenLibraries = createRecentList("editor.alwaysOpenLibraries", Number.MAX_SAFE_INTEGER);
const orderKey = "editor.libraryOrder";
export const libraryOrder = createRecentList(orderKey, Number.MAX_SAFE_INTEGER);
export function moveLibrary(all: string[], from: string, target: string) {
  const next = [...all];
  const i = next.indexOf(from), j = next.indexOf(target);
  if (i < 0 || j < 0) return all;
  [next[i], next[j]] = [next[j], next[i]];
  preferences.setItem(orderKey, JSON.stringify(next));
  return next;
}
