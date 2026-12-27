//! 表格的几何：给定行列数把表格铺进一个矩形，算出每个单元格的位置、尺寸与文字区。
//!
//! 表格没有单独的元素类型：`table_insert` 用内置「矩形」符号生成 `rows × cols` 个单元格，
//! 全部打同一个组标识。相邻单元格紧贴在一起（边界坐标完全相同），每个单元格画自己的 1pt 边框，
//! 公共边上的两笔描边落在同一条线上、重叠成一笔——看上去就是一条共享的边框。
//!
//! 表头的上色只用主题里的颜色：底色取主题填充序列的第一档（默认主题只有白色，退成主色提亮
//! 82% 的浅底），字色按底色深浅选主题文字色或给定的墨色。

mod grid;
mod selection;
mod transform;
pub(crate) use grid::fit_rows;
pub use grid::{edit, CellSpan, TableAction};
#[cfg(test)]
pub use grid::{TableAggregate, TableFormat};
pub(crate) use selection::{has_removal_target, normalize_clipboard, removal_targets};
pub(crate) use transform::{metrics, minimum_scale, reference, transform_boxes};

use super::geom::Bounds;
use super::layers;
use super::model::{Element, Page};
use super::theme::{parse_color, tint_shade, Theme};
use crate::error::{AppError, AppResult};
use std::collections::HashSet;

pub(crate) fn grid_id(element: &Element) -> Option<&str> {
    match element {
        Element::Shape(s) if s.table_cell.is_some() => s.base.group_id.as_deref(),
        _ => None,
    }
}

/// 单格可改内容和样式。平移按整表取对象，不能把锁住的格子留在原地。
pub(crate) fn movement(page: &Page, selected: Vec<Element>) -> Vec<Element> {
    if !selected.iter().any(|e| grid_id(e).is_some()) {
        return selected;
    }
    let groups: HashSet<_> = selected.iter().filter_map(grid_id).collect();
    let ids: HashSet<_> = selected.iter().map(|e| &e.base().id).collect();
    let blocked: HashSet<_> = page
        .elements
        .iter()
        .filter(|e| layers::is_locked(page, e) || layers::is_hidden(page, e))
        .filter_map(grid_id)
        .collect();
    page.elements
        .iter()
        .filter(|e| match grid_id(e) {
            Some(id) => groups.contains(id) && !blocked.contains(id),
            None => ids.contains(&e.base().id),
        })
        .cloned()
        .collect()
}

/// 不允许用局部选框单独缩放或旋转表中的某几格。
pub(crate) fn partial_grid<'a>(
    page: &Page,
    selected: impl Iterator<Item = &'a Element> + Clone,
) -> bool {
    let groups: HashSet<_> = selected.clone().filter_map(grid_id).collect();
    if groups.is_empty() {
        return false;
    }
    let ids: HashSet<_> = selected.map(|e| &e.base().id).collect();
    page.elements.iter().any(|e| {
        grid_id(e).is_some_and(|id| groups.contains(id))
            && (!ids.contains(&e.base().id)
                || layers::is_locked(page, e)
                || layers::is_hidden(page, e))
    })
}

/// 行列数的合法范围：1–20。
pub const MIN_SIZE: u32 = 1;
pub const MAX_SIZE: u32 = 20;
/// 单元格文字区的内边距（pt），与 `render::TEXT_PADDING`（文字的默认内边距）一致。
pub const CELL_PADDING: f64 = 4.0;
/// 底色亮暗的分界（r + g + b，与 `theme::quick_styles` 判文字对比度用的是同一个口径）。
const LIGHT_LUMA: i32 = 384;

/// 表格规格：行列数与有没有表头行。表头只影响上色与文字样式，单元格的几何两者相同。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct TableSpec {
    pub rows: u32,
    pub cols: u32,
    pub header: bool,
}

impl TableSpec {
    /// 校验行列数（1–20）。
    pub fn new(rows: u32, cols: u32, header: bool) -> AppResult<Self> {
        validate_size(rows, cols)?;
        Ok(Self { rows, cols, header })
    }
}

/// 行列数必须在 1–20 之间。
pub fn validate_size(rows: u32, cols: u32) -> AppResult<()> {
    if !(MIN_SIZE..=MAX_SIZE).contains(&rows) {
        return Err(AppError::InvalidInput(format!(
            "表格行数需在 {MIN_SIZE}–{MAX_SIZE} 之间（收到 {rows}）"
        )));
    }
    if !(MIN_SIZE..=MAX_SIZE).contains(&cols) {
        return Err(AppError::InvalidInput(format!(
            "表格列数需在 {MIN_SIZE}–{MAX_SIZE} 之间（收到 {cols}）"
        )));
    }
    Ok(())
}

/// 一个单元格：行列号（都从 0 数）与它在页面上的外接框、文字区。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TableCell {
    pub row: u32,
    pub col: u32,
    pub bounds: Bounds,
    /// 按 [`CELL_PADDING`] 内缩后的文字区。
    pub text_box: Bounds,
}

/// 把表格铺进给定矩形：行高均分，列宽默认均分，也可以用列宽权重分配。
///
/// `column_weights` 给 `cols` 个正权重（不必归一化）；为 `None` 时各列等宽。相邻单元格的
/// 边界是同一个坐标（不留缝隙，也不重叠）。外框就是请求的矩形。
pub fn layout(
    spec: &TableSpec,
    x: f64,
    y: f64,
    width: f64,
    height: f64,
    column_weights: Option<&[f64]>,
) -> AppResult<Vec<TableCell>> {
    validate_size(spec.rows, spec.cols)?;
    if !x.is_finite() || !y.is_finite() || !width.is_finite() || !height.is_finite() {
        return Err(AppError::InvalidInput(
            "表格的位置与尺寸得是有限数值".to_string(),
        ));
    }
    if width <= 0.0 || height <= 0.0 {
        return Err(AppError::InvalidInput("表格的宽高都得大于 0".to_string()));
    }
    let widths = column_widths(spec.cols, width, column_weights)?;
    let row_height = height / f64::from(spec.rows);
    let mut cells = Vec::with_capacity((spec.rows * spec.cols) as usize);
    let mut top = y;
    for row in 0..spec.rows {
        // 最后一行的下边贴住外框，吸收浮点累加的误差
        let bottom = if row + 1 == spec.rows {
            y + height
        } else {
            top + row_height
        };
        let mut left = x;
        for col in 0..spec.cols {
            let right = if col + 1 == spec.cols {
                x + width
            } else {
                left + widths[col as usize]
            };
            let bounds = Bounds::from_rect(left, top, right - left, bottom - top);
            cells.push(TableCell {
                row,
                col,
                bounds,
                text_box: text_box_of(bounds),
            });
            left = right;
        }
        top = bottom;
    }
    Ok(cells)
}

/// 单元格文字区：四边各缩进 [`CELL_PADDING`]（单元格比内边距还小时收到 0）。
fn text_box_of(bounds: Bounds) -> Bounds {
    Bounds::from_rect(
        bounds.min_x + CELL_PADDING,
        bounds.min_y + CELL_PADDING,
        (bounds.width() - 2.0 * CELL_PADDING).max(0.0),
        (bounds.height() - 2.0 * CELL_PADDING).max(0.0),
    )
}

/// 各列宽度：默认等分；给了权重就按权重分（权重只需是有限、非负、总和大于 0）。
fn column_widths(cols: u32, width: f64, weights: Option<&[f64]>) -> AppResult<Vec<f64>> {
    let list: Vec<f64> = match weights {
        None => vec![1.0; cols as usize],
        Some(list) => {
            if list.len() != cols as usize {
                return Err(AppError::InvalidInput(format!(
                    "列宽权重得给 {} 个（收到 {}）",
                    cols,
                    list.len()
                )));
            }
            if list
                .iter()
                .any(|weight| !weight.is_finite() || *weight < 0.0)
            {
                return Err(AppError::InvalidInput(
                    "列宽权重得是有限、非负的数".to_string(),
                ));
            }
            list.to_vec()
        }
    };
    let total: f64 = list.iter().sum();
    if !total.is_finite() || total <= 0.0 {
        return Err(AppError::InvalidInput("列宽权重不能全为 0".to_string()));
    }
    Ok(list.iter().map(|weight| width * weight / total).collect())
}

/// 表头行的（底色，字色）：都从主题取。
///
/// 底色是主题填充序列的第一档（浅色主题下就是最浅的那一档）。默认主题只有白色——白色表头
/// 与没有底色看不出区别，所以退成主色向白提亮 82% 的浅底（与快速样式的「浅底」同一档）。
/// 字色按底色深浅选：浅底用给定的墨色（通常是默认文字色，深色）、深底用主题文字色，保证看得清。
pub fn header_colors(theme: &Theme, ink: &str) -> (String, String) {
    // 取主题的默认配色方案（颜色都在方案里；主题本身只有方案列表）
    let scheme = theme.default_scheme();
    let first = scheme.fills.first().copied().unwrap_or("#ffffff");
    let fill = if is_white(first) {
        tint_shade(scheme.accents.first().copied().unwrap_or(first), 0.82)
            .unwrap_or_else(|| first.to_string())
    } else {
        first.to_string()
    };
    let text = if is_light(&fill) {
        ink.to_string()
    } else {
        scheme.text.to_string()
    };
    (fill, text)
}

fn is_white(color: &str) -> bool {
    parse_color(color).is_some_and(|(r, g, b, _)| r == 255 && g == 255 && b == 255)
}

fn is_light(color: &str) -> bool {
    parse_color(color)
        .map(|(r, g, b, _)| i32::from(r) + i32::from(g) + i32::from(b) >= LIGHT_LUMA)
        .unwrap_or(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::theme;

    fn spec(rows: u32, cols: u32) -> TableSpec {
        TableSpec::new(rows, cols, false).expect("合法的行列数")
    }

    /// 两个框重叠的面积（只共边时是 0）。
    fn overlap(a: Bounds, b: Bounds) -> f64 {
        let width = (a.max_x.min(b.max_x) - a.min_x.max(b.min_x)).max(0.0);
        let height = (a.max_y.min(b.max_y) - a.min_y.max(b.min_y)).max(0.0);
        width * height
    }

    #[test]
    fn cells_tile_the_requested_rectangle_without_gaps_or_overlap() {
        let cells = layout(&spec(2, 3), 10.0, 20.0, 300.0, 120.0, None).expect("铺表格");
        assert_eq!(cells.len(), 6);
        // 外框 = 请求的矩形
        let outer = cells
            .iter()
            .map(|cell| cell.bounds)
            .reduce(|a, b| a.union(b))
            .expect("有单元格");
        assert_eq!(outer, Bounds::from_rect(10.0, 20.0, 300.0, 120.0));
        // 三列等宽 100、两行等高 60，编好号
        for cell in &cells {
            assert_eq!(cell.bounds.width(), 100.0);
            assert_eq!(cell.bounds.height(), 60.0);
            assert_eq!(cell.bounds.min_x, 10.0 + f64::from(cell.col) * 100.0);
            assert_eq!(cell.bounds.min_y, 20.0 + f64::from(cell.row) * 60.0);
        }
        assert_eq!((cells[0].row, cells[0].col), (0, 0));
        assert_eq!((cells[5].row, cells[5].col), (1, 2));
        // 两两不重叠（相邻格只共一条边）
        for (index, a) in cells.iter().enumerate() {
            for b in &cells[index + 1..] {
                assert_eq!(overlap(a.bounds, b.bounds), 0.0, "单元格不应重叠");
            }
        }
    }

    #[test]
    fn text_box_keeps_the_cell_padding() {
        let cells = layout(&spec(1, 1), 0.0, 0.0, 90.0, 36.0, None).expect("铺表格");
        let bounds = cells[0].bounds;
        assert_eq!(
            cells[0].text_box,
            Bounds::from_rect(bounds.min_x + 4.0, bounds.min_y + 4.0, 82.0, 28.0)
        );
        // 与文字渲染用的默认内边距是同一个值
        assert_eq!(CELL_PADDING, crate::engine::render::TEXT_PADDING);
    }

    #[test]
    fn column_weights_split_the_width() {
        let cells = layout(&spec(1, 3), 0.0, 0.0, 400.0, 30.0, Some(&[1.0, 2.0, 1.0]))
            .expect("按权重铺表格");
        let widths: Vec<f64> = cells.iter().map(|cell| cell.bounds.width()).collect();
        assert_eq!(widths, vec![100.0, 200.0, 100.0]);
        // 边界首尾相接
        for pair in cells.windows(2) {
            assert_eq!(pair[0].bounds.max_x, pair[1].bounds.min_x);
        }
        assert_eq!(cells[2].bounds.max_x, 400.0);
    }

    #[test]
    fn out_of_range_sizes_are_input_errors() {
        for (rows, cols) in [(0, 1), (1, 0), (21, 1), (1, 21), (0, 0)] {
            let err = TableSpec::new(rows, cols, false).expect_err("越界应当拒绝");
            assert_eq!(err.code(), "invalid_input", "{rows}×{cols}");
        }
    }

    #[test]
    fn bad_rectangles_and_weights_are_input_errors() {
        let table = spec(1, 2);
        for (x, y, width, height) in [
            (f64::NAN, 0.0, 10.0, 10.0),
            (0.0, f64::INFINITY, 10.0, 10.0),
            (0.0, 0.0, 0.0, 10.0),
            (0.0, 0.0, 10.0, -1.0),
        ] {
            assert_eq!(
                layout(&table, x, y, width, height, None)
                    .expect_err("非法矩形应当拒绝")
                    .code(),
                "invalid_input"
            );
        }
        for weights in [
            vec![1.0],
            vec![1.0, 1.0, 1.0],
            vec![1.0, -1.0],
            vec![1.0, f64::NAN],
            vec![0.0, 0.0],
        ] {
            assert_eq!(
                layout(&table, 0.0, 0.0, 100.0, 10.0, Some(&weights))
                    .expect_err("非法权重应当拒绝")
                    .code(),
                "invalid_input",
                "{weights:?}"
            );
        }
    }

    #[test]
    fn header_colors_come_from_the_theme() {
        let default = theme::find("default").expect("默认主题");
        let (fill, text) = header_colors(default, "#191919");
        // 默认主题只有白色填充：退成主色的浅底，字用默认墨色
        assert_eq!(fill, "#d1e8ff");
        assert_eq!(text, "#191919");

        let business = theme::find("business").expect("商务主题");
        assert_eq!(
            header_colors(business, "#191919"),
            ("#e8f1fd".to_string(), "#191919".to_string())
        );

        // 深色主题的浅色填充：字跟着主题走，保证对比度
        let night = theme::find("night").expect("深色主题");
        let (fill, text) = header_colors(night, "#191919");
        assert_eq!(fill, "#262e38");
        assert_eq!(text, night.default_scheme().text);
    }
}
