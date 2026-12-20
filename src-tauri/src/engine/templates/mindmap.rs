//! 思维导图模板：经典（中心向两侧发散）、树状、气泡、逻辑图、括号图。
//!
//! 思维导图的分支线不带箭头；末梢主题只写文字、不画框。

use super::dsl::*;
use crate::engine::model::ShapeKind::*;

/// 思维导图模板的配色：清新绿。
const THEME: &str = "fresh";

/// 主干（一级分支）与末梢主题的间距。
const GAP: Spacing = Spacing {
    cross: 8.0,
    depth: 36.0,
};

/// 思维导图的分支线：曲线、不带箭头。
fn twig() -> LineSpec {
    l("").curve().plain()
}

/// 末梢主题：只有文字。
fn topic(text: &'static str) -> NodeSpec {
    n(Rectangle, text).sized(84.0, 30.0).hollow().unstroked()
}

/// 主干节点。
fn bough(text: &'static str) -> NodeSpec {
    n(RoundedRectangle, text).sized(96.0, 36.0).soft()
}

/// 年度计划思维导图：中心主题居中，主干向左右两侧发散。
pub(super) fn mind_plan() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let center = b.put(
        n(RoundedRectangle, "年度经营计划")
            .sized(130.0, 52.0)
            .strong(),
        0.0,
        0.0,
    );
    b.tree_from(
        center,
        Dir::Right,
        [
            branch(
                bough("市场拓展"),
                [
                    leaf(topic("新客户 200 家")),
                    leaf(topic("老客户复购")),
                    leaf(topic("渠道合作")),
                ],
            ),
            branch(
                bough("产品迭代"),
                [
                    leaf(topic("新版上线")),
                    leaf(topic("体验优化")),
                    leaf(topic("缺陷清零")),
                ],
            ),
            branch(
                bough("团队建设"),
                [
                    leaf(topic("招聘 15 人")),
                    leaf(topic("培训体系")),
                    leaf(topic("绩效激励")),
                ],
            ),
            branch(
                bough("降本增效"),
                [
                    leaf(topic("流程自动化")),
                    leaf(topic("预算管控")),
                    leaf(topic("库存周转")),
                ],
            ),
        ],
        GAP,
        twig(),
    );
    b.tree_from(
        center,
        Dir::Left,
        [
            branch(
                bough("经营目标"),
                [leaf(topic("营收增长 30%")), leaf(topic("毛利率 45%"))],
            ),
            branch(
                bough("风险控制"),
                [leaf(topic("合规审计")), leaf(topic("资金安全"))],
            ),
            branch(
                bough("企业文化"),
                [leaf(topic("价值观落地")), leaf(topic("员工关怀"))],
            ),
        ],
        GAP,
        twig(),
    );
    b
}

/// 产品功能树（树状思维导图）：自上而下的三层树。
pub(super) fn mind_tree() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let root = b.put(
        n(RoundedRectangle, "产品功能树")
            .sized(120.0, 44.0)
            .strong(),
        0.0,
        0.0,
    );
    b.tree_from(
        root,
        Dir::Down,
        [
            branch(
                bough("账号体系"),
                [
                    leaf(n(Rectangle, "注册登录").sized(84.0, 32.0).tint()),
                    leaf(n(Rectangle, "权限管理").sized(84.0, 32.0).tint()),
                ],
            ),
            branch(
                bough("协同办公"),
                [
                    leaf(n(Rectangle, "文档协作").sized(84.0, 32.0).tint()),
                    leaf(n(Rectangle, "任务看板").sized(84.0, 32.0).tint()),
                    leaf(n(Rectangle, "即时消息").sized(84.0, 32.0).tint()),
                ],
            ),
            branch(
                bough("数据洞察"),
                [
                    leaf(n(Rectangle, "报表中心").sized(84.0, 32.0).tint()),
                    leaf(n(Rectangle, "数据导出").sized(84.0, 32.0).tint()),
                ],
            ),
        ],
        spacing(12.0, 40.0),
        l("").plain(),
    );
    b
}

/// 头脑风暴气泡图：中心气泡外面一圈主气泡，每个主气泡再挂两颗小气泡。
pub(super) fn mind_brainstorm() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let center = b.put(
        n(Ellipse, "新产品创意").sized(150.0, 90.0).strong(),
        0.0,
        0.0,
    );
    let bubble = |text| n(Ellipse, text).sized(110.0, 56.0).soft();
    let small = |text| n(Ellipse, text).sized(96.0, 36.0).hollow();
    let bubbles = b.radial(
        center,
        250.0,
        160.0,
        &[
            bubble("目标用户"),
            bubble("使用场景"),
            bubble("核心功能"),
            bubble("外观设计"),
            bubble("价格策略"),
            bubble("推广渠道"),
        ],
    );
    // 六颗主气泡从正上方起顺时针均布（间隔 60°）；小气泡挂在各自主气泡外侧 ±15° 的位置
    const SATELLITES: [&str; 12] = [
        "年轻上班族",
        "学生群体",
        "通勤路上",
        "周末居家",
        "一键生成",
        "模板库",
        "简约风格",
        "配色可定制",
        "免费加增值",
        "订阅制",
        "短视频平台",
        "社群运营",
    ];
    for (index, text) in SATELLITES.iter().enumerate() {
        let bubble_angle = (-90.0 + 60.0 * (index / 2) as f64).to_radians();
        let angle = bubble_angle
            + if index % 2 == 0 {
                -15.0f64.to_radians()
            } else {
                15.0f64.to_radians()
            };
        b.around(
            small(text),
            bubbles[index / 2],
            // 相对中心：主气泡在 (250, 160) 的椭圆上，小气泡在 (340, 232) 的椭圆上
            340.0 * angle.cos() - 250.0 * bubble_angle.cos(),
            232.0 * angle.sin() - 160.0 * bubble_angle.sin(),
            l("").straight().plain(),
        );
    }
    b
}

/// 问题分析逻辑图（逻辑图）：一个问题向右拆成几类原因，每类再拆成具体现象。
pub(super) fn mind_logic() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let root = b.put(n(Cloud, "转化率下降").strong(), 0.0, 0.0);
    b.tree_from(
        root,
        Dir::Right,
        [
            branch(
                n(Rectangle, "流量质量").sized(96.0, 36.0).accent(),
                [leaf(topic("渠道刷量")), leaf(topic("人群不匹配"))],
            ),
            branch(
                n(Rectangle, "页面体验").sized(96.0, 36.0).accent(),
                [
                    leaf(topic("首屏太慢")),
                    leaf(topic("路径太深")),
                    leaf(topic("信息不清楚")),
                ],
            ),
            branch(
                n(Rectangle, "价格与信任").sized(96.0, 36.0).accent(),
                [leaf(topic("运费偏高")), leaf(topic("评价太少"))],
            ),
            branch(
                n(Rectangle, "库存与履约").sized(96.0, 36.0).accent(),
                [
                    leaf(topic("热门款缺货")),
                    leaf(topic("发货太慢")),
                    leaf(topic("售后响应慢")),
                ],
            ),
        ],
        GAP,
        l("").plain(),
    );
    b
}

/// 知识体系括号图：整体在左，用大括号一层层展开到部分。
pub(super) fn mind_brace() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let whole = b.put(
        n(Rectangle, "企业信息化").sized(120.0, 50.0).strong(),
        0.0,
        0.0,
    );
    // 大括号（开口朝右）：尖角在左指着整体，两端搭向右边的各个部分
    let brace = b.put(n(BraceLeft, "").sized(26.0, 300.0), 95.0, 0.0);
    let tick = || l("").straight().plain();
    b.link(whole, R, brace, L, tick());
    const PARTS: [(&str, [&str; 3]); 3] = [
        ("基础架构", ["数据中心", "网络与安全", "办公终端"]),
        ("业务系统", ["进销存", "客户管理", "财务系统"]),
        ("数据应用", ["报表平台", "经营分析", "智能决策"]),
    ];
    for (index, (name, leaves)) in PARTS.iter().enumerate() {
        let y = (index as f64 - 1.0) * 150.0;
        let part = b.put(n(Rectangle, name).sized(110.0, 44.0).soft(), 215.0, y);
        let port = match index {
            0 => T,
            1 => R,
            _ => B,
        };
        b.link(brace, port, part, L, tick());
        let sub = b.put(n(BraceLeft, "").sized(26.0, 104.0), 310.0, y);
        b.link(part, R, sub, L, tick());
        for (row, leaf) in leaves.iter().enumerate() {
            let leaf = b.put(
                n(Rectangle, leaf).sized(104.0, 34.0).tint(),
                410.0,
                y + (row as f64 - 1.0) * 52.0,
            );
            let port = match row {
                0 => T,
                1 => R,
                _ => B,
            };
            b.link(sub, port, leaf, L, tick());
        }
    }
    b
}
