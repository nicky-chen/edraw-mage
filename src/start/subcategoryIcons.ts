import type { IconName } from "@/components/icons/Icon";

/**
 * 首页模板目录的图标映射（纯数据）：一级分类、子分类的标识 → 图标名。
 *
 * 标识来自引擎的模板目录（`src-tauri/src/engine/templates/registry.rs`），子分类的标识全库唯一，
 * 精选推荐里引用的子分类与原分类里的标识相同时自然取到同一张图。每个子分类各有一张自绘的图，
 * 只有「全部」在每个分类里共用同一张四宫格。
 *
 * 这里的键必须覆盖目录里的全部分类与子分类（语言包 `start.category.*` / `start.sub.*` 的全部键），
 * 新增子分类要同步补一张图：漏了由 `subcategoryIcons.test.tsx` 拦下，界面上不会落到兜底图。
 * 图标本体在 `src/components/icons/templateIcons.tsx`，这里只有映射。
 */

/** 一级分类：横幅上白色圆底里的图标。 */
export const CATEGORY_ICONS: Record<string, IconName> = {
  featured: "catFeatured",
  flowchart: "catFlowchart",
  mindmap: "catMindmap",
  org: "catOrg",
  network: "catNetwork",
  architecture: "catArchitecture",
  common: "catCommon",
  chart: "catChart",
};

/** 目录里出现了没登记过的分类时用的图标。 */
const FALLBACK_CATEGORY_ICON: IconName = "catMore";

/** 分类的图标：登记过的分类用各自的，其余用通用图标。 */
export function categoryIcon(id: string): IconName {
  return CATEGORY_ICONS[id] ?? FALLBACK_CATEGORY_ICON;
}

/**
 * 子分类：分类卡片左侧的小插图，按标识取。
 * 精选推荐的子分类是各分类母题的另一种排法，右上角带一颗星。
 */
export const SUBCATEGORY_ICONS: Record<string, IconName> = {
  /** 每个分类的「全部」。 */
  all: "subAll",

  // 精选推荐（跨分类）
  basic_flow: "subFeaturedFlow",
  swimlane_flow: "subFeaturedSwimlane",
  org_chart: "subFeaturedOrg",
  mind_map: "subFeaturedMindmap",
  network_map: "subFeaturedNetwork",
  data_flow: "subFeaturedData",
  event_flow: "subFeaturedEvent",

  // 流程图
  basic: "subBasicFlow",
  creative: "subCreativeFlow",
  data: "subDataFlow",
  swimlane: "subSwimlane",
  bpmn: "subBpmn",
  event: "subEventFlow",
  idef: "subIdef",
  sdl: "subSdl",
  workflow: "subWorkflow",
  audit: "subAudit",

  // 思维导图
  classic: "subClassicMindmap",
  tree: "subTreeMindmap",
  bubble: "subBubble",
  logic: "subLogic",
  brace: "subBrace",

  // 组织结构图
  company: "subCompany",
  department: "subDepartment",
  matrix: "subMatrix",
  project: "subProject",

  // 网络图
  topology: "subTopology",
  security: "subSecurity",
  datacenter: "subDatacenter",
  wireless: "subWireless",

  // 架构图
  system: "subSystem",
  layered: "subLayered",
  microservice: "subMicroservice",
  deployment: "subDeployment",
  cloud: "subCloud",

  // 常用图示
  list: "subList",
  timeline: "subTimeline",
  concept: "subConcept",
  pyramid: "subPyramid",
  funnel: "subFunnel",
  fishbone: "subFishbone",
  kanban: "subKanban",

  // 图表
  bar: "subBar",
  pie: "subPie",
  line: "subLine",
  gantt: "subGantt",
  compare: "subCompare",
};

/** 目录里出现了没登记过的子分类时用的图标。 */
const FALLBACK_SUBCATEGORY_ICON: IconName = "subOther";

/** 子分类的图标：登记过的子分类用各自的，其余用兜底图。 */
export function subcategoryIcon(id: string): IconName {
  return SUBCATEGORY_ICONS[id] ?? FALLBACK_SUBCATEGORY_ICON;
}
