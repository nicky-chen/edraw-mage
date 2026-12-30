use super::{invalid, AppResult, CellSpan, Grid};
use crate::engine::{model::Fill, theme::validate_color};
use serde::Deserialize;
use ts_rs::TS;

const TOP: u8 = 1;
const RIGHT: u8 = 2;
const BOTTOM: u8 = 4;
const LEFT: u8 = 8;
const SIDES: u8 = 15;
const DOWN: u8 = 16;
const UP: u8 = 32;

#[derive(Debug, Clone, Copy, PartialEq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TableFormat.ts")]
pub enum TableFormat {
    All,
    None,
    Outside,
    Inside,
    Horizontal,
    Vertical,
    Top,
    Bottom,
    Left,
    Right,
    DiagonalDown,
    DiagonalUp,
    PadNone,
    PadNarrow,
    PadNormal,
    PadWide,
    BandRows,
    BandColumns,
    Header,
}

impl CellSpan {
    // 边沿顺时针编码。普通四边不额外落盘。
    fn mask(&self) -> u8 {
        self.edges.unwrap_or(SIDES)
    }
    fn set_mask(&mut self, mask: u8) {
        self.edges = (mask != SIDES).then_some(mask);
    }
    pub(crate) fn border_path(&self, w: f64, h: f64) -> kurbo::BezPath {
        use kurbo::BezPath;
        let mask = self.mask();
        let mut path = BezPath::new();
        let corners = [(0., 0.), (w, 0.), (w, h), (0., h)];
        // 从缺边之后起笔，连续边共享拐角与虚线相位。
        let start = (0..4)
            .find(|i| mask & (1 << i) == 0)
            .map_or(0, |i| (i + 1) % 4);
        let mut drawing = false;
        for k in 0..4 {
            let i = (start + k) % 4;
            if mask & (1 << i) == 0 {
                drawing = false;
                continue;
            }
            if !drawing {
                path.move_to(corners[i]);
            }
            path.line_to(corners[(i + 1) % 4]);
            drawing = true;
        }
        if mask & SIDES == SIDES {
            path.close_path();
        }
        if mask & DOWN != 0 {
            path.move_to(corners[0]);
            path.line_to(corners[2]);
        }
        if mask & UP != 0 {
            path.move_to(corners[3]);
            path.line_to(corners[1]);
        }
        path
    }
}

impl Grid {
    pub(super) fn format(
        &mut self,
        row: usize,
        col: usize,
        bottom: usize,
        right: usize,
        mode: TableFormat,
        color: &str,
    ) -> AppResult<()> {
        if row > bottom || col > right || bottom >= self.heights.len() || right >= self.widths.len()
        {
            return Err(invalid());
        }
        let mut clear = Vec::new();
        for cell in &mut self.cells {
            let span = cell.table_cell.as_mut().ok_or_else(invalid)?;
            let r = span.row;
            let c = span.col;
            let b = r + span.heights.len() - 1;
            let last = c + span.widths.len() - 1;
            if r > bottom || c > right || b < row || last < col {
                continue;
            }
            if r < row || c < col || b > bottom || last > right {
                return Err(invalid());
            }
            let p = &cell.base.protection;
            if p.style || p.group_style {
                return Err(invalid());
            }
            let outside = (u8::from(r == row) * TOP)
                | (u8::from(c == col) * LEFT)
                | (u8::from(b == bottom) * BOTTOM)
                | (u8::from(last == right) * RIGHT);
            let inside = SIDES ^ outside;
            let old = span.mask();
            let mask = match mode {
                TableFormat::All => SIDES,
                TableFormat::None => 0,
                TableFormat::Outside => outside,
                TableFormat::Inside => inside,
                TableFormat::Horizontal => inside & (TOP | BOTTOM),
                TableFormat::Vertical => inside & (LEFT | RIGHT),
                TableFormat::Top => old | (outside & TOP),
                TableFormat::Bottom => old | (outside & BOTTOM),
                TableFormat::Left => old | (outside & LEFT),
                TableFormat::Right => old | (outside & RIGHT),
                TableFormat::DiagonalDown => old ^ DOWN,
                TableFormat::DiagonalUp => old ^ UP,
                TableFormat::PadNone
                | TableFormat::PadNarrow
                | TableFormat::PadNormal
                | TableFormat::PadWide => {
                    span.padding = match mode {
                        TableFormat::PadNone => Some(0),
                        TableFormat::PadNarrow => Some(2),
                        TableFormat::PadWide => Some(8),
                        _ => None,
                    };
                    continue;
                }
                TableFormat::Header | TableFormat::BandRows | TableFormat::BandColumns => {
                    if mode == TableFormat::Header && r != row {
                        continue;
                    }
                    if p.group_fill {
                        return Err(invalid());
                    }
                    let color = validate_color(color, "单元格填充色")?;
                    let index = if mode == TableFormat::BandColumns {
                        c - col
                    } else {
                        r - row
                    };
                    let on = if mode == TableFormat::Header {
                        if p.text {
                            return Err(invalid());
                        }
                        let text = cell.text.get_or_insert_with(|| {
                            crate::engine::model::TextProps::new("", Default::default())
                        });
                        text.style.bold = true;
                        true
                    } else {
                        index.is_multiple_of(2)
                    };
                    cell.style.fill = if on { Fill::solid(color) } else { Fill::none() };
                    continue;
                }
            };
            span.set_mask(mask);
            if mask != 0 && cell.style.stroke.width == 0. {
                cell.style.stroke.width = 1.;
            }
            // 相邻单元格各自描边，隐藏公共边时也要清掉邻格的另一笔。
            let hidden = outside & !mask;
            if hidden & TOP != 0 && r > 0 {
                for &cell in &self.slots[r - 1][c..=last] {
                    clear.push((cell, BOTTOM));
                }
            }
            if hidden & BOTTOM != 0 && b + 1 < self.heights.len() {
                for &cell in &self.slots[b + 1][c..=last] {
                    clear.push((cell, TOP));
                }
            }
            if hidden & LEFT != 0 && c > 0 {
                for line in &self.slots[r..=b] {
                    clear.push((line[c - 1], RIGHT));
                }
            }
            if hidden & RIGHT != 0 && last + 1 < self.widths.len() {
                for line in &self.slots[r..=b] {
                    clear.push((line[last + 1], LEFT));
                }
            }
        }
        for (id, side) in clear {
            let cell = &mut self.cells[id];
            let span = cell.table_cell.as_mut().ok_or_else(invalid)?;
            if span.mask() & side == 0 {
                continue;
            }
            let partial = if side == TOP || side == BOTTOM {
                span.col < col || span.col + span.widths.len() > right + 1
            } else {
                span.row < row || span.row + span.heights.len() > bottom + 1
            };
            let p = &cell.base.protection;
            if partial || p.style || p.group_style {
                return Err(invalid());
            }
            span.set_mask(span.mask() & !side);
        }
        Ok(())
    }
}
