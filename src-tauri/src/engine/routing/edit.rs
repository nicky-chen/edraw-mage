//! 正交折线按画出的线段编辑，包含自动避障生成的转角。
use super::{cleanup_polyline, Point, EXIT_STUB};
use crate::engine::geom::hit::distance_to_segment;

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize, ts_rs::TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/SegmentHandle.ts")]
pub struct SegmentHandle {
    pub start: Point,
    pub midpoint: Point,
    pub horizontal: bool,
    pub length: f64,
    pub offset: Point,
}

pub fn handles(points: &[Point]) -> Vec<SegmentHandle> {
    points
        .windows(2)
        .enumerate()
        .map(|(i, w)| {
            let horizontal = (w[0].y - w[1].y).abs() < 1e-6;
            // 过短时沿法向把菱形移到相邻线段的另一侧，单位为屏幕像素。
            let away = if i > 0 {
                w[0].sub(points[i - 1])
            } else if let Some(next) = points.get(i + 2) {
                w[1].sub(*next)
            } else {
                Point::new(1., -1.)
            };
            let offset = if horizontal {
                Point::new(0., away.y.signum() * 13.)
            } else {
                Point::new(away.x.signum() * 13., 0.)
            };
            SegmentHandle {
                start: w[0],
                midpoint: w[0].lerp(w[1], 0.5),
                horizontal,
                length: w[0].dist(w[1]),
                offset,
            }
        })
        .collect()
}

#[derive(Debug, Clone)]
pub struct RouteDrag {
    points: Vec<Point>,
    original: Vec<Point>,
    anchor: Point,
    first: usize,
    last: usize,
}

impl RouteDrag {
    /// 转角索引是出段的索引。点在线身上时由引擎寻找最近的线段。
    pub fn new(
        points: Vec<Point>,
        original: &[Point],
        anchor: Point,
        index: Option<u32>,
        corner: bool,
    ) -> Option<Self> {
        let last = match index {
            Some(i) => i as usize,
            None if corner => return None,
            None => {
                points
                    .windows(2)
                    .enumerate()
                    .min_by(|(_, a), (_, b)| {
                        distance_to_segment(anchor, a[0], a[1])
                            .total_cmp(&distance_to_segment(anchor, b[0], b[1]))
                    })?
                    .0
            }
        };
        let first = last.checked_sub(usize::from(corner))?;
        if last >= points.len().saturating_sub(1) {
            return None;
        }
        Some(Self {
            points,
            original: original.to_vec(),
            anchor,
            first,
            last,
        })
    }

    pub fn waypoints(&self, pointer: Point, tolerance: f64) -> Vec<Point> {
        let delta = pointer.sub(self.anchor);
        let mut path = self.points.clone();
        let end = path.len() - 1;
        // 分别平移入段和出段。两段共享的顶点自然得到两个分量。
        for i in self.first..=self.last {
            let horizontal = (self.points[i].y - self.points[i + 1].y).abs() < 1e-6;
            let axis = |p: Point| if horizontal { p.y } else { p.x };
            if axis(delta).abs() < 1e-6 {
                continue;
            }
            let desired = axis(self.points[i]) + axis(delta);
            let value = [i.checked_sub(1), Some(i + 2)]
                .into_iter()
                .flatten()
                .filter_map(|j| self.points.get(j))
                .map(|p| axis(*p))
                .filter(|v| (v - desired).abs() <= tolerance)
                .min_by(|a, b| (a - desired).abs().total_cmp(&(b - desired).abs()))
                .unwrap_or(desired);
            for p in &mut path[i..=i + 1] {
                if horizontal {
                    p.y = value;
                } else {
                    p.x = value;
                }
            }
        }
        if path == self.points {
            return self.original.clone();
        }
        // 外段平移时保留原端口、原出线方向。很短的线两端各留四分之一。
        for (a, b) in [(end, end - 1), (0, 1)] {
            let p = self.points[a];
            if path[a] == p {
                continue;
            }
            let q = self.points[b];
            let stub = p.lerp(q, (EXIT_STUB / p.dist(q)).min(0.25));
            path[a] = path[a].add(stub.sub(p));
            if a == 0 {
                path.splice(..0, [p, stub]);
            } else {
                path.extend([stub, p]);
            }
        }
        let path = cleanup_polyline(path);
        path.get(1..path.len() - 1).unwrap_or_default().to_vec()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn route_edit_drag_of_first_and_last_segments_preserves_exit_and_returns_to_auto() {
        let p = Point::new;
        let route = [p(0., 0.), p(50., 0.), p(50., 100.), p(100., 100.)];
        for (index, offset, expected) in [
            (
                0,
                25.,
                vec![p(12., 0.), p(12., 25.), p(50., 25.), p(50., 100.)],
            ),
            (
                2,
                -25.,
                vec![p(50., 0.), p(50., 75.), p(88., 75.), p(88., 100.)],
            ),
        ] {
            let drag =
                RouteDrag::new(route.to_vec(), &[], Point::ZERO, Some(index), false).unwrap();
            assert_eq!(drag.waypoints(p(40., offset), 4.), expected);
            assert!(drag.waypoints(p(40., 0.), 4.).is_empty());
        }
    }

    #[test]
    fn route_edit_dragging_back_collapses_the_detour() {
        let p = Point::new;
        let route = vec![
            p(0., 0.),
            p(12., 0.),
            p(12., 45.),
            p(88., 45.),
            p(88., 0.),
            p(100., 0.),
        ];
        let drag = RouteDrag::new(route, &[], p(50., 45.), None, false).unwrap();
        assert!(drag.waypoints(p(50., 2.), 4.).is_empty());
        assert_eq!(drag.waypoints(p(50., 2.), 0.).len(), 4);
    }
}
