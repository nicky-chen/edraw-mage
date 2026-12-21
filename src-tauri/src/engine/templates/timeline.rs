//! 插入时间线。模板目录的预览、整页新建和落图共用这些节点与文本。
use super::dsl::*;
use crate::engine::model::ShapeKind::*;

const DATES: [&str; 5] = ["2025", "2026", "2027", "2028", "2029"];
const STEPS: [&str; 5] = ["项目启动", "原型验证", "试点上线", "区域推广", "持续运营"];
const NOTES: [&str; 5] = [
    "明确范围和目标",
    "完成首轮测试",
    "收集用户反馈",
    "扩展服务范围",
    "跟踪交付指标",
];

pub(super) fn timeline(kind: usize) -> Sketch {
    use crate::engine::timeline::TimelineRole;
    let series = crate::engine::model::new_id();
    let mut b = Sketch::landscape("business");
    if kind == 6 {
        for (i, step) in STEPS.iter().enumerate() {
            let x = i as f64 * 144.;
            b.put(
                n(Rectangle, if i % 2 == 0 { step } else { "" })
                    .sized(144., 42.)
                    .paint(if i % 2 == 0 { Paint::Soft } else { Paint::Tint }),
                x,
                0.,
            );
            if i % 2 == 0 {
                b.timeline_field(&series, i, STEPS.len(), TimelineRole::Event);
            }
            b.text(
                x - 60.,
                39.,
                120.,
                24.,
                t(format!("2026-0{}-01", i + 1)).size(11.),
            );
            b.timeline_field(&series, i, STEPS.len(), TimelineRole::Date);
            b.line(x, 21., x, 31., 1.5, Paint::Strong);
            if i % 2 == 1 {
                b.line(x, -21., x, -83., 2., Paint::Strong);
                b.put(n(Circle, "").sized(12., 12.).strong(), x, -83.);
                b.text(x - 73., -133., 146., 22., t(step).bold());
                b.timeline_field(&series, i, STEPS.len(), TimelineRole::Event);
                b.text(x - 73., -111., 146., 20., t(NOTES[i]).size(11.));
                b.timeline_field(&series, i, STEPS.len(), TimelineRole::Note);
            }
        }
        return b;
    }
    let vertical = kind >= 7;
    let style = if vertical { kind - 5 } else { kind };
    let count = if vertical { 3 } else { 5 };
    let pos = |a: f64, v: f64| if vertical { (v, a) } else { (a, v) };
    let pitch = if vertical {
        128.
    } else if style == 0 {
        144.
    } else {
        154.
    };
    let last = (count - 1) as f64 * pitch;
    if style == 0 {
        let tip = b.put(
            n(Triangle, "").sized(82., 52.).strong().unstroked(),
            last + pitch / 2. + 26.,
            0.,
        );
        b.rotate(tip, 90.);
    } else if style > 1 {
        let (x, y) = pos(last, 0.);
        b.line(0., 0., x, y, 5., Paint::Accent);
    }
    for i in 0..count {
        let a = i as f64 * pitch;
        let sign = if i % 2 == 0 { 1. } else { -1. };
        let (x, y) = pos(a, 0.);
        let (tx, ty) = pos(a, sign * if vertical { 145. } else { 98. });
        b.text(tx - 69., ty - 24., 138., 22., t(STEPS[i]).bold().size(14.));
        b.timeline_field(&series, i, count, TimelineRole::Event);
        b.text(tx - 69., ty, 138., 22., t(NOTES[i]).size(12.));
        b.timeline_field(&series, i, count, TimelineRole::Note);
        match style {
            0 => {
                b.put(
                    n(Rectangle, DATES[i])
                        .sized(pitch, 52.)
                        .strong()
                        .unstroked()
                        .bold()
                        .font(16.),
                    x,
                    0.,
                );
                b.timeline_field(&series, i, count, TimelineRole::Date);
                b.line(x, 26. * sign, x, 62. * sign, 1.5, Paint::Strong);
                b.put(n(Diamond, "").sized(12., 16.).strong(), x, 62. * sign);
            }
            1 => {
                b.put(
                    n(NotchedArrow, DATES[i])
                        .bold()
                        .font(13.)
                        .unstroked()
                        .sized(150., 52.)
                        .paint(if i % 2 == 0 {
                            Paint::Strong
                        } else {
                            Paint::Deep
                        }),
                    x,
                    0.,
                );
                b.timeline_field(&series, i, count, TimelineRole::Date);
            }
            _ => {
                b.put(n(Circle, "").sized(26., 26.).strong(), x, y);
            }
        }
        if style == 2 || style == 3 {
            let (dx, dy) = pos(a, -sign * if vertical { 116. } else { 76. });
            b.text(dx - 40., dy - 12., 80., 24., t(DATES[i]).bold().size(15.));
            b.timeline_field(&series, i, count, TimelineRole::Date);
            if style == 3 {
                let (end_x, end_y) = pos(a, sign * if vertical { 64. } else { 55. });
                b.line(x, y, end_x, end_y, 2., Paint::Strong);
                b.put(n(Circle, "").sized(10., 10.).strong(), end_x, end_y);
            }
        } else if style == 1 || style >= 4 {
            if style >= 4 {
                let (dx, dy) = pos(a, -sign * if vertical { 51. } else { 47. });
                b.put(
                    n(Rectangle, DATES[i])
                        .sized(65., 24.)
                        .unstroked()
                        .bold()
                        .font(13.),
                    dx,
                    dy,
                );
                b.timeline_field(&series, i, count, TimelineRole::Date);
            }
            let (end_x, end_y) = pos(a, -sign * if vertical { 136. } else { 115. });
            let (sx, sy) = pos(
                a,
                -sign
                    * if style == 1 {
                        26.
                    } else if vertical {
                        84.
                    } else {
                        59.
                    },
            );
            b.line(sx, sy, end_x, end_y, 2., Paint::Accent);
            b.put(
                n(Circle, "").sized(68., 68.).stroke(Paint::Strong),
                end_x,
                end_y,
            );
            let symbol = if style == 5 {
                Triangle
            } else {
                [Star5, Diamond, Rectangle, Star6, Circle][i]
            };
            b.put(
                n(symbol, "").sized(32., 30.).paint(if style == 5 {
                    Paint::Soft
                } else {
                    Paint::Tint
                }),
                end_x,
                end_y,
            );
        }
    }
    b
}
