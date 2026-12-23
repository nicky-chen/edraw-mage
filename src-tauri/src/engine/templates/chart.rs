//! 图表模板：柱状图、饼图、折线图、对比图、甘特图。
//!
//! 都是用符号搭出来的示意图：坐标轴与网格线是细线（`line`），柱子、扇形、数据点是图形。

use super::dsl::*;
use crate::engine::model::ShapeKind::*;

/// 图表模板的配色：商务蓝。
const THEME: &str = "business";

/// 画一套坐标轴：原点在左下，x 轴向右到 `width`、y 轴向上到 `height`（每 `step` 画一条网格线并标数值）。
fn axes(b: &mut Sketch, width: f64, height: f64, step: f64) {
    let mut value = step;
    while value <= height + 0.5 {
        b.line(40.0, -value, width, -value, 1.0, Paint::Soft);
        b.text(
            0.0,
            -value - 8.0,
            32.0,
            16.0,
            t((value as u32).to_string()).right(),
        );
        value += step;
    }
    b.line(40.0, 0.0, width, 0.0, 2.0, Paint::Deep);
    b.line(40.0, 0.0, 40.0, -height, 2.0, Paint::Deep);
}

/// 月度销量柱状图：十二根柱子，最高的那根用强调色。
pub(super) fn chart_bar() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        -480.0,
        400.0,
        30.0,
        t("月度销量（万元）").size(16.0).bold().left(),
    );
    const HEIGHTS: [f64; 12] = [
        120.0, 180.0, 150.0, 210.0, 260.0, 240.0, 300.0, 280.0, 320.0, 360.0, 310.0, 420.0,
    ];
    axes(&mut b, 740.0, 400.0, 100.0);
    for (index, height) in HEIGHTS.iter().enumerate() {
        let x = 64.0 + index as f64 * 56.0;
        let paint = if *height == 420.0 {
            Paint::Strong
        } else {
            Paint::Accent
        };
        b.put_at(
            n(Rectangle, "").sized(34.0, *height).paint(paint),
            x,
            -height,
        );
        b.text(x - 8.0, 8.0, 50.0, 16.0, t(format!("{} 月", index + 1)));
    }
    b
}

/// 预算占比饼图：一半加两个四分之一，右边是图例。
pub(super) fn chart_pie() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        0.0,
        400.0,
        30.0,
        t("年度预算占比").size(16.0).bold().left(),
    );
    // 圆心 (210, 260)、半径 150：上半是半圆，右下是四分之一扇形，左下的扇形转 90°
    b.put_at(
        n(Semicircle, "").sized(300.0, 150.0).paint(Paint::Accent),
        60.0,
        110.0,
    );
    b.put_at(
        n(Sector, "").sized(150.0, 150.0).paint(Paint::Strong),
        210.0,
        260.0,
    );
    let lower_left = b.put_at(
        n(Sector, "").sized(150.0, 150.0).paint(Paint::Deep),
        60.0,
        260.0,
    );
    b.rotate(lower_left, 90.0);
    // 百分比标在扇形外面
    b.line(210.0, 110.0, 210.0, 84.0, 1.0, Paint::Accent);
    b.text(160.0, 62.0, 100.0, 20.0, t("50%").bold());
    b.line(360.0, 335.0, 400.0, 352.0, 1.0, Paint::Accent);
    b.text(406.0, 342.0, 60.0, 20.0, t("25%").bold().left());
    b.line(60.0, 335.0, 20.0, 352.0, 1.0, Paint::Accent);
    b.text(-46.0, 342.0, 60.0, 20.0, t("25%").bold().right());
    // 图例
    for (index, (name, paint)) in [
        ("人力成本", Paint::Accent),
        ("市场推广", Paint::Strong),
        ("运营与行政", Paint::Deep),
    ]
    .into_iter()
    .enumerate()
    {
        let y = 200.0 + index as f64 * 50.0;
        b.put_at(n(Rectangle, "").sized(20.0, 20.0).paint(paint), 470.0, y);
        b.text(500.0, y - 2.0, 160.0, 24.0, t(name).left().size(12.0));
    }
    b
}

/// 访问量趋势折线图：十二个数据点用线段连起来，点画在线的上面。
pub(super) fn chart_line() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        -480.0,
        400.0,
        30.0,
        t("网站访问量趋势（万次）").size(16.0).bold().left(),
    );
    const VALUES: [f64; 12] = [
        120.0, 160.0, 140.0, 200.0, 250.0, 230.0, 280.0, 310.0, 290.0, 340.0, 380.0, 430.0,
    ];
    axes(&mut b, 760.0, 400.0, 100.0);
    let points: Vec<(f64, f64)> = VALUES
        .iter()
        .enumerate()
        .map(|(index, value)| (66.0 + index as f64 * 60.0, -value))
        .collect();
    for pair in points.windows(2) {
        b.line(
            pair[0].0,
            pair[0].1,
            pair[1].0,
            pair[1].1,
            2.5,
            Paint::Strong,
        );
    }
    for (index, (x, y)) in points.iter().enumerate() {
        b.put(n(Circle, "").sized(12.0, 12.0).deep(), *x, *y);
        b.text(x - 30.0, 8.0, 60.0, 16.0, t(format!("{} 月", index + 1)));
    }
    b
}

/// 产品销量对比图：每个季度并排两根柱子比两款产品，柱顶标数值，右上角是图例。
pub(super) fn chart_compare() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        -440.0,
        460.0,
        30.0,
        t("两款产品季度销量对比（万件）").size(16.0).bold().left(),
    );
    const SERIES_A: [f64; 4] = [120.0, 180.0, 210.0, 260.0];
    const SERIES_B: [f64; 4] = [150.0, 140.0, 230.0, 200.0];
    axes(&mut b, 660.0, 300.0, 100.0);
    for (index, (height_a, height_b)) in SERIES_A.iter().zip(&SERIES_B).enumerate() {
        let x = 110.0 + index as f64 * 140.0;
        b.put_at(
            n(Rectangle, "")
                .sized(44.0, *height_a)
                .paint(Paint::Accent)
                .unstroked(),
            x,
            -height_a,
        );
        b.put_at(
            n(Rectangle, "")
                .sized(44.0, *height_b)
                .paint(Paint::Strong)
                .unstroked(),
            x + 54.0,
            -height_b,
        );
        // 柱顶的数值
        b.text(
            x - 4.0,
            -height_a - 18.0,
            52.0,
            16.0,
            t(height_a.to_string()).size(8.0),
        );
        b.text(
            x + 50.0,
            -height_b - 18.0,
            52.0,
            16.0,
            t(height_b.to_string()).size(8.0),
        );
        // 季度标在一组柱子的正下方
        b.text(x - 19.0, 8.0, 136.0, 16.0, t(format!("{} 季度", index + 1)));
    }
    // 图例：与标题同一行
    b.put_at(
        n(Rectangle, "").sized(20.0, 20.0).paint(Paint::Accent),
        470.0,
        -432.0,
    );
    b.text(498.0, -434.0, 60.0, 24.0, t("产品 A").left().size(12.0));
    b.put_at(
        n(Rectangle, "").sized(20.0, 20.0).paint(Paint::Strong),
        590.0,
        -432.0,
    );
    b.text(618.0, -434.0, 60.0, 24.0, t("产品 B").left().size(12.0));
    b
}

/// 项目进度甘特图：表头是月份，每行一个任务，竖线是「今天」，菱形是里程碑。
pub(super) fn chart_gantt() -> Sketch {
    let mut b = Sketch::landscape(THEME);
    b.text(
        0.0,
        0.0,
        400.0,
        32.0,
        t("项目进度甘特图").size(16.0).bold().left(),
    );
    // 六个月，每格等宽，创建日期所在月放在第 4 列。
    const TASKS: [(&str, f64, f64, bool); 7] = [
        ("需求调研", 0.0, 1.2, false),
        ("方案设计", 1.0, 1.0, false),
        ("开发实现", 1.8, 2.4, false),
        ("联调测试", 3.8, 1.4, false),
        ("验收准备", 5.0, 0.6, false),
        ("上线发布", 5.4, 0.4, true),
        ("项目复盘", 5.5, 0.3, true),
    ];
    let left = 170.0;
    let current = crate::engine::gantt::parse_date(&crate::engine::decoration::today())
        .unwrap_or(time::OffsetDateTime::UNIX_EPOCH.date());
    let first = current.month().nth_prev(3);
    let year = current.year() - i32::from(first > current.month());
    let header: Vec<TextSpec> = (0..6)
        .map(|i| t(format!("{} 月", first.nth_next(i) as u8)).bold())
        .collect();
    const CELL: f64 = 92.;
    let cells = b.table(left, 44., &[CELL; 6], &[28.], 1, &header);
    for (index, (name, start, span, milestone)) in TASKS.iter().enumerate() {
        let y = 72. + index as f64 * 36.;
        let label = b.text(0., y + 4., 158., 20., t(name).right());
        let bar = b.put_at(
            n(Rectangle, "")
                .sized(span * CELL, 22.)
                .paint(if *milestone {
                    Paint::Strong
                } else {
                    Paint::Accent
                })
                .unstroked(),
            left + start * CELL,
            y,
        );
        b.task(
            bar,
            crate::engine::gantt::TaskBar {
                header: b.id(cells[0]),
                label: b.id(label),
                year,
                month: first as u8,
                progress: [100, 100, 75, 25, 0, 0, 0][index],
                priority: if index == 2 { 2 } else { 1 },
                milestone: *milestone,
                plan: None,
                months: None,
            },
        );
    }
    let today = left
        + CELL
            * (3.
                + f64::from(current.day() - 1) / f64::from(current.month().length(current.year())));
    b.line(today, 78.0, today, 324.0, 2.0, Paint::Deep);
    b.text(today - 20.0, 20.0, 40.0, 16.0, t("今天").bold());
    b
}

/// 数据图用现有图形、文字和直线，插入后各项仍然可编辑。
pub(crate) fn data_chart(values: &[f64], line: bool) -> Option<crate::engine::model::Page> {
    if !(2..=12).contains(&values.len())
        || values
            .iter()
            .any(|v| !v.is_finite() || !(0.0..=1e9).contains(v))
    {
        return None;
    }
    let max = values.iter().copied().fold(0.0, f64::max);
    if max == 0.0 {
        return None;
    }
    let mut b = Sketch::landscape(THEME);
    let step = 600.0 / values.len() as f64;
    b.line(0., 0., 600., 0., 1.5, Paint::Deep);
    b.line(0., 0., 0., -315., 1.5, Paint::Deep);
    let points: Vec<_> = values
        .iter()
        .enumerate()
        .map(|(i, v)| ((i as f64 + 0.5) * step, -(v / max) * 280.))
        .collect();
    if line {
        for pair in points.windows(2) {
            b.line(
                pair[0].0,
                pair[0].1,
                pair[1].0,
                pair[1].1,
                2.5,
                Paint::Strong,
            );
        }
    }
    for (i, &(x, y)) in points.iter().enumerate() {
        if line {
            b.put(n(Circle, "").sized(10., 10.).deep(), x, y);
        } else if y < 0. {
            b.put_at(
                n(Rectangle, "").sized(step * 0.6, -y).paint(Paint::Accent),
                x - step * 0.3,
                y,
            );
        }
        b.text(
            x - step / 2.,
            y - 26.,
            step,
            20.,
            t(values[i].to_string()).bold(),
        );
        b.text(x - step / 2., 5., step, 20., t((i + 1).to_string()));
    }
    Some(b.finish())
}
