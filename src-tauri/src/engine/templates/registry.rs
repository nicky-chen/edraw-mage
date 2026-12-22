//! 内置模板目录：分类 → 子分类 → 模板，以及全部模板的登记表。
//!
//! 标识都是界面上的 i18n 键：分类 `start.category.<id>`、子分类 `start.sub.<id>`、
//! 模板 `start.template.<id>`。所以子分类的标识在全库唯一（界面按扁平的键取名，重名会串），
//! 模板的标识当然也唯一——同一个模板可以同时挂在几个子分类下（精选引用各分类的模板）。
//! 顺序即界面上的展示顺序。
//!
//! 每个分类的第一项「全部」不在这里写：搭目录时自动加在最前面，内容是其余子分类的并集
//! （按子分类顺序、去重、保持首次出现的顺序，见上级模块的 `union_of`）。
//!
//! `name` 是中文基准文案。运行时界面按标识走 i18n，不用它；分类与子分类的名字只用来导出
//! 词条表（`EDRAW_TEMPLATE_CATALOG_EXPORT`，见 `tests`），模板名同时是新文档的默认标题。

use super::dsl::Sketch;

/// 一个内置模板。
pub(super) struct Template {
    pub(super) id: &'static str,
    /// 模板名：新文档的默认标题。界面上的展示名按 `start.template.<id>` 走 i18n，两者对应。
    pub(super) name: &'static str,
    /// 搭出内容；每次调用都是新的一份。
    pub(super) build: fn() -> Sketch,
}

/// 子分类：标识 + 模板标识。
pub(super) struct Sub {
    pub(super) id: &'static str,
    /// 中文名（词条表的基准文案）。
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) name: &'static str,
    pub(super) templates: &'static [&'static str],
}

/// 分类：标识 + 子分类。
pub(super) struct Category {
    pub(super) id: &'static str,
    /// 中文名（词条表的基准文案）。
    #[cfg_attr(not(test), allow(dead_code))]
    pub(super) name: &'static str,
    pub(super) subs: &'static [Sub],
}

/// 全部模板。顺序无关紧要（目录按 [`CATEGORIES`] 走），按分类归着放方便对照。
pub(super) const TEMPLATES: &[Template] = &[
    // ---- 流程图 ----
    Template {
        id: "order",
        name: "订单处理流程",
        build: super::flowchart::order,
    },
    Template {
        id: "leave",
        name: "请假审批流程",
        build: super::flowchart::leave,
    },
    Template {
        id: "signup",
        name: "用户注册流程",
        build: super::flowchart::signup,
    },
    Template {
        id: "weekly",
        name: "项目周报流程",
        build: super::flowchart::weekly,
    },
    Template {
        id: "release",
        name: "系统上线流程",
        build: super::flowchart::release,
    },
    Template {
        id: "support",
        name: "客户支持流程",
        build: super::flowchart::support,
    },
    Template {
        id: "ideation",
        name: "创意筛选流程",
        build: super::flowchart::ideation,
    },
    Template {
        id: "etl",
        name: "数据入库流程",
        build: super::flowchart::etl,
    },
    Template {
        id: "purchase",
        name: "采购申请泳道图",
        build: super::flowchart::purchase,
    },
    Template {
        id: "invoice",
        name: "开票流程",
        build: super::flowchart::invoice,
    },
    Template {
        id: "alarm",
        name: "设备告警事件流程",
        build: super::flowchart::alarm,
    },
    Template {
        id: "assemble",
        name: "装配工艺流程",
        build: super::flowchart::assemble,
    },
    Template {
        id: "vending",
        name: "自动售货机流程",
        build: super::flowchart::vending,
    },
    Template {
        id: "audit_finance",
        name: "财务审计流程",
        build: super::flowchart::audit_finance,
    },
    // ---- 思维导图 ----
    Template {
        id: "mind_plan",
        name: "年度计划思维导图",
        build: super::mindmap::mind_plan,
    },
    Template {
        id: "mind_tree",
        name: "产品功能树",
        build: super::mindmap::mind_tree,
    },
    Template {
        id: "mind_brainstorm",
        name: "头脑风暴气泡图",
        build: super::mindmap::mind_brainstorm,
    },
    Template {
        id: "mind_logic",
        name: "问题分析逻辑图",
        build: super::mindmap::mind_logic,
    },
    Template {
        id: "mind_brace",
        name: "企业信息化括号图",
        build: super::mindmap::mind_brace,
    },
    // ---- 组织结构图 ----
    Template {
        id: "org_company",
        name: "公司组织结构图",
        build: super::org::org_company,
    },
    Template {
        id: "org_dept",
        name: "部门组织结构图",
        build: super::org::org_dept,
    },
    Template {
        id: "org_matrix",
        name: "矩阵式组织结构图",
        build: super::org::org_matrix,
    },
    Template {
        id: "org_project",
        name: "项目型组织结构图",
        build: super::org::org_project,
    },
    // ---- 网络图 ----
    Template {
        id: "net_topology",
        name: "办公网络拓扑图",
        build: super::network::net_topology,
    },
    Template {
        id: "net_security",
        name: "网络安全区域图",
        build: super::network::net_security,
    },
    Template {
        id: "net_datacenter",
        name: "数据中心网络图",
        build: super::network::net_datacenter,
    },
    Template {
        id: "net_wireless",
        name: "无线网络覆盖图",
        build: super::network::net_wireless,
    },
    // ---- 架构图 ----
    Template {
        id: "arch_system",
        name: "电商系统架构图",
        build: super::architecture::arch_system,
    },
    Template {
        id: "arch_layered",
        name: "分层架构图",
        build: super::architecture::arch_layered,
    },
    Template {
        id: "arch_microservice",
        name: "微服务架构图",
        build: super::architecture::arch_microservice,
    },
    Template {
        id: "arch_deploy",
        name: "部署架构图",
        build: super::architecture::arch_deploy,
    },
    Template {
        id: "arch_cloud",
        name: "云上架构图",
        build: super::architecture::arch_cloud,
    },
    // ---- 常用图示 ----
    Template {
        id: "common_list",
        name: "本周待办清单",
        build: super::common::common_list,
    },
    Template {
        id: "common_compare",
        name: "供应商对比清单",
        build: super::common::common_compare,
    },
    Template {
        id: "common_timeline",
        name: "项目时间线",
        build: super::common::common_timeline,
    },
    Template {
        id: super::timeline::IDS[0],
        name: "箭头时间线",
        build: || super::timeline::timeline(0),
    },
    Template {
        id: super::timeline::IDS[1],
        name: "分段时间线",
        build: || super::timeline::timeline(1),
    },
    Template {
        id: super::timeline::IDS[2],
        name: "水平节点时间线",
        build: || super::timeline::timeline(2),
    },
    Template {
        id: super::timeline::IDS[3],
        name: "水平标注时间线",
        build: || super::timeline::timeline(3),
    },
    Template {
        id: super::timeline::IDS[4],
        name: "水平图标时间线",
        build: || super::timeline::timeline(4),
    },
    Template {
        id: super::timeline::IDS[5],
        name: "水平图片时间线",
        build: || super::timeline::timeline(5),
    },
    Template {
        id: super::timeline::IDS[6],
        name: "日期区间时间线",
        build: || super::timeline::timeline(6),
    },
    Template {
        id: super::timeline::IDS[7],
        name: "垂直节点时间线",
        build: || super::timeline::timeline(7),
    },
    Template {
        id: super::timeline::IDS[8],
        name: "垂直标注时间线",
        build: || super::timeline::timeline(8),
    },
    Template {
        id: super::timeline::IDS[9],
        name: "垂直图标时间线",
        build: || super::timeline::timeline(9),
    },
    Template {
        id: super::timeline::IDS[10],
        name: "垂直图片时间线",
        build: || super::timeline::timeline(10),
    },
    Template {
        id: "common_concept",
        name: "人工智能概念图",
        build: super::common::common_concept,
    },
    Template {
        id: "common_pyramid",
        name: "需求层次金字塔",
        build: super::common::common_pyramid,
    },
    Template {
        id: "common_funnel",
        name: "销售转化漏斗",
        build: super::common::common_funnel,
    },
    Template {
        id: "common_table",
        name: "项目成员信息表",
        build: super::common::common_table,
    },
    Template {
        id: "common_fishbone",
        name: "交期延误鱼骨图",
        build: super::common::common_fishbone,
    },
    Template {
        id: "common_kanban",
        name: "任务看板",
        build: super::common::common_kanban,
    },
    // ---- 图表 ----
    Template {
        id: "chart_bar",
        name: "月度销量柱状图",
        build: super::chart::chart_bar,
    },
    Template {
        id: "chart_pie",
        name: "年度预算占比饼图",
        build: super::chart::chart_pie,
    },
    Template {
        id: "chart_line",
        name: "网站访问量趋势图",
        build: super::chart::chart_line,
    },
    Template {
        id: "chart_gantt",
        name: "项目进度甘特图",
        build: super::chart::chart_gantt,
    },
    Template {
        id: "chart_compare",
        name: "产品销量对比图",
        build: super::chart::chart_compare,
    },
];

/// 目录：分类 → 子分类 → 模板标识。「全部」不写，搭目录时自动加在每个分类的最前面。
pub(super) const CATEGORIES: &[Category] = &[
    // 精选推荐：跨分类的集合，每个子分类引用各分类里已有的模板
    Category {
        id: "featured",
        name: "精选推荐",
        subs: &[
            Sub {
                id: "basic_flow",
                name: "基本流程图",
                templates: &["weekly", "order", "release", "leave", "support"],
            },
            Sub {
                id: "swimlane_flow",
                name: "泳道图",
                templates: &["purchase", "invoice"],
            },
            Sub {
                id: "org_chart",
                name: "组织结构图",
                templates: &["org_company", "org_dept", "org_matrix"],
            },
            Sub {
                id: "mind_map",
                name: "思维导图",
                templates: &["mind_plan", "mind_brainstorm", "mind_tree"],
            },
            Sub {
                id: "network_map",
                name: "网络图",
                templates: &["net_topology", "net_security"],
            },
            Sub {
                id: "data_flow",
                name: "数据流程图",
                templates: &["etl", "signup"],
            },
            Sub {
                id: "event_flow",
                name: "事件流程图",
                templates: &["alarm", "vending"],
            },
        ],
    },
    Category {
        id: "flowchart",
        name: "流程图",
        subs: &[
            Sub {
                id: "basic",
                name: "基本流程图",
                templates: &["order", "leave", "signup"],
            },
            Sub {
                id: "creative",
                name: "创意流程图",
                templates: &["ideation"],
            },
            Sub {
                id: "data",
                name: "数据流程图",
                templates: &["etl"],
            },
            Sub {
                id: "swimlane",
                name: "泳道图",
                templates: &["purchase"],
            },
            Sub {
                id: "bpmn",
                name: "BPMN流程图",
                templates: &["invoice"],
            },
            Sub {
                id: "event",
                name: "事件流程图",
                templates: &["alarm"],
            },
            Sub {
                id: "idef",
                name: "IDEF图",
                templates: &["assemble"],
            },
            Sub {
                id: "sdl",
                name: "SDL图",
                templates: &["vending"],
            },
            Sub {
                id: "workflow",
                name: "工作流程图",
                templates: &["weekly", "release", "support"],
            },
            Sub {
                id: "audit",
                name: "审计流程图",
                templates: &["audit_finance"],
            },
        ],
    },
    Category {
        id: "mindmap",
        name: "思维导图",
        subs: &[
            Sub {
                id: "classic",
                name: "经典思维导图",
                templates: &["mind_plan"],
            },
            Sub {
                id: "tree",
                name: "树形思维导图",
                templates: &["mind_tree"],
            },
            Sub {
                id: "bubble",
                name: "气泡图",
                templates: &["mind_brainstorm"],
            },
            Sub {
                id: "logic",
                name: "逻辑图",
                templates: &["mind_logic"],
            },
            Sub {
                id: "brace",
                name: "括号图",
                templates: &["mind_brace"],
            },
        ],
    },
    Category {
        id: "org",
        name: "组织结构图",
        subs: &[
            Sub {
                id: "company",
                name: "公司组织结构图",
                templates: &["org_company"],
            },
            Sub {
                id: "department",
                name: "部门组织结构图",
                templates: &["org_dept"],
            },
            Sub {
                id: "matrix",
                name: "矩阵式组织结构图",
                templates: &["org_matrix"],
            },
            Sub {
                id: "project",
                name: "项目型组织结构图",
                templates: &["org_project"],
            },
        ],
    },
    Category {
        id: "network",
        name: "网络图",
        subs: &[
            Sub {
                id: "topology",
                name: "网络拓扑图",
                templates: &["net_topology"],
            },
            Sub {
                id: "security",
                name: "网络安全图",
                templates: &["net_security"],
            },
            Sub {
                id: "datacenter",
                name: "数据中心网络图",
                templates: &["net_datacenter"],
            },
            Sub {
                id: "wireless",
                name: "无线网络图",
                templates: &["net_wireless"],
            },
        ],
    },
    Category {
        id: "architecture",
        name: "架构图",
        subs: &[
            Sub {
                id: "system",
                name: "系统架构图",
                templates: &["arch_system"],
            },
            Sub {
                id: "layered",
                name: "分层架构图",
                templates: &["arch_layered"],
            },
            Sub {
                id: "microservice",
                name: "微服务架构图",
                templates: &["arch_microservice"],
            },
            Sub {
                id: "deployment",
                name: "部署架构图",
                templates: &["arch_deploy"],
            },
            Sub {
                id: "cloud",
                name: "云架构图",
                templates: &["arch_cloud"],
            },
        ],
    },
    Category {
        id: "common",
        name: "常用图示",
        subs: &[
            Sub {
                id: "list",
                name: "清单与表格",
                templates: &["common_list", "common_compare", "common_table"],
            },
            Sub {
                id: "timeline",
                name: "时间线",
                templates: &[
                    "common_timeline",
                    "timeline_h_arrow",
                    "timeline_h_step",
                    "timeline_h_dot",
                    "timeline_h_pin",
                    "timeline_h_icon",
                    "timeline_h_photo",
                    "timeline_h_range",
                    "timeline_v_dot",
                    "timeline_v_pin",
                    "timeline_v_icon",
                    "timeline_v_photo",
                ],
            },
            Sub {
                id: "concept",
                name: "概念图",
                templates: &["common_concept"],
            },
            Sub {
                id: "pyramid",
                name: "金字塔图",
                templates: &["common_pyramid"],
            },
            Sub {
                id: "funnel",
                name: "漏斗图",
                templates: &["common_funnel"],
            },
            Sub {
                id: "fishbone",
                name: "鱼骨图",
                templates: &["common_fishbone"],
            },
            Sub {
                id: "kanban",
                name: "看板",
                templates: &["common_kanban"],
            },
        ],
    },
    Category {
        id: "chart",
        name: "图表",
        subs: &[
            Sub {
                id: "bar",
                name: "柱状图",
                templates: &["chart_bar"],
            },
            Sub {
                id: "pie",
                name: "饼图",
                templates: &["chart_pie"],
            },
            Sub {
                id: "line",
                name: "折线图",
                templates: &["chart_line"],
            },
            Sub {
                id: "gantt",
                name: "甘特图",
                templates: &["chart_gantt"],
            },
            Sub {
                id: "compare",
                name: "对比图",
                templates: &["chart_compare"],
            },
        ],
    },
];

/// 按 id 找模板。
pub(super) fn find(id: &str) -> Option<&'static Template> {
    TEMPLATES.iter().find(|template| template.id == id)
}
