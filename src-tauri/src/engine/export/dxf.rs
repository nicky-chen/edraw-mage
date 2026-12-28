//! 当前页的线稿交换。DXF R2007 使用 UTF-8，物理单位毫米，纸面左下角为原点。
//! 复用渲染项和 PDF 的局部变换。轮廓按子路径输出，避免在相邻图形间生成多余的线。
use super::{
    local_matrix, parse_color, path, render_page, Affine, Page, Point, RenderItem, TextMeasurer,
};
use crate::engine::{layers, render::RenderItemKind};
use std::collections::HashMap;
use std::fmt::{Display, Write};

const MM: f64 = 25.4 / 72.;
const MODEL: &str = "10";

// 用户输入只能占一行，不能让换行、NUL 或控制字符生成新的组码。
fn single_line(value: &str) -> String {
    value
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c })
        .collect()
}

fn layer_name(index: usize, name: &str) -> String {
    // 序号保证去掉 CAD 保留字符、截短名字之后也不会重名。
    let safe: String = single_line(name)
        .chars()
        .take(60)
        .map(|c| {
            if r#"<>/\":;?*|,="#.contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    format!("L{index}_{}", safe.trim())
}

#[derive(Default)]
struct Dxf {
    out: String,
    handle: u64,
}

impl Dxf {
    fn pair(&mut self, code: u16, value: impl Display) {
        write!(self.out, "{code}\r\n{value}\r\n").expect("写字符串");
    }
    fn section(&mut self, name: &str) {
        self.pair(0, "SECTION");
        self.pair(2, name);
    }
    fn table(&mut self, name: &str, id: &str, count: usize) {
        self.pair(0, "TABLE");
        self.pair(2, name);
        self.pair(5, id);
        self.pair(330, 0);
        self.pair(100, "AcDbSymbolTable");
        self.pair(70, count);
    }
    fn record(&mut self, kind: &str, id: &str, owner: &str, class: &str) {
        self.pair(0, kind);
        self.pair(5, id);
        self.pair(330, owner);
        self.pair(100, "AcDbSymbolTableRecord");
        self.pair(100, class);
    }
    fn next_id(&mut self) -> String {
        self.handle += 1;
        format!("{:X}", self.handle)
    }
    fn tables(&mut self, names: &[Option<String>]) {
        self.section("TABLES");
        self.table("LTYPE", "1", 1);
        self.record("LTYPE", "2", "1", "AcDbLinetypeTableRecord");
        self.pair(2, "Continuous");
        self.pair(70, 0);
        self.pair(3, "Solid line");
        self.pair(72, 65);
        self.pair(73, 0);
        self.pair(40, 0);
        self.pair(0, "ENDTAB");
        self.table("LAYER", "3", names.iter().flatten().count());
        for name in names.iter().flatten() {
            let id = self.next_id();
            self.record("LAYER", &id, "3", "AcDbLayerTableRecord");
            self.pair(2, name);
            self.pair(70, 0);
            self.pair(62, 7);
            self.pair(6, "Continuous");
        }
        self.pair(0, "ENDTAB");
        self.table("BLOCK_RECORD", "4", 2);
        let spaces = [(MODEL, "*Model_Space"), ("11", "*Paper_Space")];
        for (id, name) in spaces {
            self.record("BLOCK_RECORD", id, "4", "AcDbBlockTableRecord");
            self.pair(2, name);
            self.pair(70, 0);
            self.pair(280, 1);
            self.pair(281, 0);
        }
        self.pair(0, "ENDTAB");
        self.pair(0, "ENDSEC");
        self.section("BLOCKS");
        for (owner, name) in spaces {
            for (kind, class) in [("BLOCK", "AcDbBlockBegin"), ("ENDBLK", "AcDbBlockEnd")] {
                self.entity(kind, owner, "0", None);
                self.pair(100, class);
                if kind == "BLOCK" {
                    self.pair(2, name);
                    self.pair(70, 0);
                    self.pair(10, 0);
                    self.pair(20, 0);
                    self.pair(30, 0);
                    self.pair(3, name);
                    self.pair(1, "");
                }
            }
        }
        self.pair(0, "ENDSEC");
    }
    fn entity(&mut self, kind: &str, owner: &str, layer: &str, color: Option<&str>) {
        let id = self.next_id();
        self.pair(0, kind);
        self.pair(5, id);
        self.pair(330, owner);
        self.pair(100, "AcDbEntity");
        self.pair(8, layer);
        if let Some(value) = color {
            let c = parse_color(value);
            let rgb = [c.r, c.g, c.b]
                .into_iter()
                .fold(0u32, |bits, v| bits << 8 | (v * 255.).round() as u32);
            if rgb == 0 || rgb == 0xffffff {
                // ACI 7 随 CAD 画布的明暗切换黑白。
                self.pair(62, 7);
            } else {
                self.pair(420, rgb);
            }
        }
    }
    fn point(&mut self, p: Point) {
        self.pair(10, format_args!("{:.6}", p.x * MM));
        self.pair(20, format_args!("{:.6}", p.y * MM));
    }
    fn polyline(
        &mut self,
        layer: &str,
        color: &str,
        points: &[Point],
        closed: bool,
        transform: Affine,
    ) {
        let points = if closed && points.len() > 2 && points.first() == points.last() {
            &points[..points.len() - 1]
        } else {
            points
        };
        if points.len() < 2 {
            return;
        }
        self.entity("LWPOLYLINE", MODEL, layer, Some(color));
        self.pair(100, "AcDbPolyline");
        self.pair(90, points.len());
        self.pair(70, u8::from(closed));
        for p in points {
            self.point(transform.apply(*p));
        }
    }
    fn item(&mut self, item: &RenderItem, layer: &str, height: f64) {
        let placement = Affine::translate(item.x, item.y)
            .then(&Affine::scale(1., -1.))
            .then(&Affine::translate(0., height));
        let transform = local_matrix(item, true).then(&placement);
        for d in [&item.path, &item.detail_path, &item.marker_path]
            .into_iter()
            .flatten()
        {
            for sub in path::flatten_subpaths(&path::parse(d)) {
                self.polyline(layer, &item.stroke, &sub.points, sub.closed, transform);
            }
        }
        if item.kind == RenderItemKind::Text && item.stroke_width > 0. && item.stroke_opacity > 0. {
            self.polyline(
                layer,
                &item.stroke,
                &[
                    Point::ZERO,
                    Point::new(item.width, 0.),
                    Point::new(item.width, item.height),
                    Point::new(0., item.height),
                ],
                true,
                transform,
            );
        }
        let text_matrix = local_matrix(item, false).then(&placement);
        for line in &item.text {
            if line.content.trim().is_empty() {
                continue;
            }
            let angle = line.rotation.unwrap_or(0.);
            let matrix = Affine::rotate(angle, line.x, line.y).then(&text_matrix);
            let pos = matrix.apply(Point::new(line.x, line.y - line.baseline_shift));
            self.entity("TEXT", MODEL, layer, Some(&line.style.color));
            self.pair(100, "AcDbText");
            self.point(pos);
            self.pair(40, format_args!("{:.6}", line.style.font_size * MM));
            self.pair(1, single_line(&line.content));
            self.pair(50, (-(item.rotation + angle)).rem_euclid(360.));
            // 左侧中点对齐，与渲染项的文字行起点一致。
            self.pair(11, format_args!("{:.6}", pos.x * MM));
            self.pair(21, format_args!("{:.6}", pos.y * MM));
            self.pair(100, "AcDbText");
            self.pair(73, 2);
        }
    }
}

pub fn page_dxf(
    page: &Page,
    measurer: &dyn TextMeasurer,
    selection: Option<&std::collections::HashSet<&str>>,
) -> Vec<u8> {
    let mut writer = Dxf {
        handle: 0xff,
        ..Dxf::default()
    };
    writer.section("HEADER");
    writer.pair(9, "$ACADVER");
    writer.pair(1, "AC1021");
    writer.pair(9, "$INSUNITS");
    writer.pair(70, 4);
    writer.pair(9, "$EXTMIN");
    writer.point(Point::ZERO);
    writer.pair(30, 0);
    writer.pair(9, "$EXTMAX");
    writer.point(Point::new(page.size.width, page.size.height));
    writer.pair(30, 0);
    writer.pair(0, "ENDSEC");
    let mut names = vec![Some("0".to_owned())];
    names.extend(
        page.layers
            .iter()
            .enumerate()
            .map(|(index, layer)| layer.visible.then(|| layer_name(index + 1, &layer.name))),
    );
    writer.tables(&names);
    writer.section("ENTITIES");
    let by_id: HashMap<_, _> = page
        .elements
        .iter()
        .map(|el| (el.base().id.as_str(), layers::rank(page, el)))
        .collect();
    let context = crate::engine::page_fields::FieldContext::default();
    let env = crate::engine::placeholders::TextEnv::of(page, &context);
    for item in render_page(page, measurer, &env) {
        if selection.is_some_and(|ids| !ids.contains(item.id.as_str())) {
            continue;
        }
        let index = by_id.get(item.id.as_str()).copied().unwrap_or(0);
        if let Some(name) = names.get(index).and_then(Option::as_deref) {
            writer.item(&item, name, page.size.height);
        }
    }
    writer.pair(0, "ENDSEC");
    writer.pair(0, "EOF");
    writer.out.into_bytes()
}
