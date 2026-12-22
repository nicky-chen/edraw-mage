//! 组织结构图模板：公司、部门、矩阵式、项目型。
//!
//! 组织结构图的连线是直角折线、不带箭头（`rule`）；虚线表示业务指导、监督这类不直接管辖的关系。

use super::dsl::*;
use crate::engine::model::ShapeKind::*;

/// 组织结构图模板的配色：珊瑚橙。
const THEME: &str = "sunset";

/// 组织结构图的连线。
fn rule() -> LineSpec {
    l("").plain()
}

/// 组织单元：统一的小方框。
fn unit(text: &'static str) -> NodeSpec {
    n(Rectangle, text).sized(96.0, 36.0)
}

/// 一层的主管：高一点、深一档。树里每个节点都不比 `unit` 宽，同层的节距才撑不开。
fn chief(text: &'static str) -> NodeSpec {
    n(OrgPosition, text).sized(96.0, 40.0).deep()
}

/// 公司组织结构图：自上而下的五层，监事会以虚线挂在董事会边上。
pub(super) fn org_company() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let root = b.put(chief("股东大会"), 0.0, 0.0);
    let board = b.tree_from(
        root,
        Dir::Down,
        [branch(
            unit("董事会"),
            [branch(
                chief("总经理"),
                [
                    branch(unit("技术部"), [leaf(unit("开发组")), leaf(unit("测试组"))]),
                    branch(
                        unit("市场部"),
                        [leaf(unit("品牌推广")), leaf(unit("渠道合作"))],
                    ),
                    branch(unit("财务部"), [leaf(unit("会计核算"))]),
                    branch(
                        unit("人事行政部"),
                        [leaf(unit("招聘培训")), leaf(unit("行政后勤"))],
                    ),
                ],
            )],
        )],
        spacing(8.0, 36.0),
        rule(),
    );
    let board = board[0];
    let supervisor = b.beside(unit("监事会").tint(), board, R, 60.0);
    b.link(board, R, supervisor, L, l("").dash().plain());
    b
}

/// 部门组织结构图：总监下面按组分成三块，组里列着成员。
pub(super) fn org_dept() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let director = b.put(chief("产品研发部总监"), 0.0, 0.0);
    const TEAMS: [(&str, [&str; 3]); 3] = [
        ("产品组", ["产品经理 A", "产品经理 B", "需求分析员"]),
        ("研发组", ["前端工程师", "后端工程师", "架构师"]),
        ("测试组", ["测试工程师", "自动化测试", "发布经理"]),
    ];
    for (index, (title, members)) in TEAMS.iter().enumerate() {
        let x = (index as f64 - 1.0) * 230.0;
        let panel = b.put_at(
            n(Rectangle, title)
                .sized(210.0, 190.0)
                .tint()
                .stroke(Paint::Accent)
                .left()
                .top(),
            x - 105.0,
            80.0,
        );
        b.link(director, B, panel, T, rule());
        for (row, member) in members.iter().enumerate() {
            b.put_at(
                n(Rectangle, member).sized(150.0, 32.0),
                x - 75.0,
                126.0 + row as f64 * 44.0,
            );
        }
    }
    b
}

/// 矩阵式组织结构图：行是项目组、列是职能部门，格子里的小圆点表示这个项目借用了哪个职能的人。
pub(super) fn org_matrix() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let general = b.put(chief("总经理"), 445.0, 0.0);
    const COLUMNS: [&str; 4] = ["产品设计", "研发", "测试", "运营"];
    const ROWS: [&str; 3] = ["项目 A：新官网", "项目 B：数据中台", "项目 C：移动端"];
    const MEMBERS: [[bool; 4]; 3] = [
        [true, true, true, false],
        [false, true, true, true],
        [true, true, false, true],
    ];
    let mut cells = vec![t("项目 ／ 职能").bold()];
    cells.extend(COLUMNS.iter().map(|name| t(name).bold()));
    for row in ROWS {
        cells.push(t(row));
        cells.extend(std::iter::repeat_n(t(""), COLUMNS.len()));
    }
    let widths = [150.0, 130.0, 130.0, 130.0, 130.0];
    let heights = [40.0, 64.0, 64.0, 64.0];
    let table = b.table(110.0, 70.0, &widths, &heights, 1, &cells);
    // 总经理实线管职能部门，项目管理部虚线协调各个项目组
    for department in table.iter().skip(1).take(COLUMNS.len()) {
        b.link(general, B, *department, T, rule());
    }
    let project_office = b.put(unit("项目管理部").tint(), 48.0, 70.0 + 40.0 + 64.0 * 1.5);
    b.link(general, L, project_office, T, rule());
    for row in 0..ROWS.len() {
        let label = table[(row + 1) * (COLUMNS.len() + 1)];
        b.link(project_office, R, label, L, l("").dash().plain());
        for (column, &member) in MEMBERS[row].iter().enumerate() {
            if member {
                let cell = table[(row + 1) * (COLUMNS.len() + 1) + column + 1];
                let dot = b.put(n(Circle, "").sized(16.0, 16.0).deep(), b.x(cell), b.y(cell));
                b.part(
                    dot,
                    &crate::engine::model::new_id(),
                    crate::engine::diagram_parts::PartRole::MatrixMember,
                    None,
                );
            }
        }
    }
    b
}

/// 项目型组织结构图：项目管理办公室在上面，下面每个项目一条泳道，泳道里是这个项目的角色。
pub(super) fn org_project() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    let office = b.put(chief("项目管理办公室"), 425.0, 0.0);
    let lanes = b.lanes(
        70.0,
        90.0,
        730.0,
        112.0,
        &["项目 A：官网改版", "项目 B：数据中台", "项目 C：移动客户端"],
    );
    for lane in lanes {
        let roles = b.hflow(
            lane,
            110.0,
            36.0,
            [
                unit("项目经理"),
                unit("需求分析"),
                unit("开发实现"),
                unit("测试验收"),
                unit("上线交付"),
            ],
        );
        // 从办公室左下绕到每个项目的经理，不穿过上面几条泳道里的节点
        for (i, node) in roles.iter().enumerate() {
            use crate::engine::diagram_parts::PartRole;
            b.part(
                *node,
                &crate::engine::model::new_id(),
                if i == 0 {
                    PartRole::Manager
                } else {
                    PartRole::Member
                },
                None,
            );
        }
        b.link(office, B, roles[0], L, rule());
    }
    b
}
