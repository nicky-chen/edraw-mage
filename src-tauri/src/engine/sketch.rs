//! 只改显示路径，保留每段的起终点。扰动取决于段序与长度，平移、缩放视口和重开不会抖动。
use kurbo::{BezPath, PathEl, Point};

pub(super) fn draw(path: &mut Option<String>) {
    let Some(d) = path.as_deref() else { return };
    let Ok(input) = BezPath::from_svg(d) else {
        return;
    };
    let mut output = BezPath::new();
    let mut from = Point::ORIGIN;
    let mut first = from;
    for (i, el) in input.iter().enumerate() {
        let to = match el {
            PathEl::MoveTo(p) => {
                output.move_to(p);
                first = p;
                from = p;
                continue;
            }
            PathEl::LineTo(p) | PathEl::QuadTo(_, p) | PathEl::CurveTo(_, _, p) => p,
            PathEl::ClosePath => first,
        };
        let v = to - from;
        let length = v.hypot();
        if length < 5. {
            output.push(el);
        } else {
            let normal = kurbo::Vec2::new(-v.y, v.x) / length;
            let amplitude = (length * 0.045).min(2.4) * [1., -0.78, -1., 0.87, -0.65][i % 5];
            let wobble = normal * amplitude;
            match el {
                PathEl::QuadTo(c, p) => output.quad_to(c + wobble, p),
                PathEl::CurveTo(a, b, p) => output.curve_to(a + wobble, b - wobble * 0.65, p),
                _ => {
                    output.curve_to(
                        from + v * 0.31 + wobble,
                        from + v * 0.68 - wobble * 0.72,
                        to,
                    );
                    if matches!(el, PathEl::ClosePath) {
                        output.close_path();
                    }
                }
            }
        }
        from = to;
    }
    *path = Some(output.to_svg());
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn curves_and_closed_paths_keep_their_vertices() {
        let original = Some("M0 0 L80 0 L80 50 Z M5 10 Q10 35 35 40 C36 40 42 10 55 2".to_string());
        let mut a = original.clone();
        let mut b = original.clone();
        draw(&mut a);
        draw(&mut b);
        assert_ne!(a, original);
        assert_eq!(a, b);
        let path = BezPath::from_svg(&a.unwrap()).unwrap();
        assert!(matches!(path.elements()[1],PathEl::CurveTo(_,_,p) if p == Point::new(80.,0.)));
        assert!(matches!(path.elements()[4], PathEl::ClosePath));
        assert!(
            matches!(path.elements().last(),Some(PathEl::CurveTo(_,_,p)) if *p == Point::new(55.,2.))
        );
    }
}
