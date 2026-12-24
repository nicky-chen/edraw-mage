//! 图案 / 纹理填充的平铺单元：每种样式画成哪些图形（全是自绘的直线、圆、简单曲线）。
//!
//! 单元以左上角为原点、单位是 pt。每个图形是一条 SVG 路径数据，描边 / 填充都用前景色；背景色
//! 由画的一方另铺一块单元大小的矩形。跨出单元边界的图形在这里就按平铺重复画好（或者故意
//! 伸出边界），所以单元四边都接得上。画法只有这一份：文档里的填充（渲染项的 `pattern`）与
//! 界面的样式网格（`fill_tile_catalog`）都从这里取，前端只把图形放进 `<pattern>`。
//!
//! 样式分两族：图案（细线、点之类的小单元）与纹理（编织、颗粒之类的复杂单元），见
//! [`TileStyle::family`]；两族的样式名走词条 `ribbon.style.effects.tile.<标识>`。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::model::{FillKind, TileStyle};
use super::shapes::num;

/// 图案里细线的线宽（pt）。
const LINE: f64 = 1.0;

/// 单元里的一个图形（单元坐标）：`stroke` 有值是前景色的描边（线宽 pt，圆头圆角），没值是前景色的填充。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/TileShape.ts")]
pub struct TileShape {
    /// SVG 路径数据。
    pub d: String,
    /// 描边线宽（pt）；`None` 是填充。
    pub stroke: Option<f64>,
}

/// 图案 / 纹理填充在渲染项里的样子：单元的大小与里面的图形都算好了，界面与导出照着放进 `<pattern>`。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/PatternPaint.ts")]
pub struct PatternPaint {
    /// 是图案还是纹理（给界面回显「当前种类」用）。
    pub kind: FillKind,
    /// 单元的样式（给界面回显「当前样式」用；画法看 `shapes`）。
    pub style: TileStyle,
    /// 前景色（十六进制）。
    pub foreground: String,
    /// 背景色（十六进制）：铺满整个单元。
    pub background: String,
    /// 单元的大小（pt）。
    pub width: f64,
    pub height: f64,
    /// 单元里的图形（单元坐标，原点在单元左上角），只用前景色。
    pub shapes: Vec<TileShape>,
}

impl PatternPaint {
    /// 对齐画布的绘制顺序。相同线宽的子路径一起描，半透明交点才不会重复叠色。
    pub(crate) fn paint_paths(&self) -> Vec<TileShape> {
        let mut paths: Vec<TileShape> = Vec::new();
        for shape in &self.shapes {
            if let Some(group) = paths.iter_mut().find(|g| g.stroke == shape.stroke) {
                group.d.push_str(&shape.d);
            } else if shape.stroke.is_none() {
                paths.insert(0, shape.clone());
            } else {
                paths.push(shape.clone());
            }
        }
        paths
    }
}

/// 一种样式的平铺单元：大小与图形。
#[derive(Debug, Clone, PartialEq)]
pub struct Tile {
    pub width: f64,
    pub height: f64,
    pub shapes: Vec<TileShape>,
}

/// 全部样式，按界面上的展示顺序：先是八个图案，再是八个纹理。
pub const TILE_STYLES: &[TileStyle] = &[
    TileStyle::Diagonal,
    TileStyle::ReverseDiagonal,
    TileStyle::CrossHatch,
    TileStyle::Horizontal,
    TileStyle::Vertical,
    TileStyle::Grid,
    TileStyle::Dots,
    TileStyle::Brick,
    TileStyle::Weave,
    TileStyle::Basket,
    TileStyle::Linen,
    TileStyle::Grain,
    TileStyle::Wave,
    TileStyle::Honeycomb,
    TileStyle::Scales,
    TileStyle::Zigzag,
];

/// 某一类填充（图案 / 纹理）的全部样式，按展示顺序；别的填充种类没有样式可列。
pub fn styles_of(kind: FillKind) -> &'static [TileStyle] {
    let patterns = TILE_STYLES
        .iter()
        .take_while(|style| style.family() == FillKind::Pattern)
        .count();
    match kind {
        FillKind::Pattern => &TILE_STYLES[..patterns],
        FillKind::Texture => &TILE_STYLES[patterns..],
        _ => &[],
    }
}

/// 某种样式的平铺单元。
pub fn tile_of(style: TileStyle) -> Tile {
    match style {
        TileStyle::Diagonal => tile(
            8.0,
            8.0,
            [
                // 三条平行的斜线：过单元中心，以及过左上角、右下角的两条（各有一截落在单元里）
                stroke("M-2 10L10 -2"),
                stroke("M-6 6L6 -6"),
                stroke("M2 14L14 2"),
            ],
        ),
        TileStyle::ReverseDiagonal => tile(
            8.0,
            8.0,
            [
                stroke("M-2 -2L10 10"),
                stroke("M-6 2L6 14"),
                stroke("M2 -6L14 6"),
            ],
        ),
        TileStyle::CrossHatch => tile(
            8.0,
            8.0,
            [
                stroke("M-2 10L10 -2"),
                stroke("M-6 6L6 -6"),
                stroke("M2 14L14 2"),
                stroke("M-2 -2L10 10"),
                stroke("M-6 2L6 14"),
                stroke("M2 -6L14 6"),
            ],
        ),
        TileStyle::Horizontal => tile(8.0, 8.0, [stroke("M-1 2H9"), stroke("M-1 6H9")]),
        TileStyle::Vertical => tile(8.0, 8.0, [stroke("M2 -1V9"), stroke("M6 -1V9")]),
        // 方格的线压在单元边界上：相邻单元各补另一半
        TileStyle::Grid => tile(8.0, 8.0, [stroke("M0 -1V9"), stroke("M-1 0H9")]),
        // 交错点阵：两个点成对角，平铺后相邻的点等距
        TileStyle::Dots => tile(
            8.0,
            8.0,
            [filled(circle(2.0, 2.0, 1.0)), filled(circle(6.0, 6.0, 1.0))],
        ),
        // 砖纹：上下两排错开半块砖的接缝
        TileStyle::Brick => tile(
            16.0,
            8.0,
            [
                stroke("M-1 0H17"),
                stroke("M-1 4H17"),
                stroke("M0 -1V5"),
                stroke("M8 -1V5"),
                stroke("M4 3V9"),
                stroke("M12 3V9"),
            ],
        ),
        TileStyle::Weave => weave(&[0.0], 4.0),
        TileStyle::Basket => weave(&[-1.0, 1.0], 1.4),
        // 亚麻：横竖线粗细交错
        TileStyle::Linen => tile(
            6.0,
            6.0,
            [
                stroke_of("M-1 1.5H7", 1.4),
                stroke_of("M-1 4.5H7", 0.7),
                stroke_of("M1.5 -1V7", 0.7),
                stroke_of("M4.5 -1V7", 1.4),
            ],
        ),
        TileStyle::Grain => grain(),
        // 波浪：两段三次曲线拼一个周期，首尾的切线方向一致，接缝处没有拐点
        TileStyle::Wave => tile(
            12.0,
            6.0,
            [stroke("M0 3C2.1 0.8 3.9 0.8 6 3C8.1 5.2 9.9 5.2 12 3")],
        ),
        TileStyle::Honeycomb => honeycomb(),
        // 鳞纹：两排朝下的半圆，下一排错开半个
        TileStyle::Scales => tile(
            12.0,
            6.0,
            [
                stroke("M-3 0A3 3 0 0 0 3 0"),
                stroke("M3 0A3 3 0 0 0 9 0"),
                stroke("M9 0A3 3 0 0 0 15 0"),
                stroke("M0 3A3 3 0 0 0 6 3"),
                stroke("M6 3A3 3 0 0 0 12 3"),
            ],
        ),
        TileStyle::Zigzag => tile(6.0, 6.0, [stroke("M-3 1.5L0 4.5L3 1.5L6 4.5L9 1.5")]),
    }
}

/// 给渲染项 / 界面的一份图案：样式对不上种类的族时按种类的默认样式。
pub fn paint(
    kind: FillKind,
    style: TileStyle,
    foreground: impl Into<String>,
    background: impl Into<String>,
) -> PatternPaint {
    let style = TileStyle::effective(kind, style);
    let tile = tile_of(style);
    PatternPaint {
        kind,
        style,
        foreground: foreground.into(),
        background: background.into(),
        width: tile.width,
        height: tile.height,
        shapes: tile.shapes,
    }
}

fn tile(width: f64, height: f64, shapes: impl IntoIterator<Item = TileShape>) -> Tile {
    Tile {
        width,
        height,
        shapes: shapes.into_iter().collect(),
    }
}

/// 默认线宽的前景色描边。
fn stroke(d: &str) -> TileShape {
    stroke_of(d, LINE)
}

/// 给定线宽的前景色描边。
fn stroke_of(d: &str, width: f64) -> TileShape {
    TileShape {
        d: d.to_string(),
        stroke: Some(width),
    }
}

/// 前景色填充。
fn filled(d: String) -> TileShape {
    TileShape { d, stroke: None }
}

/// 矩形的路径数据。
fn rect(x: f64, y: f64, width: f64, height: f64) -> String {
    format!(
        "M{} {}H{}V{}H{}Z",
        num(x),
        num(y),
        num(x + width),
        num(y + height),
        num(x)
    )
}

/// 圆的路径数据（两段半圆）。
fn circle(cx: f64, cy: f64, r: f64) -> String {
    format!(
        "M{} {}A{} {} 0 1 1 {} {}A{} {} 0 1 1 {} {}Z",
        num(cx - r),
        num(cy),
        num(r),
        num(r),
        num(cx + r),
        num(cy),
        num(r),
        num(r),
        num(cx - r),
        num(cy)
    )
}

/// 编织类单元（16×16，两行两列）：横竖各两条线带，一格竖压横、下一格横压竖，交替着来。
/// 被压住的那条在压它的线带两侧各让出一点空隙，看得出上下。`strands` 是每条线带里单根线
/// 的中心偏离线带中心的量，`strand_width` 是单根线的宽：编织是一根粗线，席纹是两根细线。
fn weave(strands: &[f64], strand_width: f64) -> Tile {
    const SIZE: f64 = 16.0;
    const CENTERS: [f64; 2] = [4.0, 12.0];
    // 线带的半厚与让出的空隙：被压的一侧从压它的线带中心往外 2 + 1
    const CUT: f64 = 3.0;
    let mut shapes = Vec::new();
    // 横向线带：第 0 行在第 0 列被压，第 1 行在第 1 列被压
    for (row, yc) in CENTERS.iter().enumerate() {
        let under = CENTERS[row];
        for &offset in strands {
            let y = yc + offset - strand_width / 2.0;
            shapes.push(filled(rect(-1.0, y, under - CUT + 1.0, strand_width)));
            shapes.push(filled(rect(
                under + CUT,
                y,
                SIZE + 1.0 - (under + CUT),
                strand_width,
            )));
        }
    }
    // 竖向线带：第 0 列在第 1 行被压，第 1 列在第 0 行被压
    for (col, xc) in CENTERS.iter().enumerate() {
        let under = CENTERS[1 - col];
        for &offset in strands {
            let x = xc + offset - strand_width / 2.0;
            shapes.push(filled(rect(x, -1.0, strand_width, under - CUT + 1.0)));
            shapes.push(filled(rect(
                x,
                under + CUT,
                strand_width,
                SIZE + 1.0 - (under + CUT),
            )));
        }
    }
    tile(SIZE, SIZE, shapes)
}

/// 颗粒：单元里撒一把大小不一的点（位置由固定的伪随机数列给出，每次都一样）。压着边界的点
/// 在对边补一份，平铺后看不出接缝。
fn grain() -> Tile {
    const WIDTH: f64 = 24.0;
    const HEIGHT: f64 = 24.0;
    const DOTS: u64 = 34;
    let mut state: u64 = 0x9E37_79B9_7F4A_7C15;
    // xorshift64：不引随机数库，输出只取决于种子
    let mut next = || {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        state
    };
    let unit = |bits: u64| (bits % 10_000) as f64 / 10_000.0;
    let mut shapes = Vec::new();
    for _ in 0..DOTS {
        let cx = unit(next()) * WIDTH;
        let cy = unit(next()) * HEIGHT;
        let r = 0.35 + unit(next()) * 0.75;
        for dx in [-WIDTH, 0.0, WIDTH] {
            for dy in [-HEIGHT, 0.0, HEIGHT] {
                let (x, y) = (cx + dx, cy + dy);
                // 九份里只留落在单元里（含压着边）的那一份
                if x + r >= 0.0 && x - r <= WIDTH && y + r >= 0.0 && y - r <= HEIGHT {
                    shapes.push(filled(circle(x, y, r)));
                }
            }
        }
    }
    tile(WIDTH, HEIGHT, shapes)
}

/// 蜂巢：一个个尖顶六边形描边，相邻的共用一条边（描两遍同色，看不出来）。单元是一行两列的
/// 周期，多画一圈伸到邻格里的，边界上的半截六边形才接得上。
fn honeycomb() -> Tile {
    const SIDE: f64 = 5.0;
    let row = 3f64.sqrt() * SIDE;
    let mut shapes = Vec::new();
    for column in -1..=2 {
        for line in -1..=2 {
            // 奇数列整体下沉半个行距
            let cx = 1.5 * SIDE * column as f64;
            let cy = (line as f64 + 0.5 * (column & 1) as f64) * row;
            let half = row / 2.0;
            shapes.push(stroke(&format!(
                "M{} {}L{} {}L{} {}L{} {}L{} {}L{} {}Z",
                num(cx),
                num(cy - SIDE),
                num(cx + half),
                num(cy - SIDE / 2.0),
                num(cx + half),
                num(cy + SIDE / 2.0),
                num(cx),
                num(cy + SIDE),
                num(cx - half),
                num(cy + SIDE / 2.0),
                num(cx - half),
                num(cy - SIDE / 2.0),
            )));
        }
    }
    tile(3.0 * SIDE, row, shapes)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn paint_of(style: TileStyle) -> PatternPaint {
        paint(style.family(), style, "#191919", "#ffffff")
    }

    #[test]
    fn every_style_has_a_positive_sized_tile_with_paths() {
        for style in TILE_STYLES {
            let tile = tile_of(*style);
            assert!(tile.width > 0.0 && tile.height > 0.0, "{style:?}");
            assert!(!tile.shapes.is_empty(), "{style:?}");
            for shape in &tile.shapes {
                assert!(shape.d.starts_with('M'), "{style:?}: {}", shape.d);
                assert!(
                    shape.stroke.is_none_or(|width| width > 0.0),
                    "{style:?}: {}",
                    shape.d
                );
            }
        }
    }

    #[test]
    fn the_catalog_lists_patterns_first_then_textures() {
        assert_eq!(TILE_STYLES.len(), 16);
        let patterns = styles_of(FillKind::Pattern);
        let textures = styles_of(FillKind::Texture);
        assert_eq!(patterns.len(), 8);
        assert_eq!(textures.len(), 8);
        assert!(patterns
            .iter()
            .all(|style| style.family() == FillKind::Pattern));
        assert!(textures
            .iter()
            .all(|style| style.family() == FillKind::Texture));
        // 两族首尾相接就是整张表，顺序不变
        let joined: Vec<TileStyle> = patterns.iter().chain(textures).copied().collect();
        assert_eq!(joined, TILE_STYLES);
        // 不是图案 / 纹理的种类没有样式可列
        assert!(styles_of(FillKind::Solid).is_empty());
    }

    #[test]
    fn some_tiles_match_their_designs() {
        let diagonal = tile_of(TileStyle::Diagonal);
        assert_eq!((diagonal.width, diagonal.height), (8.0, 8.0));
        assert_eq!(diagonal.shapes.len(), 3);
        assert_eq!(diagonal.shapes[0].d, "M-2 10L10 -2");
        assert_eq!(diagonal.shapes[0].stroke, Some(1.0));

        let dots = tile_of(TileStyle::Dots);
        assert_eq!(dots.shapes.len(), 2);
        assert!(dots.shapes.iter().all(|shape| shape.stroke.is_none()));
        assert_eq!(dots.shapes[0].d, "M1 2A1 1 0 1 1 3 2A1 1 0 1 1 1 2Z");

        let brick = tile_of(TileStyle::Brick);
        assert_eq!((brick.width, brick.height), (16.0, 8.0));
        assert_eq!(brick.shapes.len(), 6);

        let cross = tile_of(TileStyle::CrossHatch);
        assert_eq!(cross.shapes.len(), 6, "两组斜线");
        assert_eq!(tile_of(TileStyle::Wave).shapes.len(), 1);
        assert_eq!(tile_of(TileStyle::Scales).shapes.len(), 5);
        assert_eq!(
            tile_of(TileStyle::Zigzag).shapes[0].d,
            "M-3 1.5L0 4.5L3 1.5L6 4.5L9 1.5"
        );
    }

    #[test]
    fn weave_breaks_the_strand_that_passes_underneath() {
        // 编织：四条线带各断成两段
        let weave = tile_of(TileStyle::Weave);
        assert_eq!((weave.width, weave.height), (16.0, 16.0));
        assert_eq!(weave.shapes.len(), 8);
        assert!(
            weave.shapes.iter().all(|shape| shape.stroke.is_none()),
            "线带是填充的矩形"
        );
        // 第 0 行横线带在第 0 列（中心 x = 4）让位：剩下 x ∈ [-1, 1] 与 [7, 17]
        assert_eq!(weave.shapes[0].d, "M-1 2H1V6H-1Z");
        assert_eq!(weave.shapes[1].d, "M7 2H17V6H7Z");
        // 第 1 行横线带在第 1 列让位：剩下 [-1, 9] 与 [15, 17]
        assert_eq!(weave.shapes[2].d, "M-1 10H9V14H-1Z");
        assert_eq!(weave.shapes[3].d, "M15 10H17V14H15Z");
        // 竖向线带同理：第 0 列在第 1 行让位，第 1 列在第 0 行让位
        assert_eq!(weave.shapes[4].d, "M2 -1H6V9H2Z");
        assert_eq!(weave.shapes[5].d, "M2 15H6V17H2Z");
        assert_eq!(weave.shapes[6].d, "M10 -1H14V1H10Z");
        assert_eq!(weave.shapes[7].d, "M10 7H14V17H10Z");
        // 席纹：同样的上下关系，每条线带是两根细线（先左后右、先下后上各一根）
        let basket = tile_of(TileStyle::Basket);
        assert_eq!(basket.shapes.len(), 16);
        assert_eq!(basket.shapes[0].d, "M-1 2.3H1V3.7H-1Z");
        assert_eq!(basket.shapes[1].d, "M7 2.3H17V3.7H7Z");
        assert_eq!(basket.shapes[2].d, "M-1 4.3H1V5.7H-1Z");
        assert_eq!(basket.shapes[3].d, "M7 4.3H17V5.7H7Z");
    }

    /// 圆的路径数据 → (左端点 x, 圆心 y, 半径)。
    fn circle_of(d: &str) -> (f64, f64, f64) {
        let mut parts = d.split('A');
        let head = parts.next().expect("起点").trim_start_matches('M');
        let (left, cy) = head.split_once(' ').expect("起点坐标");
        let radius = parts
            .next()
            .expect("第一段半圆")
            .split(' ')
            .next()
            .expect("半径");
        (
            left.parse().expect("x"),
            cy.parse().expect("y"),
            radius.parse().expect("r"),
        )
    }

    #[test]
    fn grain_is_the_same_speckle_every_time_and_covers_the_edges() {
        let first = tile_of(TileStyle::Grain);
        let again = tile_of(TileStyle::Grain);
        assert_eq!(first, again, "不引随机数：每次撒出来的是同一把点");
        assert_eq!((first.width, first.height), (24.0, 24.0));
        assert!(first.shapes.len() >= 34);
        // 每一份都是落进单元的圆（含压着边界的）；圆心在单元里的那些至少 34 个，
        // 多出来的是压边的点在对边的副本
        let mut centers_inside = 0;
        for shape in &first.shapes {
            assert!(shape.stroke.is_none());
            let (left, cy, r) = circle_of(&shape.d);
            let cx = left + r;
            assert!(cx + r >= 0.0 && cx - r <= first.width, "{}", shape.d);
            assert!(cy + r >= 0.0 && cy - r <= first.height, "{}", shape.d);
            assert!((0.35..=1.1).contains(&r), "半径 {}", r);
            if (0.0..first.width).contains(&cx) && (0.0..first.height).contains(&cy) {
                centers_inside += 1;
            }
        }
        assert!(
            centers_inside >= 34,
            "每个点在单元里都有一份：{centers_inside}"
        );
        assert!(
            first.shapes.len() > centers_inside,
            "总有些点压着边界，在对边有副本"
        );
    }

    #[test]
    fn honeycomb_tiles_with_a_two_column_period() {
        let tile = tile_of(TileStyle::Honeycomb);
        let row = 3f64.sqrt() * 5.0;
        assert!((tile.width - 15.0).abs() < 1e-9);
        assert!((tile.height - row).abs() < 1e-9);
        // 四列 × 四行 = 16 个六边形，每个六条边
        assert_eq!(tile.shapes.len(), 16);
        for shape in &tile.shapes {
            assert_eq!(shape.d.matches('L').count(), 5, "{}", shape.d);
            assert_eq!(shape.stroke, Some(1.0));
        }
    }

    #[test]
    fn paint_takes_the_family_default_when_the_style_does_not_match() {
        let ok = paint_of(TileStyle::Brick);
        assert_eq!(
            (
                ok.kind,
                ok.style,
                ok.foreground.as_str(),
                ok.background.as_str()
            ),
            (FillKind::Pattern, TileStyle::Brick, "#191919", "#ffffff")
        );
        assert_eq!((ok.width, ok.height), (16.0, 8.0));
        assert_eq!(ok.shapes, tile_of(TileStyle::Brick).shapes);
        // 纹理填充给了图案的样式：按纹理的默认样式画
        let mixed = paint(FillKind::Texture, TileStyle::Dots, "#191919", "#ffffff");
        assert_eq!(
            (mixed.kind, mixed.style),
            (FillKind::Texture, TileStyle::Weave)
        );
        assert_eq!(mixed.shapes, tile_of(TileStyle::Weave).shapes);
    }

    /// 样式名就是语言包里的标识（词条 `ribbon.style.effects.tile.<标识>`），前端按它取显示名。
    #[test]
    fn style_ids_match_the_language_pack_keys() {
        let id = |style: TileStyle| {
            serde_json::to_value(style)
                .expect("style")
                .as_str()
                .expect("string")
                .to_string()
        };
        assert_eq!(id(TileStyle::Diagonal), "diagonal");
        assert_eq!(id(TileStyle::ReverseDiagonal), "reverse_diagonal");
        assert_eq!(id(TileStyle::CrossHatch), "cross_hatch");
        assert_eq!(id(TileStyle::Honeycomb), "honeycomb");
        for style in TILE_STYLES {
            let id = id(*style);
            assert!(
                id.chars().all(|c| c.is_ascii_lowercase() || c == '_'),
                "{id}"
            );
        }
    }
}
