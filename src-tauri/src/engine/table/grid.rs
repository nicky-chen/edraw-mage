//! 单元格仍是可独立设样式的矩形。只在编辑时还原占位网格，合并区每个位置引用同一形状。
mod format;
use super::MAX_SIZE;
use crate::engine::geom::{element_center, rotate_vector, to_document, Point};
use crate::engine::model::{Element, Endpoint, Page, PortRef, ShapeElement, ShapeKind, TextProps};
use crate::engine::{layers, ops, render};
use crate::error::{AppError, AppResult};
pub use format::TableFormat;
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use ts_rs::TS;

const LIMIT: usize = MAX_SIZE as usize;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/CellSpan.ts")]
pub struct CellSpan {
    pub row: usize,
    pub col: usize,
    // 仅存本格跨越的行高与列宽比例。整组缩放后按实际尺寸还原。
    pub heights: Vec<f64>,
    pub widths: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub edges: Option<u8>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub padding: Option<u8>,
}
impl CellSpan {
    pub fn single(row: usize, col: usize) -> Box<Self> {
        Box::new(Self {
            row,
            col,
            heights: vec![1.],
            widths: vec![1.],
            edges: None,
            padding: None,
        })
    }
    pub fn of(shape: &ShapeElement) -> Option<Self> {
        let data = shape.table_cell.as_ref()?;
        let scale = |start: usize, values: &[f64], size: f64| {
            if values.is_empty()
                || start.checked_add(values.len())? > LIMIT
                || !size.is_finite()
                || size <= 0.
                || values.iter().any(|n| !n.is_finite() || *n <= 0.)
            {
                return None;
            }
            let total: f64 = values.iter().sum();
            total
                .is_finite()
                .then(|| values.iter().map(|n| n / total * size).collect())
        };
        shape.base.group_id.as_ref()?;
        Some(Self {
            row: data.row,
            col: data.col,
            heights: scale(data.row, &data.heights, shape.base.height)?,
            widths: scale(data.col, &data.widths, shape.base.width)?,
            edges: data.edges,
            padding: data.padding,
        })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TableAggregate.ts")]
pub enum TableAggregate {
    Sum,
    Average,
    Min,
    Max,
}

#[derive(Clone, Debug, PartialEq, Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/TableAction.ts")]
pub enum TableAction {
    Insert {
        column: bool,
        index: usize,
    },
    Delete {
        column: bool,
        index: usize,
        #[serde(default)]
        #[ts(optional)]
        end: Option<usize>,
    },
    Size {
        column: bool,
        index: usize,
        value: f64,
        #[serde(default)]
        #[ts(optional)]
        end: Option<usize>,
    },
    Distribute {
        column: bool,
        start: usize,
        end: usize,
    },
    Format {
        row: usize,
        col: usize,
        bottom: usize,
        right: usize,
        mode: TableFormat,
        color: String,
    },
    Write {
        row: usize,
        col: usize,
        values: Vec<Vec<String>>,
    },
    Aggregate {
        row: usize,
        col: usize,
        bottom: usize,
        right: usize,
        operation: TableAggregate,
    },
    Merge {
        row: usize,
        col: usize,
        bottom: usize,
        right: usize,
    },
    Split {
        row: usize,
        col: usize,
    },
    Paste {
        row: usize,
        col: usize,
        text: String,
    },
}

impl TableAction {
    pub(crate) fn refits_text(&self) -> bool {
        matches!(
            self,
            Self::Write { .. }
                | Self::Paste { .. }
                | Self::Merge { .. }
                | Self::Aggregate { .. }
                | Self::Format {
                    mode: TableFormat::PadNone
                        | TableFormat::PadNarrow
                        | TableFormat::PadNormal
                        | TableFormat::PadWide,
                    ..
                }
        )
    }
}

fn invalid() -> AppError {
    AppError::InvalidInput(
        "请选中完整、未锁定且各单元格方向一致的表格，并检查行列范围和合并区域".into(),
    )
}

struct Grid {
    cells: Vec<ShapeElement>,
    slots: Vec<Vec<usize>>,
    widths: Vec<f64>,
    heights: Vec<f64>,
    anchor: Point,
    angle: f64,
    redirects: HashMap<String, String>,
}

impl Grid {
    fn read(page: &Page, selected: &[String], group: &str) -> AppResult<Self> {
        let mut cells = Vec::new();
        let mut slots = vec![vec![usize::MAX; LIMIT]; LIMIT];
        let mut widths = Vec::new();
        let mut heights = Vec::new();
        let mut layer = None;
        for e in page
            .elements
            .iter()
            .filter(|e| e.base().group_id.as_deref() == Some(group))
        {
            let Element::Shape(shape) = e else {
                return Err(invalid());
            };
            let b = &shape.base;
            if !b.rotation.is_finite()
                || shape.shape != ShapeKind::Rectangle
                || layers::is_locked(page, e)
                || layers::is_hidden(page, e)
                || !selected.contains(&b.id)
                || layer.get_or_insert(&b.layer_id) != &&b.layer_id
            {
                return Err(invalid());
            }
            let span = CellSpan::of(shape).ok_or_else(invalid)?;
            for (r, h) in span.heights.iter().enumerate() {
                let row = span.row + r;
                if heights.len() <= row {
                    heights.resize(row + 1, 0.);
                }
                heights[row] = *h;
                for (c, w) in span.widths.iter().enumerate() {
                    let col = span.col + c;
                    if widths.len() <= col {
                        widths.resize(col + 1, 0.);
                    }
                    widths[col] = *w;
                    if slots[row][col] != usize::MAX {
                        return Err(invalid());
                    }
                    slots[row][col] = cells.len();
                }
            }
            cells.push(shape.clone());
        }
        if cells.len() != selected.len() || cells.is_empty() {
            return Err(invalid());
        }
        slots.truncate(heights.len());
        for row in &mut slots {
            row.truncate(widths.len());
            if row.contains(&usize::MAX) {
                return Err(invalid());
            }
        }
        let origin = &cells[slots[0][0]].base;
        let grid = Self {
            anchor: to_document(origin, Point::ZERO),
            angle: origin.rotation,
            cells,
            slots,
            widths,
            heights,
            redirects: HashMap::new(),
        };
        for cell in &grid.cells {
            let span = CellSpan::of(cell).ok_or_else(invalid)?;
            let ok = |actual: f64, expected: f64| (actual - expected).abs() < 1e-4;
            let local = rotate_vector(
                to_document(&cell.base, Point::ZERO).sub(grid.anchor),
                -grid.angle,
            );
            if !ok(cell.base.rotation, grid.angle)
                || !ok(local.x, grid.widths[..span.col].iter().sum())
                || !ok(local.y, grid.heights[..span.row].iter().sum())
                || !span
                    .heights
                    .iter()
                    .zip(&grid.heights[span.row..])
                    .all(|(a, b)| ok(*a, *b))
                || !span
                    .widths
                    .iter()
                    .zip(&grid.widths[span.col..])
                    .all(|(a, b)| ok(*a, *b))
            {
                return Err(invalid());
            }
        }
        Ok(grid)
    }
    fn fresh(&mut self, from: usize) -> usize {
        let src = &self.cells[from];
        let mut cell = ShapeElement::new(0., 0., 1., 1., ShapeKind::Rectangle);
        cell.base.group_id = src.base.group_id.clone();
        cell.base.layer_id = src.base.layer_id.clone();
        cell.base.rotation = self.angle;
        cell.style = src.style.clone();
        cell.table_cell = src.table_cell.clone();
        cell.text = src.text.clone();
        if let Some(text) = &mut cell.text {
            text.content.clear();
        }
        self.cells.push(cell);
        self.cells.len() - 1
    }
    fn axis(&mut self, column: bool) -> &mut Vec<f64> {
        if column {
            &mut self.widths
        } else {
            &mut self.heights
        }
    }
    fn insert(&mut self, column: bool, index: usize) -> AppResult<()> {
        let axis = self.axis(column);
        let n = axis.len();
        if index > n || n >= LIMIT {
            return Err(invalid());
        }
        axis.insert(index, axis[index.min(n - 1)]);
        let count = if column {
            self.heights.len()
        } else {
            self.widths.len()
        };
        let mut values = Vec::with_capacity(count);
        for i in 0..count {
            let at = |k: usize| {
                if column {
                    self.slots[i][k]
                } else {
                    self.slots[k][i]
                }
            };
            let src = at(index.min(n - 1));
            // 插在一个合并格内部时延长原跨格，边界处新建独立单元格。
            let id = if index > 0 && index < n && src == at(index - 1) {
                src
            } else {
                self.fresh(src)
            };
            values.push(id);
        }
        if column {
            for (row, id) in self.slots.iter_mut().zip(values) {
                row.insert(index, id);
            }
        } else {
            self.slots.insert(index, values);
        }
        Ok(())
    }
    fn merge(&mut self, row: usize, col: usize, bottom: usize, right: usize) -> AppResult<()> {
        if row > bottom || col > right || bottom >= self.heights.len() || right >= self.widths.len()
        {
            return Err(invalid());
        }
        let first = self.slots[row][col];
        let mut ids = HashSet::new();
        let mut contents = Vec::new();
        for line in &self.slots[row..=bottom] {
            for &id in &line[col..=right] {
                if ids.insert(id) {
                    if let Some(text) = self.cells[id]
                        .text
                        .as_ref()
                        .filter(|t| !t.content.is_empty())
                    {
                        contents.push(text.content.clone());
                    }
                    if id != first {
                        self.redirects.insert(
                            self.cells[id].base.id.clone(),
                            self.cells[first].base.id.clone(),
                        );
                    }
                }
            }
        }
        if ids.len() < 2 {
            return Err(invalid());
        }
        for (r, line) in self.slots.iter_mut().enumerate() {
            for (c, id) in line.iter_mut().enumerate() {
                if ids.contains(id) {
                    if !(row..=bottom).contains(&r) || !(col..=right).contains(&c) {
                        return Err(invalid());
                    }
                    *id = first;
                }
            }
        }
        self.set_text(first, contents.join("\n"));
        Ok(())
    }
    fn set_text(&mut self, id: usize, value: String) {
        self.cells[id]
            .text
            .get_or_insert_with(|| TextProps::new("", Default::default()))
            .content = value;
    }
    fn write(&mut self, row: usize, col: usize, values: Vec<Vec<String>>) -> AppResult<()> {
        let width = values.first().map_or(0, Vec::len);
        if row >= self.heights.len()
            || col >= self.widths.len()
            || width == 0
            || values.len() > LIMIT - row
            || width > LIMIT - col
            || values.iter().any(|line| line.len() != width)
            || values.iter().flatten().map(String::len).sum::<usize>() > 1024 * 1024
        {
            return Err(invalid());
        }
        let original_count = self.cells.len();
        let bottom = row + values.len();
        let right = col + width;
        while self.heights.len() < bottom {
            self.insert(false, self.heights.len())?;
        }
        while self.widths.len() < right {
            self.insert(true, self.widths.len())?;
        }
        // 合并区域必须完整覆盖，非左上角的空占位不覆盖文字。
        for (dr, line) in values.into_iter().enumerate() {
            for (dc, value) in line.into_iter().enumerate() {
                let id = self.slots[row + dr][col + dc];
                // 新补的格子只继承样式，不复用原格的行列地址。
                if id < original_count {
                    let span = self.cells[id].table_cell.as_ref().ok_or_else(invalid)?;
                    if span.row < row
                        || span.col < col
                        || span.row + span.heights.len() > bottom
                        || span.col + span.widths.len() > right
                    {
                        return Err(invalid());
                    }
                    if (span.row, span.col) != (row + dr, col + dc) {
                        if value.is_empty() {
                            continue;
                        }
                        return Err(invalid());
                    }
                }
                self.set_text(id, value);
            }
        }
        Ok(())
    }
    fn aggregate(
        &mut self,
        row: usize,
        col: usize,
        bottom: usize,
        right: usize,
        operation: TableAggregate,
    ) -> AppResult<()> {
        if row > bottom || col > right || bottom >= self.heights.len() || right >= self.widths.len()
        {
            return Err(invalid());
        }
        let mut results = Vec::new();
        for c in col..=right {
            let mut numbers = Vec::new();
            for line in &self.slots[row..=bottom] {
                let cell = &self.cells[line[c]];
                let span = cell.table_cell.as_ref().ok_or_else(invalid)?;
                if span.widths.len() != 1 || span.heights.len() != 1 {
                    return Err(invalid());
                }
                if let Some(n) = cell
                    .text
                    .as_ref()
                    .and_then(|t| t.content.trim().parse::<f64>().ok())
                {
                    if !n.is_finite() {
                        return Err(invalid());
                    }
                    numbers.push(n);
                }
            }
            if numbers.is_empty() {
                continue;
            }
            let value = match operation {
                TableAggregate::Sum => numbers.iter().sum(),
                TableAggregate::Average => numbers.iter().sum::<f64>() / numbers.len() as f64,
                TableAggregate::Min => numbers.into_iter().fold(f64::INFINITY, f64::min),
                TableAggregate::Max => numbers.into_iter().fold(f64::NEG_INFINITY, f64::max),
            };
            if !value.is_finite() {
                return Err(invalid());
            }
            // 消除 0.1 + 0.2 这类二进制尾差。极大值和整数保留原精度。
            let rounded = format!("{value:.14e}").parse::<f64>().unwrap_or(value);
            let display = if value.fract() == 0. || !rounded.is_finite() {
                value
            } else {
                rounded
            };
            results.push((c, display.to_string()));
        }
        if results.is_empty() {
            return Err(invalid());
        }
        self.insert(false, bottom + 1)?;
        for (c, value) in results {
            self.set_text(self.slots[bottom + 1][c], value);
        }
        Ok(())
    }
    fn apply(&mut self, action: TableAction) -> AppResult<()> {
        match action {
            TableAction::Format {
                row,
                col,
                bottom,
                right,
                mode,
                color,
            } => self.format(row, col, bottom, right, mode, &color)?,
            TableAction::Write { row, col, values } => self.write(row, col, values)?,
            TableAction::Aggregate {
                row,
                col,
                bottom,
                right,
                operation,
            } => self.aggregate(row, col, bottom, right, operation)?,
            TableAction::Distribute { column, start, end } => {
                let axis = self.axis(column);
                if start >= end || end >= axis.len() {
                    return Err(invalid());
                }
                let parts = &mut axis[start..=end];
                let average = parts.iter().sum::<f64>() / parts.len() as f64;
                if !average.is_finite() {
                    return Err(invalid());
                }
                parts.fill(average);
            }
            TableAction::Size {
                column,
                index,
                value,
                end,
            } => {
                let last = end.unwrap_or(index);
                let axis = self.axis(column);
                if index > last || last >= axis.len() || !(4.0..=4096.0).contains(&value) {
                    return Err(invalid());
                }
                axis[index..=last].fill(value);
            }
            TableAction::Insert { column, index } => self.insert(column, index)?,
            TableAction::Delete { column, index, end } => {
                let last = end.unwrap_or(index);
                let axis = self.axis(column);
                if index > last || last >= axis.len() || (index == 0 && last + 1 == axis.len()) {
                    return Err(invalid());
                }
                // 先缩短槽位，最后一次性重建跨格、检查保护并解除被删端点。
                axis.drain(index..=last);
                if column {
                    for line in &mut self.slots {
                        line.drain(index..=last);
                    }
                } else {
                    self.slots.drain(index..=last);
                }
            }
            TableAction::Merge {
                row,
                col,
                bottom,
                right,
            } => self.merge(row, col, bottom, right)?,
            TableAction::Split { row, col } => {
                let target = *self
                    .slots
                    .get(row)
                    .and_then(|l| l.get(col))
                    .ok_or_else(invalid)?;
                let mut first = true;
                for r in 0..self.heights.len() {
                    for c in 0..self.widths.len() {
                        if self.slots[r][c] == target {
                            if first {
                                first = false;
                            } else {
                                self.slots[r][c] = self.fresh(target);
                            }
                        }
                    }
                }
            }
            TableAction::Paste { row, col, text } => {
                if row >= self.heights.len() || col >= self.widths.len() || text.len() > 1024 * 1024
                {
                    return Err(invalid());
                }
                let mut touched = HashSet::new();
                let data = text.replace("\r\n", "\n").replace('\r', "\n");
                for (dr, line) in data
                    .strip_suffix('\n')
                    .unwrap_or(&data)
                    .split('\n')
                    .enumerate()
                {
                    if row + dr >= self.heights.len() {
                        self.insert(false, self.heights.len())?
                    }
                    for (dc, value) in line.split('\t').enumerate() {
                        if col + dc >= self.widths.len() {
                            self.insert(true, self.widths.len())?
                        }
                        let id = self.slots[row + dr][col + dc];
                        if !touched.insert(id) {
                            return Err(invalid());
                        }
                        self.set_text(id, value.into());
                    }
                }
            }
        }
        Ok(())
    }
    fn finish(mut self, page: &Page, group: &str) -> AppResult<ops::ChangeSet> {
        let mut placed = HashMap::new();
        let mut ordered = Vec::new();
        let mut y = 0.;
        for (r, line) in self.slots.iter().enumerate() {
            let mut x = 0.;
            for (c, &idx) in line.iter().enumerate() {
                if (r == 0 || self.slots[r - 1][c] != idx) && (c == 0 || line[c - 1] != idx) {
                    let cell = &mut self.cells[idx];
                    let rows = self.slots[r..].iter().take_while(|l| l[c] == idx).count();
                    let cols = line[c..].iter().take_while(|&&i| i == idx).count();
                    let span = CellSpan {
                        row: r,
                        col: c,
                        heights: self.heights[r..r + rows].to_vec(),
                        widths: self.widths[c..c + cols].to_vec(),
                        edges: cell.table_cell.as_ref().and_then(|s| s.edges),
                        padding: cell.table_cell.as_ref().and_then(|s| s.padding),
                    };
                    // 格子本身绕中心旋转。先放置局部中心，再还原模型未旋转时的左上角。
                    let width: f64 = span.widths.iter().sum();
                    let height: f64 = span.heights.iter().sum();
                    let half = Point::new(width / 2., height / 2.);
                    let center = self
                        .anchor
                        .add(rotate_vector(Point::new(x, y).add(half), self.angle));
                    if center.dist(element_center(&cell.base)) > 1e-8
                        || cell.base.width != width
                        || cell.base.height != height
                    {
                        let position = center.sub(half);
                        cell.base.x = position.x;
                        cell.base.y = position.y;
                        cell.base.width = width;
                        cell.base.height = height;
                    }
                    cell.table_cell = Some(Box::new(span));
                    ordered.push(cell.base.id.clone());
                    placed.insert(cell.base.id.clone(), cell.clone());
                }
                x += self.widths[c];
            }
            y += self.heights[r];
        }
        let mut removed = HashSet::new();
        let mut output = Vec::with_capacity(page.elements.len());
        let mut tail = 0;
        for e in &page.elements {
            if e.base().group_id.as_deref() != Some(group) {
                output.push(e.clone());
                continue;
            }
            let b = e.base();
            let p = &b.protection;
            if let Some(cell) = placed.remove(&b.id) {
                let Element::Shape(old) = e else {
                    return Err(invalid());
                };
                let w = (cell.base.width - b.width).abs() > 1e-6;
                let h = (cell.base.height - b.height).abs() > 1e-6;
                if (p.width && w)
                    || (p.height && h)
                    || (p.aspect && (w || h))
                    || (p.x && (cell.base.x - b.x).abs() > 1e-6)
                    || (p.y && (cell.base.y - b.y).abs() > 1e-6)
                    || (p.text && cell.text != old.text)
                {
                    return Err(invalid());
                }
                output.push(Element::Shape(cell));
            } else {
                if p.delete || p.text || p.ungroup {
                    return Err(invalid());
                }
                removed.insert(b.id.clone());
            }
            tail = output.len();
        }
        output.splice(
            tail..tail,
            ordered
                .iter()
                .filter_map(|id| placed.remove(id).map(Element::Shape)),
        );
        // 合并指向保留格；删行列时只解除被删除的一端，保留其最后的文档坐标。
        if !removed.is_empty() {
            for e in &mut output {
                let Element::Connector(line) = e else {
                    continue;
                };
                let detached = |end: &Endpoint| matches!(end,Endpoint::Port{element_id,..} if removed.contains(element_id));
                if !detached(&line.start) && !detached(&line.end) {
                    continue;
                }
                if line.base.locked
                    || layers::layer_locked(page, line.base.layer_id.as_deref())
                    || (detached(&line.start) && line.base.protection.start)
                    || (detached(&line.end) && line.base.protection.end)
                {
                    return Err(invalid());
                }
                let (start, end, _, _) = render::connector_ends(&page.elements, line);
                for (endpoint, point) in [(&mut line.start, start), (&mut line.end, end)] {
                    if let Endpoint::Port { element_id, .. } = endpoint {
                        if removed.contains(element_id) {
                            *endpoint = match self.redirects.get(element_id) {
                                Some(id) => Endpoint::Port {
                                    element_id: id.clone(),
                                    port: PortRef::Auto,
                                },
                                None => Endpoint::Free { point },
                            }
                        }
                    }
                }
            }
        }
        Ok(ops::diff_elements(&page.id, &page.elements, &output))
    }
}
pub fn edit(
    page: &Page,
    selected: &[String],
    group: &str,
    action: TableAction,
) -> AppResult<ops::ChangeSet> {
    let mut grid = Grid::read(page, selected, group)?;
    grid.apply(action)?;
    grid.finish(page, group)
}

/// 按修改后的文字和格子跨度统一增高。只在确有溢出时构造编辑后的网格，
/// 因此粘贴时新加的行列、合并时删除的格子也会参加同一次排版。
pub(crate) fn fit_rows(
    page: &Page,
    change: ops::ChangeSet,
    measure: impl Fn(&ShapeElement) -> Option<f64>,
) -> ops::ChangeSet {
    let mut groups = HashMap::<&str, Vec<(usize, usize, f64)>>::new();
    for item in &change.elements {
        let Some(Element::Shape(cell)) = &item.after else {
            continue;
        };
        let (Some(group), Some(span)) = (cell.base.group_id.as_deref(), &cell.table_cell) else {
            continue;
        };
        // 粘贴扩表时，后续表格可能只改了堆叠下标。
        if item.before == item.after {
            continue;
        }
        if let Some(height) = measure(cell).filter(|h| h.is_finite()) {
            let Some(end) = span.row.checked_add(span.heights.len()) else {
                continue;
            };
            groups
                .entry(group)
                .or_default()
                .push((end, span.row, height));
        }
    }
    if groups.is_empty() {
        return change;
    }
    let mut next = page.clone();
    ops::apply_elements(&mut next.elements, &change.elements);
    for (group, mut requirements) in groups {
        let ids: Vec<_> = next
            .elements
            .iter()
            .filter(|e| e.base().group_id.as_deref() == Some(group))
            .map(|e| e.base().id.clone())
            .collect();
        let Ok(mut grid) = Grid::read(&next, &ids, group) else {
            continue;
        };
        // 先处理终点靠上的单元格，跨行单元格只把实际缺口补在最后一行。
        requirements.sort_unstable_by_key(|&(end, _, _)| end);
        for (end, start, needed) in requirements {
            let current: f64 = grid.heights[start..end].iter().sum();
            if needed > current {
                grid.heights[end - 1] += needed - current;
            }
        }
        // 行高、比例或位置受保护时，保留原始文字修改，整表几何不动。
        if let Ok(resized) = grid.finish(&next, group) {
            ops::apply_elements(&mut next.elements, &resized.elements);
        }
    }
    ops::diff_elements(&page.id, &page.elements, &next.elements)
}
