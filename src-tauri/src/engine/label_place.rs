//! 连接线标注的落位（标注找空位）：在路线上找一段放得下标注的地方，横段先放线上方、竖段先放
//! 右侧，那一侧被挡（图形、别的标注、别的线）就换另一侧，两侧都被挡就沿着这段线往两头挪一挪，
//! 都不行才贴在线上。只算位置，不排版。
use super::geom::{Bounds, Point};

/// 标注块离拐点的余量（pt）：标注不骑在拐角上；在路线的两端还要再加上箭头的长度。
pub const BEND_MARGIN: f64 = 4.0;
/// 竖直落差不超过横向的这么多倍就算横段（约 8.5°），反过来算竖段；其余是斜段。
const SLOPE: f64 = 0.15;
/// 判定「被挡」时矩形四边各收掉这么多：擦到边不算。
const TOUCH: f64 = 1.0;

/// 标注块（文字加内边距）的大小。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LabelSize {
    pub width: f64,
    pub height: f64,
}

/// 标注相对所在线段的位置。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Side {
    Above,
    Below,
    Right,
    Left,
    /// 贴在线上（斜段，或两侧都被挡）。
    Center,
}

/// 路线上合并在一条直线上的相邻点之后的「一段」：起止点与它在整条路线上的弧长区间。
#[derive(Debug, Clone, Copy, PartialEq)]
struct Span {
    a: Point,
    b: Point,
    from: f64,
    to: f64,
}

/// 一条线的各段：共线且同向的相邻点并成一段（曲线摊平后近于直线的那一串照样算一段）。
fn spans(points: &[Point]) -> Vec<Span> {
    let mut spans: Vec<Span> = Vec::new();
    let mut from = 0.0;
    for pair in points.windows(2) {
        let (a, b) = (pair[0], pair[1]);
        let length = a.dist(b);
        if length <= f64::EPSILON {
            continue;
        }
        match spans.last_mut() {
            // 同向（方向的两个分量都相差不到 1e-3）就接在上一段后面
            Some(last)
                if last.direction().is_some_and(|dir| {
                    (dir.x * length - (b.x - a.x)).abs() < 1e-3 * length
                        && (dir.y * length - (b.y - a.y)).abs() < 1e-3 * length
                }) =>
            {
                last.b = b;
                last.to = from + length;
            }
            _ => spans.push(Span {
                a,
                b,
                from,
                to: from + length,
            }),
        }
        from += length;
    }
    spans
}

impl Span {
    /// 这一段的单位方向（压成一点时没有）。
    fn direction(&self) -> Option<Point> {
        let length = self.a.dist(self.b);
        (length > f64::EPSILON).then(|| self.b.sub(self.a).scale(1.0 / length))
    }
    fn horizontal(&self) -> bool {
        (self.b.y - self.a.y).abs() <= (self.b.x - self.a.x).abs() * SLOPE
    }
    fn vertical(&self) -> bool {
        (self.b.x - self.a.x).abs() <= (self.b.y - self.a.y).abs() * SLOPE
    }
    fn diagonal(&self) -> bool {
        !self.vertical() && !self.horizontal()
    }
    /// 沿着这一段放标注要占的长度：横段是标注的宽、竖段是高。
    fn extent(&self, size: LabelSize) -> f64 {
        if self.horizontal() {
            size.width
        } else if self.vertical() {
            size.height
        } else {
            0.0
        }
    }
}

/// 标注块的中心落在线上的这一点：弧长 `along` 处。
fn point_at(spans: &[Span], along: f64) -> Point {
    let Some(span) = spans.iter().find(|span| along <= span.to) else {
        return spans
            .last()
            .map(|span| span.b)
            .unwrap_or(Point::new(0.0, 0.0));
    };
    let t = if span.to > span.from {
        ((along - span.from) / (span.to - span.from)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    span.a.lerp(span.b, t)
}

/// 弧长 `along` 落在哪一段。
fn segment_at(spans: &[Span], along: f64) -> usize {
    spans
        .iter()
        .position(|span| along <= span.to)
        .unwrap_or(spans.len().saturating_sub(1))
}

/// 标注块在线上的锚点，以及底下那一段是横是竖。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Anchor {
    pub point: Point,
    /// 竖段为真；横段与斜段都是假（标注先放线上方）。
    pub vertical: bool,
}

impl Anchor {
    /// 标注块（文档坐标）放在这一段的 `side` 侧、离线 `gap`。
    pub fn block(self, side: Side, size: LabelSize, gap: f64) -> Bounds {
        let Point { x, y } = self.point;
        let (w, h) = (size.width, size.height);
        match side {
            Side::Above => Bounds::from_rect(x - w / 2.0, y - gap - h, w, h),
            Side::Below => Bounds::from_rect(x - w / 2.0, y + gap, w, h),
            Side::Right => Bounds::from_rect(x + gap, y - h / 2.0, w, h),
            Side::Left => Bounds::from_rect(x - gap - w, y - h / 2.0, w, h),
            Side::Center => Bounds::from_rect(x - w / 2.0, y - h / 2.0, w, h),
        }
    }
}

/// 标注块在线上的落点，连同这一段落点的可用区间（弧长）。
struct Spot {
    index: usize,
    along: f64,
    room: Option<(f64, f64)>,
}

/// 标注块在线上的落点。先看弧长中点所在的那一段放不放得下（离两端的拐点各留
/// [`BEND_MARGIN`]，路线两端再加上箭头 [`arrows`] 的长度）；放不下就挪到最近的一段放得下的
/// （按到原中点的距离）。都放不下就留在中点上。
fn spot(points: &[Point], size: LabelSize, arrows: [f64; 2]) -> Spot {
    let spans = spans(points);
    let Some(last) = spans.last() else {
        return Spot {
            index: 0,
            along: 0.0,
            room: None,
        };
    };
    let middle = last.to / 2.0;
    let room = |index: usize| -> Option<(f64, f64)> {
        let span = &spans[index];
        // 斜段没有可骑的拐角：整段都行
        if span.diagonal() {
            return Some((span.from, span.to));
        }
        let lead = BEND_MARGIN + if index == 0 { arrows[0] } else { 0.0 };
        let tail = BEND_MARGIN
            + if index + 1 == spans.len() {
                arrows[1]
            } else {
                0.0
            };
        (span.to - span.from - lead - tail >= span.extent(size)).then(|| {
            (
                span.from + lead + span.extent(size) / 2.0,
                span.to - tail - span.extent(size) / 2.0,
            )
        })
    };
    let here = segment_at(&spans, middle);
    match room(here) {
        Some(range) => Spot {
            index: here,
            along: middle.clamp(range.0, range.1),
            room: Some(range),
        },
        None => {
            // 挪到最近的一段放得下的：比的是那一段可用区间的中点离原中点多远
            let center = point_at(&spans, middle);
            let nearest = spans
                .iter()
                .enumerate()
                .filter_map(|(index, _)| room(index).map(|(from, to)| (index, (from + to) / 2.0)))
                .min_by(|a, b| {
                    point_at(&spans, a.1)
                        .dist(center)
                        .partial_cmp(&point_at(&spans, b.1).dist(center))
                        .unwrap_or(std::cmp::Ordering::Equal)
                });
            match nearest {
                Some((index, along)) => Spot {
                    index,
                    along,
                    room: room(index),
                },
                None => Spot {
                    index: here,
                    along: middle,
                    room: None,
                },
            }
        }
    }
}

/// 标注的落位：锚点（线上的点、底下那一段是横是竖）与放在哪一侧。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Placement {
    pub anchor: Anchor,
    pub side: Side,
}

impl Placement {
    /// 标注块（文档坐标）。
    pub fn block(self, size: LabelSize, gap: f64) -> Bounds {
        self.anchor.block(self.side, size, gap)
    }
}

/// 两侧都被挡时沿着这段线试几个落点：可用区间里等分的份数（含两端）。
const SLIDES: usize = 4;

/// 标注的落位。`points` 是摊平后的路线；`curve` 为真表示它是曲线摊平出来的（顶点不是拐角）：
/// 锚点就落在弧长中点、不挪。折线先按 [`BEND_MARGIN`] 与箭头找放得下的段（见 [`Spot`]）；
/// 横段（和斜段）先放线上方、再下方，竖段先 `preferred`（右侧，或者绕到两端左侧时的左外侧）、
/// 再另一侧；两侧都被挡就在这段的可用区间里挪一挪（离原落点近的先试）；都不行贴在线上，
/// 线上也放不下就放原落点的首选一侧。`blocked` 报一个矩形（文档坐标，已收边）里有没有东西。
pub fn seek(
    points: &[Point],
    size: LabelSize,
    gap: f64,
    arrows: [f64; 2],
    preferred: Side,
    curve: bool,
    blocked: &dyn Fn(Bounds) -> bool,
) -> Placement {
    let spans = spans(points);
    let spot = if curve {
        let middle = spans.last().map_or(0.0, |span| span.to / 2.0);
        Spot {
            index: segment_at(&spans, middle),
            along: middle,
            room: None,
        }
    } else {
        spot(points, size, arrows)
    };
    let anchor_at = |along: f64| Anchor {
        point: point_at(&spans, along),
        vertical: spans[spot.index].vertical() && !spans[spot.index].horizontal(),
    };
    let (first, second) = match preferred {
        Side::Left => (Side::Left, Side::Right),
        _ if anchor_at(spot.along).vertical => (Side::Right, Side::Left),
        _ => (Side::Above, Side::Below),
    };
    // 落点：先是原落点，再沿可用区间挪（离原落点近的先试）
    let mut alongs = vec![spot.along];
    if let Some((from, to)) = spot.room.filter(|(from, to)| to - from > 1e-6) {
        let mut others: Vec<f64> = (0..=SLIDES)
            .map(|k| from + (to - from) * k as f64 / SLIDES as f64)
            .filter(|along| (*along - spot.along).abs() > 1e-6)
            .collect();
        others.sort_by(|a, b| {
            (a - spot.along)
                .abs()
                .partial_cmp(&(b - spot.along).abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        });
        alongs.extend(others);
    }
    for along in alongs {
        let anchor = anchor_at(along);
        for side in [first, second] {
            if !blocked(shrink(anchor.block(side, size, gap))) {
                return Placement { anchor, side };
            }
        }
    }
    let anchor = anchor_at(spot.along);
    if !blocked(shrink(anchor.block(Side::Center, size, gap))) {
        return Placement {
            anchor,
            side: Side::Center,
        };
    }
    Placement {
        anchor,
        side: first,
    }
}

/// 线段与矩形有没有交点（Liang–Barsky 裁剪）。
pub fn segment_hits_rect(a: Point, b: Point, rect: Bounds) -> bool {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    for (p, q) in [
        (-dx, a.x - rect.min_x),
        (dx, rect.max_x - a.x),
        (-dy, a.y - rect.min_y),
        (dy, rect.max_y - a.y),
    ] {
        if p == 0.0 {
            if q < 0.0 {
                return false;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                if r > t1 {
                    return false;
                }
                if r > t0 {
                    t0 = r;
                }
            } else {
                if r < t0 {
                    return false;
                }
                if r < t1 {
                    t1 = r;
                }
            }
        }
    }
    true
}

fn shrink(area: Bounds) -> Bounds {
    Bounds::from_rect(
        area.min_x + TOUCH,
        area.min_y + TOUCH,
        (area.width() - 2.0 * TOUCH).max(0.0),
        (area.height() - 2.0 * TOUCH).max(0.0),
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    const ARROWS: [f64; 2] = [0.0, 0.0];
    const SIZE: LabelSize = LabelSize {
        width: 40.0,
        height: 20.0,
    };
    const FREE: &dyn Fn(Bounds) -> bool = &|_| false;

    /// 折线上的落位（不沿段挪：只看原落点的两侧）。
    fn place(points: &[Point], preferred: Side, blocked: &dyn Fn(Bounds) -> bool) -> Placement {
        seek(points, SIZE, 6.0, ARROWS, preferred, false, blocked)
    }

    fn line(points: &[(f64, f64)]) -> Vec<Point> {
        points.iter().map(|(x, y)| Point::new(*x, *y)).collect()
    }

    #[test]
    fn a_label_in_the_middle_of_a_long_segment_stays_above_the_line() {
        let points = line(&[(0.0, 100.0), (300.0, 100.0)]);
        let at = place(&points, Side::Right, FREE).anchor;
        assert_eq!(at.point, Point::new(150.0, 100.0));
        assert!(!at.vertical);
        assert_eq!(place(&points, Side::Right, FREE).side, Side::Above);
        let block = at.block(Side::Above, SIZE, 6.0);
        assert_eq!((block.min_x, block.max_y), (130.0, 94.0));
    }

    #[test]
    fn a_label_that_would_straddle_a_bend_slides_clear_of_it() {
        // 弧长中点 (100,100) 正好在拐角上：拐点两侧各留 4，标注宽 40 → 锚点在拐角左边 24 处
        let points = line(&[(0.0, 100.0), (100.0, 100.0), (100.0, 200.0)]);
        let at = place(&points, Side::Right, FREE).anchor;
        assert_eq!(at.point, Point::new(76.0, 100.0));
        assert!(!at.vertical);
    }

    #[test]
    fn a_label_moves_to_the_nearest_segment_that_holds_it() {
        // 中点落在 20 长的竖短段上，放不下 20 高的标注：挪到最近的一段放得下的——比的是各段可用
        // 区间的中点离原中点多远。左段 (0–50) 的中点 (25,100) 离原中点 (50,119) 31，右段的中点
        // (84,120) 有 34：挪到左段
        let points = line(&[(0.0, 100.0), (50.0, 100.0), (50.0, 120.0), (118.0, 120.0)]);
        let at = place(&points, Side::Right, FREE).anchor;
        assert_eq!(at.point, Point::new(25.0, 100.0));
        // 横着的短段上、原中点 (5,160)：折回去的右段 (20,160)→(20,110) 的中点 (20,135) 更近
        let points = line(&[(0.0, 100.0), (0.0, 160.0), (20.0, 160.0), (20.0, 110.0)]);
        let at = place(&points, Side::Right, FREE).anchor;
        assert_eq!(at.point, Point::new(20.0, 135.0));
        assert!(at.vertical);
    }

    #[test]
    fn arrowheads_and_bends_reserve_room_at_the_ends_of_the_route() {
        // 终点箭头 10：末段放标注的区间从「箭头 + 余量」起
        let points = line(&[(0.0, 100.0), (64.0, 100.0)]);
        // 中点 32：右边的余量是 4 + 10 = 14 → 标注中心最右到 64 − 14 − 20 = 30
        let at = seek(&points, SIZE, 6.0, [0.0, 10.0], Side::Right, false, FREE).anchor;
        assert_eq!(at.point, Point::new(30.0, 100.0));
        // 整段扣掉两端放不下：留在中点
        let points = line(&[(0.0, 100.0), (50.0, 100.0)]);
        let at = seek(&points, SIZE, 6.0, [10.0, 10.0], Side::Right, false, FREE).anchor;
        assert_eq!(at.point, Point::new(25.0, 100.0));
    }

    #[test]
    fn collinear_points_of_a_flattened_curve_count_as_one_segment() {
        let points = line(&[
            (0.0, 100.0),
            (50.0, 100.0),
            (100.0, 100.0),
            (150.0, 100.0),
            (200.0, 100.0),
        ]);
        let at = place(&points, Side::Right, FREE).anchor;
        assert_eq!(at.point, Point::new(100.0, 100.0));
        // 折返（同一条线上的反向段）不算一段
        let points = line(&[(0.0, 100.0), (100.0, 100.0), (60.0, 100.0)]);
        let spans = spans(&points);
        assert_eq!(spans.len(), 2);
    }

    #[test]
    fn the_label_changes_side_where_a_shape_is_in_the_way() {
        let points = line(&[(0.0, 100.0), (300.0, 100.0)]);
        let shape = Bounds::from_rect(100.0, 40.0, 80.0, 48.0); // 线上方：底边在 88，标注上方那块是 y 74–94
        let blocked = |area: Bounds| area.intersects(shape);
        let at = place(&points, Side::Right, &blocked);
        assert_eq!(
            (at.anchor.point, at.side),
            (Point::new(150.0, 100.0), Side::Below)
        );
        // 擦到边不算被挡
        let touching = Bounds::from_rect(100.0, 40.0, 80.0, 34.0); // 底边在 74：与标注块（74–94）相接
        let grazing = |area: Bounds| area.intersects(touching);
        assert_eq!(place(&points, Side::Right, &grazing).side, Side::Above);
        // 右侧被挡的竖线：换到左侧
        let points = line(&[(100.0, 0.0), (100.0, 300.0)]);
        let shape = Bounds::from_rect(102.0, 140.0, 60.0, 30.0);
        let blocked = |area: Bounds| area.intersects(shape);
        assert_eq!(place(&points, Side::Right, &blocked).side, Side::Left);
    }

    #[test]
    fn a_label_slides_along_its_segment_when_both_sides_are_taken_at_the_midpoint() {
        // 一条竖线在 x = 150 处穿过：原落点两侧都被它挡着，沿横段挪开后上方就空了
        let points = line(&[(0.0, 100.0), (300.0, 100.0)]);
        let crossing = Bounds::from_rect(148.0, 40.0, 4.0, 120.0);
        let blocked = |area: Bounds| area.intersects(crossing);
        let at = place(&points, Side::Right, &blocked);
        assert_eq!(at.side, Side::Above);
        assert!(
            (at.anchor.point.x - 150.0).abs() > 25.0,
            "挪开了交叉点：{:?}",
            at.anchor.point
        );
        // 可用区间是 24–276（两端各留 4、标注宽 40），挪到的落点离原落点最近
        assert_eq!(at.anchor.point.x, 87.0);
        // 整段两侧都被挡、线上也被挡：原落点的首选一侧
        let solid = |_: Bounds| true;
        assert_eq!(place(&points, Side::Right, &solid).side, Side::Above);
        let both = |area: Bounds| area.min_y < 100.0; // 线上方全被挡，下方与线上都空
        let at = place(&points, Side::Right, &both);
        assert_eq!((at.anchor.point.x, at.side), (150.0, Side::Below));
    }

    #[test]
    fn a_vertical_segment_prefers_the_right_and_the_outside_of_a_left_loop() {
        let points = line(&[(100.0, 0.0), (100.0, 300.0)]);
        let at = place(&points, Side::Right, FREE).anchor;
        assert!(at.vertical);
        assert_eq!(place(&points, Side::Right, FREE).side, Side::Right);
        assert_eq!(place(&points, Side::Left, FREE).side, Side::Left);
        let block = at.block(Side::Left, SIZE, 6.0);
        assert_eq!((block.max_x, block.min_y), (94.0, 140.0));
        // 右侧被挡：换到左侧
        let shape = Bounds::from_rect(102.0, 140.0, 60.0, 30.0);
        let blocked = |area: Bounds| area.intersects(shape);
        assert_eq!(place(&points, Side::Right, &blocked).side, Side::Left);
    }

    #[test]
    fn a_diagonal_segment_keeps_its_midpoint_and_the_label_goes_above() {
        // 斜段没有可骑的拐角：锚点就是弧长中点，不挪；标注照横段先放线上方
        let points = line(&[(0.0, 0.0), (100.0, 100.0), (150.0, 150.0)]);
        let at = seek(&points, SIZE, 6.0, ARROWS, Side::Right, true, FREE).anchor;
        assert_eq!(place(&points, Side::Right, FREE).anchor, at);
        assert_eq!(at.point, Point::new(75.0, 75.0));
        assert!(!at.vertical);
        assert_eq!(place(&points, Side::Right, FREE).side, Side::Above);
        assert_eq!(
            at.block(Side::Above, SIZE, 6.0),
            Bounds::from_rect(55.0, 49.0, 40.0, 20.0)
        );
        assert_eq!(
            at.block(Side::Center, SIZE, 6.0),
            Bounds::from_rect(55.0, 65.0, 40.0, 20.0)
        );
    }

    #[test]
    fn a_flattened_curve_keeps_its_arc_midpoint_whatever_its_sample_segments() {
        // 曲线摊平后的顶点不是拐角：一段拱起的曲线，中点落在顶上那一小段里，标注就留在那儿
        let points: Vec<Point> = (0..=24)
            .map(|i| {
                let t = i as f64 / 24.0;
                Point::new(300.0 * t, 200.0 - 100.0 * (4.0 * t * (1.0 - t)))
            })
            .collect();
        let at = seek(&points, SIZE, 6.0, ARROWS, Side::Right, true, FREE).anchor;
        assert!(
            (at.point.x - 150.0).abs() < 0.5 && (at.point.y - 100.0).abs() < 0.5,
            "{:?}",
            at.point
        );
        assert!(!at.vertical);
    }

    #[test]
    fn segment_hits_rect_follows_liang_barsky() {
        let rect = Bounds::from_rect(10.0, 10.0, 20.0, 20.0);
        assert!(segment_hits_rect(
            Point::new(0.0, 15.0),
            Point::new(40.0, 15.0),
            rect
        ));
        assert!(segment_hits_rect(
            Point::new(15.0, 15.0),
            Point::new(25.0, 25.0),
            rect
        ));
        assert!(!segment_hits_rect(
            Point::new(0.0, 0.0),
            Point::new(5.0, 30.0),
            rect
        ));
        assert!(!segment_hits_rect(
            Point::new(0.0, 0.0),
            Point::new(0.0, 40.0),
            rect
        ));
        assert!(segment_hits_rect(
            Point::new(30.0, 30.0),
            Point::new(0.0, 0.0),
            rect
        ));
    }
}
