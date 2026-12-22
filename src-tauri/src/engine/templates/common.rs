//! 常用图示模板：清单（待办、对比）、时间线、概念图、金字塔、漏斗、表格、鱼骨图、看板。

use super::dsl::*;
use crate::engine::diagram_parts::PartRole;
use crate::engine::model::new_id;
use crate::engine::model::ShapeKind::*;

/// 常用图示模板的配色：紫罗兰。
const THEME: &str = "violet";

/// 本周待办清单：两块面板分别列着今天与本周的事，下面是三档进度的数量。
pub(super) fn common_list() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        0.0,
        400.0,
        36.0,
        t("本周待办清单").size(18.0).bold().left(),
    );
    let panel = |title| {
        n(Rectangle, title)
            .sized(340.0, 250.0)
            .tint()
            .stroke(Paint::Accent)
            .left()
            .top()
            .bold()
    };
    b.put_at(panel("今天"), 0.0, 60.0);
    b.put_at(panel("本周"), 380.0, 60.0);
    let series = new_id();
    for (col, tasks) in [
        [
            "提交第三季度预算表",
            "评审需求文档 v2",
            "回访三家重点客户",
            "整理上线检查单",
            "确认会议室预订",
        ],
        [
            "完成供应商年度评估",
            "更新产品路线图",
            "组织新员工培训",
            "准备月度经营复盘",
            "确认下季度招聘计划",
        ],
    ]
    .iter()
    .enumerate()
    {
        for (row, task) in tasks.iter().enumerate() {
            let i = col * 5 + row;
            let x = col as f64 * 380. + 16.;
            let y = 98. + row as f64 * 40.;
            let mark = if i < 3 {
                "✓"
            } else if i < 8 {
                "…"
            } else {
                "○"
            };
            let check = b.put_at(
                n(RoundedRectangle, mark)
                    .sized(28., 28.)
                    .font(12.)
                    .paint(Paint::Soft),
                x,
                y,
            );
            b.part(check, &series, PartRole::Check, None);
            b.text(x + 40., y, 266., 28., t(task).left());
        }
    }
    let chip = |text, paint| n(RoundedRectangle, text).sized(160.0, 46.0).paint(paint);
    let totals = b.row(
        370.0,
        90.0,
        40.0,
        [
            chip("已完成 3 项", Paint::Soft),
            chip("进行中 5 项", Paint::Accent),
            chip("未开始 2 项", Paint::Soft),
        ],
    );
    for (node, role) in
        totals
            .into_iter()
            .zip([PartRole::Completed, PartRole::Doing, PartRole::Pending])
    {
        b.part(node, &series, role, None);
    }
    b
}

/// 供应商对比清单：左列是对比项，三家供应商并排，推荐的那家表头上贴着标签，表下是结论。
pub(super) fn common_compare() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        0.0,
        400.0,
        32.0,
        t("供应商对比清单").size(16.0).bold().left(),
    );
    const ROWS: [[&str; 4]; 6] = [
        ["报价", "98 万", "86 万", "92 万"],
        ["交货周期", "45 天", "60 天", "50 天"],
        ["质量体系", "ISO 9001", "ISO 9001", "待认证"],
        ["售后响应", "4 小时", "8 小时", "24 小时"],
        ["同类案例", "12 个", "26 个", "18 个"],
        ["预付比例", "30%", "50%", "50%"],
    ];
    let mut cells: Vec<TextSpec> = ["对比项", "甲公司", "乙公司", "丙公司"]
        .iter()
        .map(|head| t(head).bold())
        .collect();
    for row in &ROWS {
        cells.extend(row.iter().map(t));
    }
    const WIDTHS: [f64; 4] = [150.0; 4];
    const HEIGHTS: [f64; 7] = [36.0; 7];
    const TOP: f64 = 62.0;
    let table = b.table(0.0, TOP, &WIDTHS, &HEIGHTS, 1, &cells);
    // 「推荐」贴在乙公司那一列的表头上方
    b.beside(
        n(RoundedRectangle, "推荐")
            .sized(50.0, 20.0)
            .deep()
            .font(8.0),
        table[2],
        T,
        6.0,
    );
    b.put_at(
        n(
            Rectangle,
            "结论：报价与案例数乙公司占优，交期与售后甲公司占优；综合选乙公司，签约时把交期写进合同",
        )
        .sized(600.0, 52.0)
        .paint(Paint::Soft)
        .left(),
        0.0,
        TOP + 36.0 * 7.0 + 16.0,
    );
    b
}

/// 项目时间线：一条主线上六个里程碑，上下交替标注；上方是三个阶段的首尾相接的箭头条。
pub(super) fn common_timeline() -> Sketch {
    use crate::engine::timeline::TimelineRole;
    let series = crate::engine::model::new_id();
    let mut b = Sketch::landscape(THEME);
    let phase = |text, paint| n(ChevronRight, text).sized(240.0, 50.0).paint(paint);
    b.row(
        -160.0,
        30.0,
        0.0,
        [
            phase("规划", Paint::Soft),
            phase("交付", Paint::Accent),
            phase("运营", Paint::Soft),
        ],
    );
    b.line(30.0, 0.0, 740.0, 0.0, 3.0, Paint::Deep);
    b.timeline_field(&series, 0, 6, TimelineRole::Axis);
    const EVENTS: [(f64, &str, &str); 6] = [
        (60.0, "1 月", "立项启动"),
        (185.0, "3 月", "需求评审通过"),
        (315.0, "5 月", "开发完成"),
        (445.0, "7 月", "首轮公测"),
        (575.0, "9 月", "正式发布"),
        (705.0, "11 月", "年度复盘"),
    ];
    for (index, (x, date, name)) in EVENTS.iter().enumerate() {
        b.put(n(Circle, "").sized(20.0, 20.0).strong(), *x, 0.0);
        b.timeline_field(&series, index, EVENTS.len(), TimelineRole::Marker);
        // 标注在主线上下交替：日期加粗，下面是事件
        let (tick_y, date_y, name_y) = if index % 2 == 0 {
            (-12.0, -72.0, -50.0)
        } else {
            (12.0, 34.0, 56.0)
        };
        b.line(*x, tick_y, *x, tick_y * 1.6, 1.5, Paint::Accent);
        b.timeline_field(&series, index, EVENTS.len(), TimelineRole::Marker);
        b.text(x - 40.0, date_y, 80.0, 18.0, t(date).bold());
        b.timeline_field(&series, index, EVENTS.len(), TimelineRole::Date);
        b.text(x - 60.0, name_y, 120.0, 18.0, t(name));
        b.timeline_field(&series, index, EVENTS.len(), TimelineRole::Event);
    }
    b
}

/// 画布上的一个点（模板自己的坐标系）。
type Spot = (f64, f64);
/// 概念图的一条分支：概念、连线词语、概念的位置、两个例子的位置。
type Branch = (&'static str, &'static str, Spot, [Spot; 2]);

/// 人工智能概念图：中心概念向四周散出带连线词语的概念，每个概念再挂两个具体例子。
pub(super) fn common_concept() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let center = b.put(n(Ellipse, "人工智能").sized(150.0, 80.0).deep(), 0.0, 0.0);
    const BRANCHES: [Branch; 5] = [
        (
            "机器学习",
            "包含",
            (0.0, -190.0),
            [(-175.0, -190.0), (175.0, -190.0)],
        ),
        (
            "大数据",
            "依赖",
            (-260.0, 0.0),
            [(-260.0, -95.0), (-260.0, 95.0)],
        ),
        (
            "图像识别",
            "用于",
            (260.0, 0.0),
            [(260.0, -95.0), (260.0, 95.0)],
        ),
        (
            "自然语言处理",
            "分支",
            (-130.0, 190.0),
            [(-215.0, 274.0), (-64.0, 274.0)],
        ),
        (
            "智能机器人",
            "结合",
            (130.0, 190.0),
            [(64.0, 274.0), (215.0, 274.0)],
        ),
    ];
    const FACTS: [&str; 10] = [
        "监督学习",
        "无监督学习",
        "数据清洗",
        "数据标注",
        "人脸识别",
        "医疗影像",
        "文本理解",
        "语音识别",
        "传感与感知",
        "运动控制",
    ];
    for (index, (name, label, (x, y), facts)) in BRANCHES.iter().enumerate() {
        let concept = b.put(n(RoundedRectangle, *name).sized(130.0, 48.0).soft(), *x, *y);
        b.link(center, A, concept, A, l(label).straight());
        for (slot, (fx, fy)) in facts.iter().enumerate() {
            let fact = b.put(
                n(Rectangle, FACTS[index * 2 + slot])
                    .sized(100.0, 34.0)
                    .tint(),
                *fx,
                *fy,
            );
            b.link(concept, A, fact, A, l("").straight().plain());
        }
    }
    b
}

/// 需求层次金字塔：三层越往下越宽，右边是每一层的说明。
pub(super) fn common_pyramid() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    // 上层的底边 = 下层的顶边（梯形的顶边是底边的六成），三层刚好严丝合缝地叠成一座金字塔
    let top = b.put(
        n(Triangle, "自我实现").sized(170.0, 80.0).strong(),
        0.0,
        0.0,
    );
    let middle = b.put(
        n(Trapezoid, "尊重需求").sized(283.0, 72.0).accent(),
        0.0,
        76.0,
    );
    let base = b.put(
        n(Trapezoid, "生理 · 安全 · 社交")
            .sized(472.0, 72.0)
            .paint(Paint::Soft),
        0.0,
        148.0,
    );
    let series = new_id();
    for layer in [top, middle, base] {
        b.part(layer, &series, PartRole::Tier, None);
    }
    const NOTES: [&str; 3] = [
        "发挥潜能、追求成长与创造",
        "被认可、被尊重，有成就感",
        "吃饱穿暖、居所安稳、有归属",
    ];
    for (index, (layer, y)) in [(top, 40.0), (middle, 112.0), (base, 184.0)]
        .into_iter()
        .enumerate()
    {
        let note = b.text(330.0, y - 12.0, 190.0, 24.0, t(NOTES[index]).left());
        b.link(layer, A, note, A, l("").straight().plain());
    }
    b
}

/// 销售转化漏斗：四层越往下越窄，每层写着人数，右边是层与层之间的转化率。
pub(super) fn common_funnel() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    const STAGES: [(&str, f64, Paint); 4] = [
        ("访问 12000", 400.0, Paint::Accent),
        ("注册 4800", 240.0, Paint::Soft),
        ("下单 1440", 144.0, Paint::Tint),
        ("支付 864", 86.0, Paint::Deep),
    ];
    let series = new_id();
    for (index, (text, width, paint)) in STAGES.iter().enumerate() {
        let stage = b.put(
            n(Trapezoid, text)
                .sized(*width, 66.0)
                .flipped()
                .paint(*paint),
            0.0,
            index as f64 * 66.0,
        );
        b.part(stage, &series, PartRole::FunnelStage, None);
    }
    const RATES: [&str; 3] = ["转化率 40%", "转化率 30%", "转化率 60%"];
    for (index, rate) in RATES.iter().enumerate() {
        let y = index as f64 * 66.0 + 66.0;
        b.line(150.0 - index as f64 * 43.0, y, 280.0, y, 1.0, Paint::Accent);
        b.text(290.0, y - 9.0, 110.0, 18.0, t(rate).left());
    }
    b
}

/// 项目成员信息表：一行表头、六行成员。
pub(super) fn common_table() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        0.0,
        400.0,
        32.0,
        t("项目成员信息表").size(16.0).bold().left(),
    );
    const ROWS: [[&str; 5]; 6] = [
        ["陈 静", "项目经理", "项目管理部", "138-0000-0001", "32"],
        ["李明远", "前端负责人", "前端组", "138-0000-0002", "40"],
        ["王一舟", "后端工程师", "服务端组", "138-0000-0003", "36"],
        ["赵思涵", "测试工程师", "质量组", "138-0000-0004", "38"],
        ["周子墨", "产品设计师", "设计组", "138-0000-0005", "24"],
        ["孙若曦", "数据分析师", "数据组", "138-0000-0006", "20"],
    ];
    let mut cells: Vec<TextSpec> = ["姓名", "角色", "所在团队", "联系方式", "本周工时"]
        .iter()
        .map(|head| t(head).bold())
        .collect();
    for row in &ROWS {
        cells.extend(row.iter().map(t));
    }
    b.table(
        0.0,
        44.0,
        &[110.0, 130.0, 150.0, 190.0, 110.0],
        &[36.0, 34.0, 34.0, 34.0, 34.0, 34.0, 34.0],
        1,
        &cells,
    );
    b
}

/// 交期延误鱼骨图：主骨通向鱼头，上下各三根大骨，大骨上挂着原因。
pub(super) fn common_fishbone() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let spine = b.line(0.0, 0.0, 575.0, 0.0, 3.0, Paint::Deep);
    let fish = new_id();
    b.part(spine, &fish, PartRole::Spine, None);
    // 鱼头：块状箭头，文字写在箭身里
    let head = b.put(
        n(ArrowRight, "交期延误").sized(150.0, 78.0).deep().bold(),
        650.0,
        0.0,
    );
    b.part(head, &fish, PartRole::FishHead, None);
    // 大骨：(类别, [原因, 原因])；前三根在上、后三根在下
    const BONES: [(&str, [&str; 2]); 6] = [
        ("人员", ["人手不足", "技能不熟"]),
        ("设备", ["设备故障", "保养不及时"]),
        ("材料", ["来料延迟", "批次不合格"]),
        ("方法", ["工艺不合理", "排产太紧"]),
        ("环境", ["停电断水", "场地拥挤"]),
        ("测量", ["检验标准不一", "漏检"]),
    ];
    for (index, (category, causes)) in BONES.iter().enumerate() {
        let side = if index < 3 { -1.0 } else { 1.0 };
        let spine_x = 150.0 + (index % 3) as f64 * 160.0;
        // 大骨从脊柱斜向后上方（下方的那三根斜向后下方）
        let (foot_x, foot_y) = (spine_x - 70.0, side * 170.0);
        let series = new_id();
        let stem = b.line(spine_x, 0.0, foot_x, foot_y, 2.0, Paint::Deep);
        b.part(stem, &series, PartRole::Stem, None);
        let heading = b.put(
            n(Rectangle, category)
                .sized(90.0, 34.0)
                .paint(Paint::Soft)
                .bold(),
            foot_x,
            foot_y + side * 24.0,
        );
        b.part(heading, &series, PartRole::CauseGroup, None);
        // 原因：沿大骨挂两根短横线，文字写在横线靠鱼尾的一侧
        for (row, cause) in causes.iter().enumerate() {
            let ratio = if row == 0 { 0.78 } else { 0.42 };
            let (x, y) = (spine_x + (foot_x - spine_x) * ratio, foot_y * ratio);
            let twig = b.line(x, y, x - 34.0, y, 1.5, Paint::Accent);
            let group = new_id();
            b.part(twig, &series, PartRole::Twig, Some(group.clone()));
            b.text(x - 146.0, y - 9.0, 108.0, 18.0, t(cause).right());
            b.group_last(group);
        }
    }
    b
}

/// 任务看板：待办、进行中、已完成三列，每列三张带优先级标签的卡片。
pub(super) fn common_kanban() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    const COLUMNS: [(&str, [(&str, &str); 3]); 3] = [
        (
            "待办",
            [
                ("整理客户反馈", "P2"),
                ("更新帮助文档", "P3"),
                ("竞品功能对比", "P2"),
            ],
        ),
        (
            "进行中",
            [
                ("首页改版开发", "P1"),
                ("支付接口联调", "P1"),
                ("性能优化", "P2"),
            ],
        ),
        (
            "已完成",
            [
                ("登录流程重构", "P1"),
                ("搜索功能上线", "P2"),
                ("崩溃率治理", "P1"),
            ],
        ),
    ];
    let board = new_id();
    for (index, (title, cards)) in COLUMNS.iter().enumerate() {
        let x = index as f64 * 260.0;
        let column = b.put_at(
            n(Rectangle, title)
                .sized(230.0, 330.0)
                .paint(Paint::Tint)
                .stroke(Paint::Accent)
                .left()
                .top()
                .bold(),
            x,
            0.0,
        );
        b.part(column, &board, PartRole::Column, None);
        for (row, (card, priority)) in cards.iter().enumerate() {
            let top = 52.0 + row as f64 * 90.0;
            let pair = new_id();
            let task = b.put_at(
                n(Rectangle, card).sized(190.0, 66.0).left().top(),
                x + 20.0,
                top,
            );
            b.part(task, &board, PartRole::Card, Some(pair.clone()));
            let badge = b.put_at(
                n(RoundedRectangle, priority)
                    .sized(34.0, 16.0)
                    .paint(if *priority == "P1" {
                        Paint::Deep
                    } else {
                        Paint::Soft
                    })
                    .font(7.0),
                x + 28.0,
                top + 42.0,
            );
            b.part(badge, &board, PartRole::Priority, Some(pair));
        }
    }
    b
}
