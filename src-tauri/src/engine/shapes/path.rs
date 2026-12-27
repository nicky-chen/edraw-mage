//! SVG 路径子集的解析、展平与改写。
//!
//! 内置符号的轮廓一律写成 SVG 路径（单一事实来源）：渲染直接用路径串；命中判定、
//! 周界求交靠把路径展平成多边形；左右 / 上下的镜像变体靠改写命令得到，不用再画一遍。
//!
//! 支持的命令：`M L H V C S Q T A Z`（大小写都认，相对坐标换算成绝对坐标；`S` / `T` 的
//! 反射控制点在解析时就算出来，落成普通的 `C` / `Q`）。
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

/// 展平后的一个子路径：折线顶点，以及它是否以 `Z` 闭合。
///
/// 闭合的子路径首尾相连（描边带回起点那一条线，填充按闭合区域算）；没闭合的只描边，
/// 末点不回到起点——括号、大括号这类线形符号的「末点 → 起点」那条边并不存在，
/// 命中、连接点都不该把它算进去。
#[derive(Debug, Clone, PartialEq)]
pub struct Subpath {
    pub points: Vec<Point>,
    pub closed: bool,
}

impl Subpath {
    /// 画出来的线段；不足两个点就没有线段。
    pub fn segments(&self) -> impl Iterator<Item = (Point, Point)> + '_ {
        let mut segments: Vec<(Point, Point)> = self
            .points
            .windows(2)
            .map(|pair| (pair[0], pair[1]))
            .collect();
        if self.closed {
            if let (Some(first), Some(last)) = (self.points.first(), self.points.last()) {
                if first != last {
                    segments.push((*last, *first));
                }
            }
        }
        segments.into_iter()
    }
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
            let after_exponent = matches!(
                self.pos.checked_sub(1).and_then(|at| self.chars.get(at)),
                Some('e' | 'E')
            );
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

    /// 取圆弧的标志位：按 SVG 语法只占一个字符（`0` 或 `1`），后面可以不隔开就接下一个数。
    fn read_flag(&mut self) -> Result<bool, PathError> {
        match self.peek() {
            Some('0') => {
                self.advance();
                Ok(false)
            }
            Some('1') => {
                self.advance();
                Ok(true)
            }
            Some(other) => Err(PathError::InvalidFlag(other)),
            None => Err(PathError::MissingArgument),
        }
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
    #[error("圆弧的标志位只能是 0 或 1，读到「{0}」")]
    InvalidFlag(char),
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
    // 当前命令里这是不是第一组参数（M 之后的多组参数按 L 处理）
    let mut first = true;
    let mut current = Point::ZERO;
    let mut start = Point::ZERO;
    // 上一段曲线的控制点（绝对坐标）：`S` / `T` 把它按当前点反射成自己的第一个控制点。
    // 两者各记各的：只有上一段是三次曲线（C / S）`S` 才有反射点，只有上一段是二次曲线（Q / T）
    // `T` 才有；其余情况（M / L / H / V / A / Z，或换了曲线种类）按规范取当前点。
    let mut last_cubic_control: Option<Point> = None;
    let mut last_quad_control: Option<Point> = None;

    /// 读一对坐标并按需换算成绝对坐标。
    fn point(cursor: &mut Cursor<'_>, relative: bool, current: Point) -> Option<Point> {
        let x = cursor.read_number()?;
        let y = cursor.read_number()?;
        let point = Point::new(x, y);
        Some(if relative { current.add(point) } else { point })
    }
    /// `last` 按当前点反射（S / T 的隐含控制点）；没有可反射的就取当前点。
    fn reflect(last: Option<Point>, current: Point) -> Point {
        last.map_or(current, |last| {
            Point::new(2.0 * current.x - last.x, 2.0 * current.y - last.y)
        })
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
        // `Z` 不带参数：紧跟的数字没有命令可挂。报错，而不是不读字符地原地打转。
        if op == 'Z' && !first {
            return Err(PathError::MissingCommand);
        }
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
                (last_cubic_control, last_quad_control) = (None, None);
            }
            'L' => {
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Line(point));
                current = point;
                (last_cubic_control, last_quad_control) = (None, None);
            }
            'H' => {
                let x = cursor.read_number().ok_or(PathError::MissingArgument)?;
                current = Point::new(if relative { current.x + x } else { x }, current.y);
                cmds.push(PathCmd::Line(current));
                (last_cubic_control, last_quad_control) = (None, None);
            }
            'V' => {
                let y = cursor.read_number().ok_or(PathError::MissingArgument)?;
                current = Point::new(current.x, if relative { current.y + y } else { y });
                cmds.push(PathCmd::Line(current));
                (last_cubic_control, last_quad_control) = (None, None);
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
                last_cubic_control = Some(control_2);
            }
            'S' => {
                let control_2 =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Cubic(
                    reflect(last_cubic_control, current),
                    control_2,
                    point,
                ));
                last_quad_control = None;
                current = point;
                last_cubic_control = Some(control_2);
            }
            'Q' => {
                let control =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                cmds.push(PathCmd::Quad(control, point));
                current = point;
                last_quad_control = Some(control);
                last_cubic_control = None;
            }
            'T' => {
                let point =
                    point(&mut cursor, relative, current).ok_or(PathError::MissingArgument)?;
                let control = reflect(last_quad_control, current);
                cmds.push(PathCmd::Quad(control, point));
                current = point;
                last_quad_control = Some(control);
                last_cubic_control = None;
            }
            'A' => {
                let rx = cursor.read_number().ok_or(PathError::MissingArgument)?;
                let ry = cursor.read_number().ok_or(PathError::MissingArgument)?;
                let rotation = cursor.read_number().ok_or(PathError::MissingArgument)?;
                let large = cursor.read_flag()?;
                let sweep = cursor.read_flag()?;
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
                (last_cubic_control, last_quad_control) = (None, None);
            }
            'Z' => {
                cmds.push(PathCmd::Close);
                current = start;
                (last_cubic_control, last_quad_control) = (None, None);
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
/// 曲线与圆弧按弦长取样成折线。要知道子路径是不是真的闭合（开放路径的首尾不相连），
/// 用 [`flatten_subpaths`]。
#[cfg_attr(
    not(test),
    expect(
        dead_code,
        reason = "兼容入口：不分闭合与开放，引擎内部已改用 flatten_subpaths"
    )
)]
pub fn flatten(cmds: &[PathCmd]) -> Vec<Vec<Point>> {
    flatten_subpaths(cmds)
        .into_iter()
        .map(|subpath| subpath.points)
        .collect()
}

/// 展平成子路径：带上「是否以 `Z` 闭合」。`Z` 之后接着画是从子路径起点另起一段（SVG 的规定）。
/// 曲线与圆弧按弦长取样成折线。
pub fn flatten_subpaths(cmds: &[PathCmd]) -> Vec<Subpath> {
    let mut subpaths: Vec<Subpath> = Vec::new();
    let mut current: Vec<Point> = Vec::new();
    let mut closed = false;
    let mut position = Point::ZERO;
    let mut start = Point::ZERO;
    // 刚闭合、还没另起一段
    let mut after_close = false;

    fn push_point(current: &mut Vec<Point>, point: Point) {
        if current.last().is_none_or(|last| *last != point) {
            current.push(point);
        }
    }
    fn finish(subpaths: &mut Vec<Subpath>, current: &mut Vec<Point>, closed: bool) {
        if current.len() > 1 {
            subpaths.push(Subpath {
                points: std::mem::take(current),
                closed,
            });
        }
        current.clear();
    }

    for cmd in cmds {
        match *cmd {
            PathCmd::Move(point) => {
                finish(&mut subpaths, &mut current, closed);
                closed = false;
                push_point(&mut current, point);
                position = point;
                start = point;
                after_close = false;
            }
            PathCmd::Line(point) => {
                if after_close {
                    finish(&mut subpaths, &mut current, closed);
                    closed = false;
                    after_close = false;
                    push_point(&mut current, start);
                }
                push_point(&mut current, position);
                push_point(&mut current, point);
                position = point;
            }
            PathCmd::Quad(control, point) => {
                if after_close {
                    finish(&mut subpaths, &mut current, closed);
                    closed = false;
                    after_close = false;
                    push_point(&mut current, start);
                }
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
                if after_close {
                    finish(&mut subpaths, &mut current, closed);
                    closed = false;
                    after_close = false;
                    push_point(&mut current, start);
                }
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
                if after_close {
                    finish(&mut subpaths, &mut current, closed);
                    closed = false;
                    after_close = false;
                    push_point(&mut current, start);
                }
                push_point(&mut current, position);
                for point in arc_points(position, rx, ry, rotation, large, sweep, to) {
                    push_point(&mut current, point);
                }
                position = to;
            }
            PathCmd::Close => {
                closed = true;
                position = start;
                after_close = true;
            }
        }
    }
    finish(&mut subpaths, &mut current, closed);
    subpaths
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

/// 弧的取样弦高上限（pt）：弦高超过它的弧按它细分，周界与连接点不会落在离弧太远的弦上。
const ARC_SAGITTA: f64 = 0.1;
/// 一段弧最多的取样段数（半径大得离谱时封顶）。
const ARC_MAX_STEPS: usize = 2048;

/// 椭圆弧的圆心参数化：按 SVG 规范 F.6.5 由「端点 + 半径」换出圆心与起止角。
///
/// 坐标系与 SVG 一致（y 轴向下），各步的旋转矩阵照规范原文：端点差转到椭圆坐标系用
/// `(cos φ, sin φ; −sin φ, cos φ)`，转回用户坐标用它的逆 `(cos φ, −sin φ; sin φ, cos φ)`，
/// 并且加在用户坐标的圆心上。两处只要有一处符号反了，带倾角的弧就会画到另一侧。
struct EllipseArc {
    rx: f64,
    ry: f64,
    cos: f64,
    sin: f64,
    /// 圆心（用户坐标）。
    center: Point,
    /// 起点、终点的参数角（度）。
    theta_1: f64,
    theta_2: f64,
    /// 命令里给的终点。
    to: Point,
}

impl EllipseArc {
    /// 两端重合（弧省略）、半径为 0（按直线连到终点）或数字不是有限数时返回 `None`。
    fn from_endpoints(
        from: Point,
        mut rx: f64,
        mut ry: f64,
        rotation: f64,
        large: bool,
        sweep: bool,
        to: Point,
    ) -> Option<Self> {
        let numbers = [from.x, from.y, to.x, to.y, rx, ry, rotation];
        if numbers.iter().any(|value| !value.is_finite()) || from == to || rx == 0.0 || ry == 0.0 {
            return None;
        }
        rx = rx.abs();
        ry = ry.abs();
        let (sin, cos) = rotation.to_radians().sin_cos();
        // (1)–(2) 端点差的一半，转到（去掉倾角的）椭圆坐标系
        let dx = (from.x - to.x) / 2.0;
        let dy = (from.y - to.y) / 2.0;
        let x1 = cos * dx + sin * dy;
        let y1 = -sin * dx + cos * dy;
        // (3) 半径太小就等比放大到恰好能过两端点
        let lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
        if lambda > 1.0 {
            let scale = lambda.sqrt();
            rx *= scale;
            ry *= scale;
        }
        // (4)–(5) 圆心：先在椭圆坐标系里取，转回用户坐标后平移到两端点的中点
        let sign = if large == sweep { -1.0 } else { 1.0 };
        let numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
        let denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
        let coefficient = sign * (numerator / denominator).max(0.0).sqrt();
        let cx = coefficient * rx * y1 / ry;
        let cy = coefficient * -ry * x1 / rx;
        let center = Point::new(
            cos * cx - sin * cy + (from.x + to.x) / 2.0,
            sin * cx + cos * cy + (from.y + to.y) / 2.0,
        );
        // (6) 起止角：按走向把扫过的角度折到对应的那一半（顺时针为正）
        let bearing = |x: f64, y: f64| y.atan2(x).to_degrees();
        let theta_1 = bearing((x1 - cx) / rx, (y1 - cy) / ry);
        let mut delta = bearing((-x1 - cx) / rx, (-y1 - cy) / ry) - theta_1;
        if !sweep && delta > 0.0 {
            delta -= 360.0;
        } else if sweep && delta < 0.0 {
            delta += 360.0;
        }
        Some(Self {
            rx,
            ry,
            cos,
            sin,
            center,
            theta_1,
            theta_2: theta_1 + delta,
            to,
        })
    }

    /// 参数角（度）处的点：椭圆坐标系里的点转回用户坐标。
    fn point(&self, theta: f64) -> Point {
        let radians = theta.to_radians();
        let (x, y) = (self.rx * radians.cos(), self.ry * radians.sin());
        Point::new(
            self.center.x + self.cos * x - self.sin * y,
            self.center.y + self.sin * x + self.cos * y,
        )
    }

    /// 弧上除起点外的取样点（含终点）：每段不超过 `step` 度、至少两段，弦高不超过
    /// [`ARC_SAGITTA`]；终点用命令里给的坐标。
    fn sample(&self, step: f64) -> Vec<Point> {
        let sweep = (self.theta_2 - self.theta_1).abs();
        // 步长 α 的弦高是 r·(1 − cos(α / 2))；留 2% 余量给取整与浮点误差
        let radius = self.rx.max(self.ry);
        let fine = if radius > ARC_SAGITTA {
            2.0 * (1.0 - 0.98 * ARC_SAGITTA / radius).acos().to_degrees()
        } else {
            step
        };
        let step = fine.min(step).max(sweep / ARC_MAX_STEPS as f64);
        let steps = ((sweep / step).ceil() as usize).clamp(2, ARC_MAX_STEPS);
        let mut points: Vec<Point> = (1..steps)
            .map(|index| {
                self.point(
                    self.theta_1 + (self.theta_2 - self.theta_1) * index as f64 / steps as f64,
                )
            })
            .collect();
        points.push(self.to);
        points
    }
}

/// 椭圆弧上的取样点（不含起点，含终点）。按 SVG 规范 F.6.5 把「端点 + 半径」换成圆心，
/// 再沿角度取样；两端重合或半径退化成 0 时直接连到终点。
fn arc_points(
    from: Point,
    rx: f64,
    ry: f64,
    rotation: f64,
    large: bool,
    sweep: bool,
    to: Point,
) -> Vec<Point> {
    match EllipseArc::from_endpoints(from, rx, ry, rotation, large, sweep, to) {
        // 每 12° 一段
        Some(arc) => arc.sample(12.0),
        None => vec![to],
    }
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
/// 半径这样缩放只对不带倾角的圆弧成立——带倾角的弧在两个方向缩放得不一样时会歪，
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

/// 只在相邻直线的交点切圆弧。每段最多让出一半，避免短边上的切点越过彼此。
pub(crate) fn round_corners(d: &str, r: f64) -> String {
    use PathCmd::*;
    if !r.is_finite() || r <= 0. {
        return d.into();
    }
    let Ok(sub) = parse_strict(d) else {
        return d.into();
    };
    let mut out = Vec::new();
    // 曲线、跨线弧和断口保持原样，只替换一对直线之间的顶点。
    let mut start = 0;
    while start < sub.len() {
        let end = sub[start + 1..]
            .iter()
            .position(|c| matches!(c, Move(_)))
            .map_or(sub.len(), |i| start + i + 1);
        let mut part = &sub[start..end];
        start = end;
        let closed = matches!(part.last(), Some(Close));
        if closed {
            part = &part[..part.len() - 1];
        }
        let endpoint = |c: &PathCmd| match *c {
            Move(p) | Line(p) | Quad(_, p) | Cubic(_, _, p) | Arc { to: p, .. } => p,
            Close => Point::ZERO,
        };
        if closed && part.len() > 1 && matches!(part.last(),Some(Line(p)) if *p==endpoint(&part[0]))
        {
            part = &part[..part.len() - 1];
        }
        let n = part.len();
        for (i, &cmd) in part.iter().enumerate() {
            let next = &part[(i + 1) % n];
            if n < 3
                || (!closed && (i == 0 || i + 1 == n))
                || !matches!(cmd, Move(_) | Line(_))
                || !matches!(next, Line(_) | Move(_))
            {
                out.push(cmd);
                continue;
            }
            let p = endpoint(&cmd);
            let a = endpoint(&part[(i + n - 1) % n]).sub(p);
            let b = endpoint(next).sub(p);
            let angle = a.cross(b).atan2(a.dot(b));
            let tangent = (angle.abs() * 0.5).tan();
            if !(1e-6..1e6).contains(&tangent) {
                out.push(cmd);
                continue;
            }
            let cut = (r / tangent).min(a.length().min(b.length()) * 0.5);
            let lead = if i == 0 { Move } else { Line };
            out.push(lead(p.add(a.scale(cut / a.length()))));
            let radius = cut * tangent;
            out.push(Arc {
                rx: radius,
                ry: radius,
                rotation: 0.,
                large: false,
                sweep: angle < 0.,
                to: p.add(b.scale(cut / b.length())),
            });
        }
        if closed {
            out.push(Close);
        }
    }
    emit(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn round_trip(d: &str) -> String {
        emit(&parse(d))
    }

    fn close(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    fn assert_point(actual: Point, x: f64, y: f64) {
        assert!(
            close(actual.x, x) && close(actual.y, y),
            "{actual:?} ≠ ({x}, {y})"
        );
    }

    /// 点到子路径（已画出的线段）的最近点与距离。
    fn nearest_on(subpath: &Subpath, point: Point) -> (Point, f64) {
        let mut best = (Point::ZERO, f64::INFINITY);
        for (a, b) in subpath.segments() {
            let candidate = crate::engine::geom::hit::closest_point_on_segment(point, a, b);
            let distance = point.dist(candidate);
            if distance < best.1 {
                best = (candidate, distance);
            }
        }
        best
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
    fn arc_flags_are_single_characters() {
        // 两个标志连写、标志后面直接接坐标：`0110 10 10` 是 large=0、sweep=1、(10, 10)
        assert_eq!(
            round_trip("M0 0 a5 5 0 0110 10 10"),
            "M0 0 A5 5 0 0 1 10 10"
        );
        assert_eq!(round_trip("M0 0 a5 5 0 1010 10"), "M0 0 A5 5 0 1 0 10 10");
        // 标志之间用逗号或空格隔开，标志与坐标之间用逗号
        assert_eq!(round_trip("M0 0 a5 5 0 0,1 10 10"), "M0 0 A5 5 0 0 1 10 10");
        assert_eq!(round_trip("M0 0 a5,5 0 0 1,10 10"), "M0 0 A5 5 0 0 1 10 10");
        // 隐式重复：第一组的 y 后面直接接第二组的命令字母或半径
        assert_eq!(
            round_trip("M0 0 a5 5 0 0110 10a5 5 0 1010 -10"),
            "M0 0 A5 5 0 0 1 10 10 A5 5 0 1 0 20 0"
        );
        assert_eq!(
            round_trip("M0 0 a5 5 0 0110 10 5 5 0 1010 -10"),
            "M0 0 A5 5 0 0 1 10 10 A5 5 0 1 0 20 0"
        );
        // 末位数字归哪个数：`012 10 10` 是 sweep=1、x=2、y=10；`01.5 10` 是 x=0.5（与浏览器内核一致）
        assert_eq!(round_trip("M0 0 a5 5 0 012 10 10"), "M0 0 A5 5 0 0 1 2 10");
        assert_eq!(round_trip("M0 0 a5 5 0 01.5 10"), "M0 0 A5 5 0 0 1 0.5 10");
        // 标志连写后多出来一个数：它成了下一组的半径，后面就缺参数——严格解析报错而不是悄悄吞掉
        assert_eq!(
            parse_strict("M0 0 a5 5 0 0110 10 10 L30 30"),
            Err(PathError::MissingArgument)
        );
        // 标志位不是 0 / 1 就报错，不再当成任意数字
        assert_eq!(
            parse_strict("M0 0 a5 5 0 2 1 10 10"),
            Err(PathError::InvalidFlag('2'))
        );
        assert_eq!(
            parse_strict("M0 0 a5 5 0 -1 10 10"),
            Err(PathError::InvalidFlag('-'))
        );
        // 缺一个标志
        assert_eq!(
            parse_strict("M0 0 a5 5 0 1 10"),
            Err(PathError::MissingArgument)
        );
    }

    #[test]
    fn smooth_curves_reflect_the_previous_control_point() {
        // S：第一个控制点是上一段 C 的第二个控制点 (10, 20) 按当前点 (20, 20) 的反射 → (30, 20)
        assert_eq!(
            round_trip("M0 0 C0 10 10 20 20 20 S40 0 40 10"),
            "M0 0 C0 10 10 20 20 20 C30 20 40 0 40 10"
        );
        // 连续的 S：每一段反射的是上一段自己的第二个控制点
        assert_eq!(
            round_trip("M0 0 C0 10 10 20 20 20 S40 0 40 10 40 30 20 40"),
            "M0 0 C0 10 10 20 20 20 C30 20 40 0 40 10 C40 20 40 30 20 40"
        );
        // 相对坐标：反射点与终点都换算成绝对坐标
        assert_eq!(
            round_trip("M0 0 C0 10 10 20 20 20 s20 -20 20 -10"),
            "M0 0 C0 10 10 20 20 20 C30 20 40 0 40 10"
        );
        // 上一段不是曲线（或没有上一段）：第一个控制点就是当前点
        assert_eq!(round_trip("M0 0 S10 10 20 20"), "M0 0 C0 0 10 10 20 20");
        assert_eq!(
            round_trip("M0 0 L20 20 S30 20 40 10"),
            "M0 0 L20 20 C20 20 30 20 40 10"
        );
        // C 之后经过 L：反射点作废
        assert_eq!(
            round_trip("M0 0 C0 10 10 20 20 20 L30 10 S50 0 50 10"),
            "M0 0 C0 10 10 20 20 20 L30 10 C30 10 50 0 50 10"
        );
        // T：控制点是上一段 Q 的控制点 (10, 0) 按当前点 (20, 20) 的反射 → (30, 40)
        assert_eq!(
            round_trip("M0 0 Q10 0 20 20 T40 40"),
            "M0 0 Q10 0 20 20 Q30 40 40 40"
        );
        // 连续的 T：反射的是上一段实际用的控制点
        assert_eq!(
            round_trip("M0 0 Q10 0 20 20 T40 40 60 20"),
            "M0 0 Q10 0 20 20 Q30 40 40 40 Q50 40 60 20"
        );
        // 上一段不是二次曲线：控制点就是当前点（退化成直线）
        assert_eq!(round_trip("M0 0 T20 20"), "M0 0 Q0 0 20 20");
        assert_eq!(
            round_trip("M0 0 C0 10 10 20 20 20 T40 0"),
            "M0 0 C0 10 10 20 20 20 Q20 20 40 0"
        );
        // Q 的控制点不能给 S 用、C 的不能给 T 用
        assert_eq!(
            round_trip("M0 0 Q10 0 20 20 S30 0 40 0"),
            "M0 0 Q10 0 20 20 C20 20 30 0 40 0"
        );
        // 展平结果与手写的显式控制点一致，并且确实落在曲线上
        let smooth = flatten_subpaths(&parse("M0 0 Q0 50 50 50 T100 0"));
        let explicit = flatten_subpaths(&parse("M0 0 Q0 50 50 50 Q100 50 100 0"));
        assert_eq!(smooth, explicit);
        assert!(!smooth[0].closed);
        assert_point(smooth[0].points[smooth[0].points.len() - 1], 100.0, 0.0);
    }

    #[test]
    fn numbers_after_close_are_an_error_instead_of_a_hang() {
        // Z 不带参数：后面悬着的数字报错（旧实现在这里不读字符、无限压 Close）
        assert_eq!(
            parse_strict("M0 0 L10 0 Z 0 0"),
            Err(PathError::MissingCommand)
        );
        assert_eq!(parse_strict("M0 0 Z5"), Err(PathError::MissingCommand));
        assert_eq!(parse_strict("M0 0 Z,0"), Err(PathError::MissingCommand));
        // Z 之后接新命令（可以不带空格）照常
        assert_eq!(round_trip("M0 0 ZM5 5L6 6"), "M0 0 Z M5 5 L6 6");
        // 宽松解析停在出错处，只带回之前的部分
        assert_eq!(emit(&parse("M0 0 L10 0 Z 0 0")), "M0 0 L10 0 Z");
    }

    #[test]
    fn malformed_input_reports_an_error_and_never_panics() {
        // 各种残缺、怪异的写法：要么报错，要么宽松解析只带回合法的前缀；不 panic、不挂起
        let junk = [
            "",
            " ",
            ",",
            "M",
            "M0",
            "M0 0 L",
            "M0 0 C1 2 3",
            "M0 0 Q1",
            "M0 0 S1",
            "M0 0 T",
            "M0 0 A1 1",
            "M0 0 A1 1 0 0",
            "M0 0 A1 1 0 0 1",
            "M0 0 A1 1 0 0 1 1",
            "M. .",
            "M+ -",
            "M1e 5",
            "M-e5 5",
            "M0 0 L1e999 0",
            "M0 0 X1 1",
            "0 0 L1 1",
            "M0 0 L1 1 Z 5",
            "M0 0 L1 1 ..5 .5",
            "M0 0 H5 V",
            "m",
            "z",
            "M0 0 e",
            "M0 0 \u{e9}",
            "M0 0 L1 1 -",
            "M- -",
            "M0 0 a-5 -5 0 0 1 10 10",
            "M0 0 a1e999 5 0 0 1 10 10",
        ];
        for d in junk {
            // 严格解析要么整串通过、要么报错（不 panic）；通过的一定能展平；宽松解析不挂起
            if let Ok(cmds) = parse_strict(d) {
                let _ = flatten_subpaths(&cmds);
            }
            let _ = emit(&parse(d));
        }
        // 空白与孤立的逗号等同于空路径
        assert_eq!(parse_strict(" , "), Ok(Vec::new()));
        // 残缺的参数一律报缺少参数
        for d in [
            "M",
            "M0",
            "M0 0 L",
            "M0 0 C1 2 3",
            "M0 0 Q1",
            "M0 0 S1",
            "M0 0 T",
            "M0 0 A1 1",
        ] {
            assert_eq!(parse_strict(d), Err(PathError::MissingArgument), "{d:?}");
        }
        assert!(
            parse_strict("M0 0 L1e999 0").is_ok(),
            "无穷大交给调用方按需要拒收"
        );
        // 展平含无穷大的坐标也不 panic
        let _ = flatten(&parse("M0 0 L1e999 0 L0 1e999 A1e999 1e999 0 0 1 5 5"));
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
    fn flatten_tells_closed_subpaths_from_open_ones() {
        // 闭合：带回到起点的那条线
        let closed = &flatten_subpaths(&parse("M0 0 H40 V10 H0 Z"))[0];
        assert!(closed.closed);
        assert_eq!(closed.segments().count(), 4);
        // 开放：末点不回到起点，括号只有三条线
        let open = &flatten_subpaths(&parse("M30 0 H0 V100 H30"))[0];
        assert!(!open.closed);
        let segments: Vec<(Point, Point)> = open.segments().collect();
        assert_eq!(segments.len(), 3);
        assert_eq!(
            segments[2],
            (Point::new(0.0, 100.0), Point::new(30.0, 100.0))
        );
        // 最近点落在在线段上，而不是只取顶点
        assert_point(nearest_on(open, Point::new(-3.0, 40.0)).0, 0.0, 40.0);
        assert!((nearest_on(open, Point::new(-3.0, 40.0)).1 - 3.0).abs() < 1e-9);
        // 末点恰好回到起点但没有 Z：仍是开放的子路径（SVG 的描边不含这条线）
        let ends_meet = &flatten_subpaths(&parse("M0 0 L10 0 L10 10 L0 0"))[0];
        assert!(!ends_meet.closed);
        assert_eq!(ends_meet.segments().count(), 3);
        // Z 之后接着画：从子路径起点另起一段
        let after = flatten_subpaths(&parse("M0 0 L10 0 Z L0 10"));
        assert_eq!(after.len(), 2);
        assert!(after[0].closed);
        assert!(!after[1].closed);
        assert_eq!(after[1].points[0], Point::new(0.0, 0.0));
        assert_eq!(after[1].points[1], Point::new(0.0, 10.0));
        // 只有一个点的子路径（M0 0 Z）画不出线：丢弃
        assert!(flatten_subpaths(&parse("M5 5 Z")).is_empty());
    }

    #[test]
    fn flatten_keeps_subpaths_apart() {
        let d = "M0 0 H10 V10 H0 Z M20 0 H30 V10 H20 Z";
        let subpaths = flatten_subpaths(&parse(d));
        assert_eq!(subpaths.len(), 2);
        assert!(subpaths.iter().all(|subpath| subpath.closed));
        assert_eq!(subpaths[1].points[0], Point::new(20.0, 0.0));
        // 兼容入口不带闭合标记，但同样两段分开：前一段的末点不连到后一段的起点
        let polygons = flatten(&parse(d));
        assert_eq!(polygons.len(), 2);
        assert_eq!(polygons[1][0], Point::new(20.0, 0.0));
        assert_eq!(polygons[0].last(), Some(&Point::new(0.0, 10.0)));
    }

    #[test]
    fn flatten_samples_arcs_through_their_extremes() {
        // 上半圆：从 (0,50) 经 (50,0) 到 (100,50)
        let polygon = &flatten(&parse("M0 50 A50 50 0 0 1 100 50"))[0];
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
    fn arc_chords_stay_close_to_the_true_arc_regardless_of_size() {
        // 半径 1000 的整圆：每一段的弦高不超过 ARC_SAGITTA（固定 12° 时会差到 1.37）
        let polygon = &flatten(&parse(
            "M0 1000 A1000 1000 0 1 1 2000 1000 A1000 1000 0 1 1 0 1000 Z",
        ))[0];
        let center = Point::new(1000.0, 1000.0);
        for pair in polygon.windows(2) {
            let (a, b) = (pair[0], pair[1]);
            let mid = a.lerp(b, 0.5);
            let sagitta = 1000.0 - mid.dist(center);
            assert!(sagitta <= ARC_SAGITTA + 1e-9, "弦高 {sagitta}");
        }
        // 每段约 1.6°：两段半圆各约 112 段（固定 12° 时整圆只有 30 段）
        assert!(
            polygon.len() >= 200 && polygon.len() <= 260,
            "{}",
            polygon.len()
        );
        // 小弧不至于取太密：半径 50 的半圆按弦高 0.1 算约 25 段（起点 + 取样点），且不少于按 12° 算的 16 个
        let small = &flatten(&parse("M0 50 A50 50 0 0 1 100 50"))[0];
        assert!(small.len() >= 16 && small.len() <= 32, "{}", small.len());
        // 终点用命令里的坐标
        let last = small[small.len() - 1];
        assert_eq!(last, Point::new(100.0, 50.0));
    }

    #[test]
    fn rotated_arcs_match_the_browser_rendering() {
        // 对照值取自浏览器内核对同一条路径的 getPointAtLength / getTotalLength（等弧长 8 分点，
        // headless Chrome 实测，保留 3 位小数）。逐条核对：弧长对得上，每个等分点都落在折线附近。
        // 旧实现在倾角 ≠ 0 时把弧画到了另一侧：弧长差到 7%–38%，等分点偏出几十个单位。
        let check = |from: (f64, f64),
                     rx: f64,
                     ry: f64,
                     rotation: f64,
                     large: bool,
                     sweep: bool,
                     to: (f64, f64),
                     length: f64,
                     samples: &str| {
            let (from, to) = (Point::new(from.0, from.1), Point::new(to.0, to.1));
            let label = format!("rx {rx} ry {ry} rot {rotation} large {large} sweep {sweep}");
            let points = arc_points(from, rx, ry, rotation, large, sweep, to);
            assert_eq!(points.last(), Some(&to), "{label}：终点要用命令里的坐标");
            let mut polyline = vec![from];
            polyline.extend(points.iter().copied());
            let arc = Subpath {
                points: polyline,
                closed: false,
            };
            // 折线是弦，只会比曲线短一点点
            let total: f64 = arc.segments().map(|(a, b)| a.dist(b)).sum();
            assert!(
                (length * 0.998..length * 1.002).contains(&total),
                "{label}：折线长 {total}，浏览器 {length}"
            );
            for sample in samples.split(" ; ") {
                let (x, y) = sample.split_once(' ').expect("x y");
                let target = Point::new(x.parse().expect("x"), y.parse().expect("y"));
                let nearest = nearest_on(&arc, target).1;
                assert!(
                    nearest < 0.2,
                    "{label}：浏览器点 {target:?} 离折线 {nearest}"
                );
            }
        };
        check((0.0, 0.0), 50.0, 30.0, 0.0, false, true, (100.0, 50.0), 166.166,
             "0 0 ; 18.535 -9.197 ; 38.821 -13.472 ; 59.559 -13.633 ; 79.913 -9.692 ; 98.668 -0.937 ; 112.548 14.189 ; 113.217 34.326 ; 100 50");
        check((0.0, 0.0), 50.0, 30.0, 30.0, false, true, (100.0, 50.0), 143.164,
             "0 0 ; 12.246 -12.373 ; 29.737 -15.421 ; 47.348 -12.542 ; 63.877 -5.765 ; 78.788 4.079 ; 91.317 16.801 ; 99.835 32.438 ; 100 50");
        check((0.0, 0.0), 50.0, 30.0, 30.0, true, false, (100.0, 50.0), 143.187,
             "0 0 ; 0.158 17.564 ; 8.675 33.205 ; 21.205 45.930 ; 36.118 55.776 ; 52.651 62.554 ; 70.265 65.432 ; 87.758 62.380 ; 100 50");
        check((0.0, 0.0), 50.0, 30.0, -30.0, false, false, (100.0, 50.0), 213.512,
             "0 0 ; -16.998 20.480 ; -26.337 45.261 ; -19.984 70.452 ; 2.618 83.680 ; 29.152 84.569 ; 54.960 78.001 ; 78.858 66.215 ; 100 50");
        check((0.0, 0.0), 50.0, 30.0, 90.0, false, true, (100.0, 50.0), 222.123,
             "0 0 ; 7.927 -26.542 ; 23.128 -49.590 ; 47.368 -61.916 ; 72.979 -53.135 ; 89.807 -31.299 ; 98.967 -5.165 ; 102.192 22.366 ; 100 50");
        check((0.0, 0.0), 50.0, 30.0, 45.0, true, true, (60.0, 80.0), 129.903,
             "0 0 ; 15.953 -1.504 ; 31.300 3.608 ; 44.912 12.403 ; 56.490 23.752 ; 65.605 37.154 ; 71.194 52.339 ; 70.630 68.385 ; 60 80");
        check((10.0, 10.0), 80.0, 20.0, 30.0, false, true, (10.0, 90.0), 300.111,
             "10 10 ; 42.525 28.678 ; 73.660 49.588 ; 102.829 73.149 ; 127.584 101.178 ; 115.607 126.234 ; 78.838 119.573 ; 43.753 106.351 ; 10 90");
        check((0.0, 0.0), 20.0, 60.0, 15.0, true, true, (90.0, 30.0), 316.611,
             "0 0 ; 12.277 -37.608 ; 28.548 -73.656 ; 50.577 -106.427 ; 84.449 -121.307 ; 101.902 -87.355 ; 103.326 -47.874 ; 98.705 -8.592 ; 90 30");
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
