//! SVG 路径子集的解析、展平与改写。
//!
//! 内置符号的轮廓一律写成 SVG 路径（单一事实来源）：渲染直接用路径串；命中判定、
//! 周界求交靠把路径展平成多边形；左右 / 上下的镜像变体靠改写命令得到，不用再画一遍。
//!
//! 支持的命令：`M L H V C Q A Z`（大小写都认，相对坐标换算成绝对坐标）。
//! [`parse`] 遇到问题就停在原地，返回已经解析出的部分；要判断整串是否合法用 [`parse_strict`]。

use crate::engine::geom::Point;

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum PathCmd {
    Move(Point),
    Line(Point),
    /// 二次贝塞尔：控制点、终点。
    Quad(Point, Point),
    /// 三次贝塞尔：两个控制点、终点。
    Cubic(Point, Point, Point),
    /// 椭圆弧：x / y 半径、x 轴倾角（度）、大弧标志、顺时针标志、终点。
    Arc {
        rx: f64,
        ry: f64,
        rotation: f64,
        large: bool,
        sweep: bool,
        to: Point,
    },
    Close,
}

/// 逐字符读路径串的光标：跳过空白与逗号，按 SVG 的数字写法取数。
struct Cursor<'a> {
    chars: &'a [char],
    pos: usize,
}

impl Cursor<'_> {
    fn peek(&mut self) -> Option<char> {
        while let Some(&c) = self.chars.get(self.pos) {
            if c.is_whitespace() || c == ',' {
                self.pos += 1;
            } else {
                break;
            }
        }
        self.chars.get(self.pos).copied()
    }

    fn advance(&mut self) {
        self.pos += 1;
    }

    /// 取下一个数。SVG 允许 `1.5.5` 表示 `1.5 .5`：第二个小数点归下一个数。
    fn read_number(&mut self) -> Option<f64> {
        self.peek()?;
        let start = self.pos;
        let mut seen_dot = false;
        let mut seen_exp = false;
        while let Some(&c) = self.chars.get(self.pos) {
            let after_exponent = matches!(self.chars.get(self.pos - 1), Some('e' | 'E'));
            if c.is_ascii_digit() {
                self.pos += 1;
            } else if c == '.' && !seen_dot && !seen_exp {
                seen_dot = true;
                self.pos += 1;
            } else if (c == 'e' || c == 'E') && !seen_exp && self.pos > start {
                seen_exp = true;
                self.pos += 1;
            } else if (c == '+' || c == '-') && (self.pos == start || after_exponent) {
                self.pos += 1;
            } else {
                break;
            }
        }
        if self.pos == start {
            return None;
        }
        let text: String = self.chars[start..self.pos].iter().collect();
        text.parse().ok()
    }
}

/// 路径串的语法问题。
#[derive(Debug, Clone, Copy, PartialEq, Eq, thiserror::Error)]
pub enum PathError {
    #[error("路径以数字开头，前面没有命令")]
    MissingCommand,
    #[error("不认识的路径命令「{0}」")]
    UnknownCommand(char),
    #[error("路径命令缺少参数")]
    MissingArgument,
}

/// 解析路径串。不认识的命令或残缺的参数处停下，返回此前解析出的命令。
/// 要知道有没有解析完整，用 [`parse_strict`]。
pub fn parse(d: &str) -> Vec<PathCmd> {
    parse_checked(d).0
}

/// 严格解析：整串都必须是合法的路径，遇到不认识的命令或残缺的参数就报错（不带解析出的部分）。
pub fn parse_strict(d: &str) -> Result<Vec<PathCmd>, PathError> {
    match parse_checked(d) {
        (cmds, None) => Ok(cmds),
        (_, Some(error)) => Err(error),
    }
}

/// 解析整串：返回解析出的命令与第一处问题（没有问题就是 `None`）。
fn parse_checked(d: &str) -> (Vec<PathCmd>, Option<PathError>) {
    let mut cmds = Vec::new();
    let error = parse_into(d, &mut cmds).err();
    (cmds, error)
}

/// 把路径串解析进 `cmds`，停在第一处问题并返回它。
fn parse_into(d: &str, cmds: &mut Vec<PathCmd>) -> Result<(), PathError> {
    let chars: Vec<char> = d.chars().collect();
    let mut cursor = Cursor {
        chars: &chars,
        pos: 0,
    };
    let mut command: Option<char> = None;
    // 当前子路径里这是不是第一组参数（M 之后的多组参数按 L 处理）
    let mut first = true;
    let mut current = Point::ZERO;
    let mut start = Point::ZERO;

    /// 读一对坐标并按需换算成绝对坐标。
    fn point(cursor: &mut Cursor<'_>, relative: bool, current: Point) -> Option<Point> {
        let x = cursor.read_number()?;
        let y = cursor.read_number()?;
        let point = Point::new(x, y);
        Some(if relative { current.add(point) } else { point })
    }
    fn flag(cursor: &mut Cursor<'_>) -> Option<bool> {
        cursor.read_number().map(|value| value != 0.0)
    }

    while let Some(c) = cursor.peek() {
        if c.is_ascii_alphabetic() {
            command = Some(c);
            cursor.advance();
            first = true;
        }
        let Some(cmd) = command else {
            return Err(PathError::MissingCommand);
        };
        let (op, relative) = (cmd.to_ascii_uppercase(), cmd.is_lowercase());
        match op {
            'M' => {
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                if first {
                    cmds.push(PathCmd::Move(point));
                    start = point;
                } else {
                    cmds.push(PathCmd::Line(point));
                }
                current = point;
            }
            'L' => {
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Line(point));
                current = point;
            }
            'H' => {
                let x = cursor.read_number().ok_or(PathError::MissingArgument)?;
                current = Point::new(if relative { current.x + x } else { x }, current.y);
                cmds.push(PathCmd::Line(current));
            }
            'V' => {
                let y = cursor.read_number().ok_or(PathError::MissingArgument)?;
                current = Point::new(current.x, if relative { current.y + y } else { y });
                cmds.push(PathCmd::Line(current));
            }
            'C' => {
                let control_1 =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                let control_2 =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Cubic(control_1, control_2, point));
                current = point;
            }
            'Q' => {
                let control =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Quad(control, point));
                current = point;
            }
            'A' => {
                let rx = cursor.read_number().ok_or(PathError::MissingArgument)?;
                let ry = cursor.read_number().ok_or(PathError::MissingArgument)?;
                let rotation = cursor.read_number().ok_or(PathError::MissingArgument)?;
                let large = flag(&mut cursor).ok_or(PathError::MissingArgument)?;
                let sweep = flag(&mut cursor).ok_or(PathError::MissingArgument)?;
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Arc {
                    rx,
                    ry,
                    rotation,
                    large,
                    sweep,
                    to: point,
                });
                current = point;
            }
            'Z' => {
                cmds.push(PathCmd::Close);
                current = start;
            }
            other => return Err(PathError::UnknownCommand(other)),
        }
        first = false;
    }
    Ok(())
}

/// 把命令写回路径串（只用大写命令，数字最多 3 位小数）。
pub fn emit(cmds: &[PathCmd]) -> String {
    let n = super::num;
    let mut out = String::new();
    for cmd in cmds {
        if !out.is_empty() {
            out.push(' ');
        }
        match *cmd {
            PathCmd::Move(point) => out.push_str(&format!("M{} {}", n(point.x), n(point.y))),
            PathCmd::Line(point) => out.push_str(&format!("L{} {}", n(point.x), n(point.y))),
            PathCmd::Quad(control, point) => out.push_str(&format!(
                "Q{} {} {} {}",
                n(control.x),
                n(control.y),
                n(point.x),
                n(point.y)
            )),
            PathCmd::Cubic(control_1, control_2, point) => out.push_str(&format!(
                "C{} {} {} {} {} {}",
                n(control_1.x),
                n(control_1.y),
                n(control_2.x),
                n(control_2.y),
                n(point.x),
                n(point.y)
            )),
            PathCmd::Arc {
                rx,
                ry,
                rotation,
                large,
                sweep,
                to,
            } => out.push_str(&format!(
                "A{} {} {} {} {} {} {}",
                n(rx),
                n(ry),
                n(rotation),
                u8::from(large),
                u8::from(sweep),
                n(to.x),
                n(to.y)
            )),
            PathCmd::Close => out.push('Z'),
        }
    }
    out
}

/// 曲线取样段数：按控制多边形的长度估，限制在 `min..=max`。
fn segments(lengths: &[f64], min: usize, max: usize) -> usize {
    let total: f64 = lengths.iter().sum();
    (total.ceil() as usize).clamp(min, max)
}

/// 展平成多边形：每个子路径一个多边形，首尾隐式相连（`Close` 不重复压起点）。
/// 曲线与圆弧按弦长取样成折线。
pub fn flatten(cmds: &[PathCmd]) -> Vec<Vec<Point>> {
    let mut polygons: Vec<Vec<Point>> = Vec::new();
    let mut current: Vec<Point> = Vec::new();
    let mut position = Point::ZERO;
    let mut start = Point::ZERO;

    fn push_point(current: &mut Vec<Point>, point: Point) {
        if current.last().is_none_or(|last| *last != point) {
            current.push(point);
        }
    }

    for cmd in cmds {
        match *cmd {
            PathCmd::Move(point) => {
                if current.len() > 1 {
                    polygons.push(std::mem::take(&mut current));
                }
                current.clear();
                push_point(&mut current, point);
                position = point;
                start = point;
            }
            PathCmd::Line(point) => {
                push_point(&mut current, position);
                push_point(&mut current, point);
                position = point;
            }
            PathCmd::Quad(control, point) => {
                let steps = segments(&[position.dist(control), control.dist(point)], 4, 16);
                push_point(&mut current, position);
                for index in 1..=steps {
                    push_point(
                        &mut current,
                        quad_point(position, control, point, index as f64 / steps as f64),
                    );
                }
                position = point;
            }
            PathCmd::Cubic(control_1, control_2, point) => {
                let steps = segments(
                    &[
                        position.dist(control_1),
                        control_1.dist(control_2),
                        control_2.dist(point),
                    ],
                    6,
                    24,
                );
                push_point(&mut current, position);
                for index in 1..=steps {
                    push_point(
                        &mut current,
                        cubic_point(
                            position,
                            control_1,
                            control_2,
                            point,
                            index as f64 / steps as f64,
                        ),
                    );
                }
                position = point;
            }
            PathCmd::Arc {
                rx,
                ry,
                rotation,
                large,
                sweep,
                to,
            } => {
                let points = arc_points(position, rx, ry, rotation, large, sweep, to);
                push_point(&mut current, position);
                for point in points {
                    push_point(&mut current, point);
                }
                position = to;
            }
            PathCmd::Close => position = start,
        }
    }
    if current.len() > 1 {
        polygons.push(current);
    }
    polygons
}

fn quad_point(from: Point, control: Point, to: Point, t: f64) -> Point {
    let (a, b, c) = ((1.0 - t) * (1.0 - t), 2.0 * t * (1.0 - t), t * t);
    Point::new(
        a * from.x + b * control.x + c * to.x,
        a * from.y + b * control.y + c * to.y,
    )
}

fn cubic_point(from: Point, c1: Point, c2: Point, to: Point, t: f64) -> Point {
    let mt = 1.0 - t;
    let (a, b, c, d) = (mt * mt * mt, 3.0 * t * mt * mt, 3.0 * t * t * mt, t * t * t);
    Point::new(
        a * from.x + b * c1.x + c * c2.x + d * to.x,
        a * from.y + b * c1.y + c * c2.y + d * to.y,
    )
}

/// 椭圆弧上的取样点（不含起点，含终点）。按 SVG 规范 F.6.5 把「端点 + 半径」换成圆心，
/// 再沿角度取样；半径退化成 0 时直接连到终点。
fn arc_points(
    from: Point,
    mut rx: f64,
    mut ry: f64,
    rotation: f64,
    large: bool,
    sweep: bool,
    to: Point,
) -> Vec<Point> {
    let full = from == to;
    if full || rx == 0.0 || ry == 0.0 {
        return vec![to];
    }
    rx = rx.abs();
    ry = ry.abs();
    let radians = rotation.to_radians();
    let (cos_phi, sin_phi) = (radians.cos(), radians.sin());
    // 终点差的一半转到（去掉倾角的）椭圆坐标系
    let dx = (from.x - to.x) / 2.0;
    let dy = (from.y - to.y) / 2.0;
    let x1 = cos_phi * dx + sin_phi * dy;
    let y1 = -sin_phi * dx + cos_phi * dy;
    // 半径太小就等比放大到恰好能过两端点
    let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
    if lambda > 1.0 {
        let scale = lambda.sqrt();
        rx *= scale;
        ry *= scale;
    }
    let sign = if large == sweep { -1.0 } else { 1.0 };
    let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
    let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
    let coefficient = sign * (numerator / denominator).max(0.0).sqrt();
    let cx1 = coefficient * rx * y1 / ry;
    let cy1 = coefficient * -ry * x1 / rx;
    let center = Point::new(
        cos_phi * cx1 - sin_phi * cy1 + (from.x + to.x) / 2.0,
        sin_phi * cx1 + cos_phi * cy1 + (from.y + to.y) / 2.0,
    );
    let at = |point: Point| {
        Point::new(
            cos_phi * point.x + sin_phi * point.y,
            -sin_phi * point.x + cos_phi * point.y,
        )
    };
    let bearing = |point: Point| point.y.atan2(point.x).to_degrees();
    let first = Point::new((x1 - cx1) / rx, (y1 - cy1) / ry);
    let last = Point::new((-x1 - cx1) / rx, (-y1 - cy1) / ry);
    let theta_1 = bearing(first);
    let mut delta = bearing(last) - theta_1;
    if !sweep && delta > 0.0 {
        delta -= 360.0;
    } else if sweep && delta < 0.0 {
        delta += 360.0;
    }
    // 每 12° 一段，至少 2 段
    let steps = ((delta.abs() / 12.0).ceil() as usize).max(2);
    (1..=steps)
        .map(|index| {
            let theta = (theta_1 + delta * index as f64 / steps as f64).to_radians();
            at(Point::new(
                center.x + rx * theta.cos(),
                center.y + ry * theta.sin(),
            ))
        })
        .collect()
}

/// 左右镜像（绕宽度的中线）：x → 宽 − x，圆弧的走向反过来。
pub fn mirror_x(cmds: &[PathCmd], width: f64) -> Vec<PathCmd> {
    let flip = |point: Point| Point::new(width - point.x, point.y);
    map_points(cmds, flip, true)
}

/// 上下镜像（绕高度的中线）：y → 高 − y，圆弧的走向反过来。
pub fn mirror_y(cmds: &[PathCmd], height: f64) -> Vec<PathCmd> {
    let flip = |point: Point| Point::new(point.x, height - point.y);
    map_points(cmds, flip, true)
}

/// 转置（沿左上—右下对角线镜像）：x ↔ y；圆弧的两个半径对调、走向反过来。
/// 用来把「向右」的符号转成「向下」的（调用方把宽高也对调）。
pub fn transpose(cmds: &[PathCmd]) -> Vec<PathCmd> {
    map_points(cmds, |point| Point::new(point.y, point.x), false)
}

/// 缩放并平移：x 乘 `sx` 再加 `tx`，y 乘 `sy` 再加 `ty`；圆弧的两个半径分别乘 `sx`、`sy`。
/// 半径这样缩放只对不带倾角的圆弧成立——带倾角的圆弧在两个方向缩放得不一样时会歪，
/// 所以调用方要先保证倾角是 0（外部符号包在装载校验时查）。
pub fn scale_translate(cmds: &[PathCmd], sx: f64, sy: f64, tx: f64, ty: f64) -> Vec<PathCmd> {
    let map = |point: Point| Point::new(point.x * sx + tx, point.y * sy + ty);
    cmds.iter()
        .map(|cmd| match *cmd {
            PathCmd::Move(point) => PathCmd::Move(map(point)),
            PathCmd::Line(point) => PathCmd::Line(map(point)),
            PathCmd::Quad(control, point) => PathCmd::Quad(map(control), map(point)),
            PathCmd::Cubic(control_1, control_2, point) => {
                PathCmd::Cubic(map(control_1), map(control_2), map(point))
            }
            PathCmd::Arc {
                rx,
                ry,
                rotation,
                large,
                sweep,
                to,
            } => PathCmd::Arc {
                rx: rx * sx,
                ry: ry * sy,
                rotation,
                large,
                sweep,
                to: map(to),
            },
            PathCmd::Close => PathCmd::Close,
        })
        .collect()
}

fn map_points(
    cmds: &[PathCmd],
    map: impl Copy + Fn(Point) -> Point,
    keep_radii: bool,
) -> Vec<PathCmd> {
    cmds.iter()
        .map(|cmd| match *cmd {
            PathCmd::Move(point) => PathCmd::Move(map(point)),
            PathCmd::Line(point) => PathCmd::Line(map(point)),
            PathCmd::Quad(control, point) => PathCmd::Quad(map(control), map(point)),
            PathCmd::Cubic(control_1, control_2, point) => {
                PathCmd::Cubic(map(control_1), map(control_2), map(point))
            }
            PathCmd::Arc {
                rx,
                ry,
                rotation,
                large,
                sweep,
                to,
            } => PathCmd::Arc {
                rx: if keep_radii { rx } else { ry },
                ry: if keep_radii { ry } else { rx },
                rotation: -rotation,
                large,
                // 镜像改变绕向：顺时针变逆时针
                sweep: !sweep,
                to: map(to),
            },
            PathCmd::Close => PathCmd::Close,
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(d: &str) -> String {
        emit(&parse(d))
    }

    #[test]
    fn parses_absolute_and_relative_commands() {
        assert_eq!(
            round_trip("M0 0 H100 V22 H0 Z"),
            "M0 0 L100 0 L100 22 L0 22 Z"
        );
        // 相对坐标与多组参数（M 之后按 L）
        assert_eq!(
            round_trip("m10 10 l20 0 0 20 h-20 z"),
            "M10 10 L30 10 L30 30 L10 30 Z"
        );
        // 逗号、负号连写与「1.5.5」
        assert_eq!(round_trip("M1.5.5L-1-2"), "M1.5 0.5 L-1 -2");
        assert_eq!(
            round_trip("M16 0 A16 16 0 0 1 0 16"),
            "M16 0 A16 16 0 0 1 0 16"
        );
    }

    #[test]
    fn flatten_follows_the_outline() {
        let polygons = flatten(&parse("M0 0 H40 V10 H0 Z"));
        assert_eq!(polygons.len(), 1);
        assert_eq!(
            polygons[0],
            vec![
                Point::new(0.0, 0.0),
                Point::new(40.0, 0.0),
                Point::new(40.0, 10.0),
                Point::new(0.0, 10.0)
            ]
        );
    }

    #[test]
    fn flatten_samples_arcs_through_their_extremes() {
        // 上半圆：从 (0,50) 经 (50,0) 到 (100,50)
        let polygon = &flatten(&parse("M0 50 A50 50 0 0 1 100 50"))[0];
        let close = |a: f64, b: f64| (a - b).abs() < 1e-9;
        assert!(close(polygon[0].x, 0.0) && close(polygon[0].y, 50.0));
        let last = polygon[polygon.len() - 1];
        assert!(close(last.x, 100.0) && close(last.y, 50.0));
        let min_y = polygon.iter().map(|point| point.y).fold(f64::MAX, f64::min);
        assert!((min_y - 0.0).abs() < 0.5, "最高点应在 y≈0，实际 {min_y}");
        assert!(polygon.iter().all(|point| point.y <= 50.0 + 1e-9));
        // 走向反过来就是下半圆
        let polygon = &flatten(&parse("M0 50 A50 50 0 0 0 100 50"))[0];
        let max_y = polygon.iter().map(|point| point.y).fold(f64::MIN, f64::max);
        assert!(
            (max_y - 100.0).abs() < 0.5,
            "最低点应在 y≈100，实际 {max_y}"
        );
    }

    #[test]
    fn flatten_keeps_subpaths_apart() {
        let polygons = flatten(&parse("M0 0 H10 V10 H0 Z M20 0 H30 V10 H20 Z"));
        assert_eq!(polygons.len(), 2);
        assert_eq!(polygons[1][0], Point::new(20.0, 0.0));
    }

    #[test]
    fn mirror_variants_match_the_original_flipped() {
        let right = parse("M0 10 L18 10 L18 0 L30 15 L18 30 L18 20 L0 20 Z");
        let mirrored = mirror_x(&right, 30.0);
        for (original, flipped) in right.iter().zip(&mirrored) {
            if let (PathCmd::Line(point), PathCmd::Line(other)) = (original, flipped) {
                assert_eq!(point.x + other.x, 30.0);
                assert_eq!(point.y, other.y);
            }
        }
        // 圆弧的走向反过来：上半圆变下半圆
        let arc = parse("M0 50 A50 50 0 0 1 100 50");
        let flipped = &flatten(&mirror_y(&arc, 100.0))[0];
        let max_y = flipped.iter().map(|point| point.y).fold(f64::MIN, f64::max);
        assert!((max_y - 100.0).abs() < 0.5);
        // 转置：x 与 y 对调，半径也对调
        let ellipse = parse("M0 25 A50 25 0 1 1 0 26");
        assert_eq!(emit(&transpose(&ellipse)), "M25 0 A25 50 0 1 0 26 0");
    }

    #[test]
    fn strict_parsing_tells_broken_paths_apart() {
        assert_eq!(
            parse_strict("M0 0 L10 10 A5 5 0 0 1 20 20 Z").expect("合法"),
            vec![
                PathCmd::Move(Point::ZERO),
                PathCmd::Line(Point::new(10.0, 10.0)),
                PathCmd::Arc {
                    rx: 5.0,
                    ry: 5.0,
                    rotation: 0.0,
                    large: false,
                    sweep: true,
                    to: Point::new(20.0, 20.0)
                },
                PathCmd::Close
            ]
        );
        assert_eq!(parse_strict("").expect("空串"), Vec::new());
        assert_eq!(
            parse_strict("M0 0 X1 1"),
            Err(PathError::UnknownCommand('X'))
        );
        assert_eq!(parse_strict("M0 0 L1"), Err(PathError::MissingArgument));
        assert_eq!(
            parse_strict("M0 0 A5 5 0 0"),
            Err(PathError::MissingArgument)
        );
        assert_eq!(parse_strict("0 0 L1 1"), Err(PathError::MissingCommand));
        // 宽松版停在出错的地方，返回已经解析出的部分
        assert_eq!(emit(&parse("M0 0 L10 10 X1 1 L20 20")), "M0 0 L10 10");
        assert_eq!(emit(&parse("M0 0 L1")), "M0 0");
        assert!(parse("not a path").is_empty());
    }

    #[test]
    fn scale_translate_moves_every_coordinate() {
        let unit = parse_strict("M0.5 0 A0.1 0.25 0 0 1 1 0.5 L0 0.5 Q0.25 0 0.5 0 C0 0 0 0 0 0 Z")
            .expect("合法");
        // x 乘 50 加 5，y 乘 20 加 2；圆弧的两个半径分别缩放，标志不动
        assert_eq!(
            emit(&scale_translate(&unit, 50.0, 20.0, 5.0, 2.0)),
            "M30 2 A5 5 0 0 1 55 12 L5 12 Q17.5 2 30 2 C5 2 5 2 5 2 Z"
        );
        // 原样不动
        assert_eq!(
            emit(&scale_translate(&unit, 1.0, 1.0, 0.0, 0.0)),
            emit(&unit)
        );
    }
}
