//! 历史步骤的种类：撤销栈里每一步「做了什么」，历史下拉按它出行名（界面按 `history.<键>` 翻译），
//! 连同这一步涉及了几个元素一起记在条目上。
//!
//! 种类在 `commands::commit_change` 的入口统一打上，几十个调用点不用各写一遍：
//!
//! - 默认由 [`HistoryKind::of`] 按变更内容判定——把每个元素的前后两版逐字段比一遍：只改了位置是
//!   移动、只改了填充是设置填充、组归属变了是组合……内容本身就是语义；
//! - 从内容看不出来的语义（粘贴与插入同形、对齐与移动同形、格式刷与改样式同形）由那几个调用方
//!   经 `commit_change_as` 显式给；手势的种类在手势开始时记下（拖动复制落成的是再制，不是插入）。
//!
//! 判定只在入栈时做一次（随后的场景快照只读条目上记好的种类与数量），并且要在页面自动扩展把
//! 变更折成整页快照**之前**做——折过之后就只剩「整页都变了」。

use std::collections::{HashMap, HashSet};

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::model::{Element, Page, TextProps};
use super::ops::{ChangeSet, ElementChange, PageChange};

/// 种类与它的稳定键。键会进界面语言包（`history.<键>`）与联调桥的返回，改名等于改契约；
/// 往后加新种类：在表里添一行，并补三语的 `history.<键>`（有测试钉着两边一致）。
macro_rules! history_kinds {
    ($( $(#[$doc:meta])* $variant:ident => $key:literal ),* $(,)?) => {
        /// 历史步骤的种类。序列化成稳定的字符串键（`move`、`style.fill`……）。
        #[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
        #[ts(export, export_to = "../../src/lib/types/bindings/HistoryKind.ts")]
        pub enum HistoryKind {
            $(
                $(#[$doc])*
                #[serde(rename = $key)]
                $variant,
            )*
        }

        impl HistoryKind {
            // 键的对外形态就是序列化结果（联调桥、TS 绑定都走 serde）；下面两个只给测试对账用。
            /// 全部种类（界面语言包的完整性测试按它对账）。
            #[cfg(test)]
            pub const ALL: &'static [HistoryKind] = &[ $( Self::$variant ),* ];

            /// 稳定键。
            #[cfg(test)]
            pub fn key(self) -> &'static str {
                match self {
                    $( Self::$variant => $key ),*
                }
            }
        }
    };
}

history_kinds! {
    /// 插入图形 / 文本框（悬浮「+」快速添加的图形连同连接线也算）。
    Insert => "insert",
    /// 删除元素（连同钉在它们上面的连接线）。
    Delete => "delete",
    /// 剪切。
    Cut => "cut",
    /// 粘贴。
    Paste => "paste",
    /// 再制（含按住 Ctrl / Cmd 拖出来的副本）。
    Duplicate => "duplicate",
    /// 移动（方向键微调也是移动）。
    Move => "move",
    /// 调整大小（拖手柄、设置大小）。
    Resize => "resize",
    /// 旋转。
    Rotate => "rotate",
    /// 归不到别的种类的一般修改。
    Edit => "edit",
    ArrangeAlign => "arrange.align",
    ArrangeDistribute => "arrange.distribute",
    /// 分散重叠（把压着的图形推开）。
    ArrangeSpread => "arrange.spread",
    ArrangeGroup => "arrange.group",
    ArrangeUngroup => "arrange.ungroup",
    /// 折叠组（成员收成占位框）。
    ArrangeCollapse => "arrange.collapse",
    /// 展开组。
    ArrangeExpand => "arrange.expand",
    ArrangeFlip => "arrange.flip",
    ArrangeReorder => "arrange.reorder",
    ArrangeLock => "arrange.lock",
    ArrangeUnlock => "arrange.unlock",
    ArrangeReplaceShape => "arrange.replace_shape",
    StyleFill => "style.fill",
    StyleStroke => "style.stroke",
    StyleShadow => "style.shadow",
    /// 一次改了不止一方面的样式（填充、线条、阴影里有两方面以上一起换）。
    StyleSet => "style.set",
    /// 格式刷。
    StyleCopy => "style.copy",
    /// 编辑文字（双击输入、提交）。
    TextEdit => "text.edit",
    TextStyle => "text.style",
    /// 查找和替换里的替换。
    TextReplace => "text.replace",
    ConnectorInsert => "connector.insert",
    /// 改接连接线的端点。
    ConnectorEndpoint => "connector.endpoint",
    /// 调整连接线的拐点。
    ConnectorWaypoint => "connector.waypoint",
    ThemeApply => "theme.apply",
    LayerAdd => "layer.add",
    LayerRemove => "layer.remove",
    LayerDiscard => "layer.discard",
    LayerRename => "layer.rename",
    LayerReorder => "layer.reorder",
    LayerVisibility => "layer.visibility",
    LayerLock => "layer.lock",
    LayerActivate => "layer.activate",
    LayerPrint => "layer.print",
    LayerSettings => "layer.settings",
    LayerMove => "layer.move",
    PageAdd => "page.add",
    PageDelete => "page.delete",
    /// 复制页面（副本插到源页之后）。
    PageDuplicate => "page.duplicate",
    /// 移动页面（拖动标签排序、左移 / 右移）。
    PageMove => "page.move",
    PageRename => "page.rename",
    /// 新建分节（把页面移进新分节）。
    SectionAdd => "section.add",
    /// 重命名分节。
    SectionRename => "section.rename",
    /// 把页面移进分节 / 移出分节。
    SectionAssign => "section.assign",
    PageResize => "page.resize",
    PageSetup => "page.setup",
    /// 设置当前页的动画分步。
    PageSteps => "page.steps",
    ShapeData => "shape_data",
    PageFields => "page.fields",
    PageGuide => "page.guide",
    PageBackground => "page.background",
    PageAutoExpand => "page.auto_expand",
    /// 页面适应到绘图（页面尺寸与内容位置一起动）。
    PageFit => "page.fit",
    // 设置 / 清除悬停提示（与注释同形，内容上分不出来，由命令给）。
    Tooltip => "tooltip",
    /// 裁剪图片（非破坏裁剪区，只改 `crop`）。
    Crop => "crop",
    /// 清空表格单元格的文字（删除 / 剪切选中的是局部表格里的格子：格子留下、只清内容，
    /// 一个元素都没删）。由删除 / 剪切命令给，提示条据此说「已清空 N 个单元格」。
    TableClear => "table.clear",
}

impl HistoryKind {
    /// 按变更内容判定种类（统一入口的默认做法）。
    pub fn of(change: &ChangeSet) -> HistoryKind {
        if !change.elements.is_empty() {
            classify_elements(&change.elements)
        } else if !change.pages.is_empty() {
            classify_pages(&change.pages)
        } else {
            HistoryKind::Edit
        }
    }
}

/// 这一步涉及了几个元素：逐元素的修改按内容变了的元素数（组合会把其它元素在叠放顺序里挤开，
/// 那些只换了位置的不算；纯粹调整层级时没有内容变化，就按换了位置的元素数）；整页快照
/// （跨页替换）按前后两版里有出入的元素数；页面自身的增删改不涉及元素，记 0。
pub fn history_count(change: &ChangeSet) -> u32 {
    if !change.elements.is_empty() {
        let changed = change
            .elements
            .iter()
            .filter(|entry| entry.before != entry.after)
            .count();
        return if changed > 0 {
            changed as u32
        } else {
            change.elements.len() as u32
        };
    }
    change
        .pages
        .iter()
        .map(|page| match (&page.before, &page.after) {
            (Some(before), Some(after)) => changed_elements(before, after) as u32,
            _ => 0,
        })
        .sum()
}

/// 两版页面之间有出入的元素个数（少了的、多了的、内容变了的各算一个）。
fn changed_elements(before: &Page, after: &Page) -> usize {
    let after_at: HashMap<&str, &Element> = after
        .elements
        .iter()
        .map(|element| (element.base().id.as_str(), element))
        .collect();
    let before_ids: HashSet<&str> = before
        .elements
        .iter()
        .map(|element| element.base().id.as_str())
        .collect();
    let differing = before
        .elements
        .iter()
        .filter(|element| after_at.get(element.base().id.as_str()) != Some(element))
        .count();
    let added = after
        .elements
        .iter()
        .filter(|element| !before_ids.contains(element.base().id.as_str()))
        .count();
    differing + added
}

/// 一次修改里动了元素的哪些方面：各元素前后两版逐字段比出来的并集。
#[derive(Debug, Default)]
struct Aspects {
    moved: bool,
    resized: bool,
    rotated: bool,
    flipped: bool,
    /// 改成了锁定（真）/ 解锁（假）；没动锁定是 `None`。
    locked: Option<bool>,
    /// 进了组（真）/ 出了组（假）；没动组归属是 `None`。
    grouped: Option<bool>,
    /// 只换了叠放位置，内容没变。
    reordered: bool,
    /// 填充。
    fill: bool,
    /// 线条：形状的描边与连接线的线型 / 箭头是同一组控件（功能区的「线条」）。
    stroke: bool,
    shadow: bool,
    /// 连接线的端点。
    endpoint: bool,
    /// 连接线的拐点。
    waypoint: bool,
    /// 形状 / 符号换了（替换形状）。
    shape: bool,
    /// 图片的非破坏裁剪区。
    crop: bool,
    text_content: bool,
    text_style: bool,
    /// 这里没列到的字段变了（以后给模型加字段、或元素换了种类）：归一般修改，不硬猜。
    other: bool,
}

impl Aspects {
    /// 除「换了叠放位置」之外什么都没动。
    fn untouched(&self) -> bool {
        !(self.moved
            || self.resized
            || self.rotated
            || self.flipped
            || self.locked.is_some()
            || self.grouped.is_some()
            || self.fill
            || self.stroke
            || self.shadow
            || self.endpoint
            || self.waypoint
            || self.shape
            || self.crop
            || self.text_content
            || self.text_style
            || self.other)
    }

    /// 把 `own` 并进来（各标志取或，「改成什么」取先出现的那个）。
    fn or(&mut self, own: &Aspects) {
        self.moved |= own.moved;
        self.resized |= own.resized;
        self.rotated |= own.rotated;
        self.flipped |= own.flipped;
        self.locked = self.locked.or(own.locked);
        self.grouped = self.grouped.or(own.grouped);
        self.reordered |= own.reordered;
        self.fill |= own.fill;
        self.stroke |= own.stroke;
        self.shadow |= own.shadow;
        self.endpoint |= own.endpoint;
        self.waypoint |= own.waypoint;
        self.shape |= own.shape;
        self.crop |= own.crop;
        self.text_content |= own.text_content;
        self.text_style |= own.text_style;
        self.other |= own.other;
    }

    /// 这些方面合起来是哪一种操作：最说明问题的那一个优先。
    fn kind(&self) -> HistoryKind {
        use HistoryKind::*;
        if self.other {
            return Edit;
        }
        // 组合会顺带把成员在叠放顺序里聚拢：组归属变了就是组合 / 解组，不算层级调整
        match self.grouped {
            Some(true) => return ArrangeGroup,
            Some(false) => return ArrangeUngroup,
            None => {}
        }
        match self.locked {
            Some(true) => return ArrangeLock,
            Some(false) => return ArrangeUnlock,
            None => {}
        }
        if self.shape {
            return ArrangeReplaceShape;
        }
        if self.flipped {
            return ArrangeFlip;
        }
        // 文字内容跟着文本框的高度一起变：有内容变化就是编辑文字，不是调整大小
        if self.text_content {
            return TextEdit;
        }
        // 图片裁剪只改 crop：别的方面都没动才算裁剪，混着别的一起变就接着往下判
        let geometry = self.moved || self.resized || self.rotated || self.endpoint || self.waypoint;
        if self.crop
            && !geometry
            && !self.flipped
            && !self.fill
            && !self.stroke
            && !self.shadow
            && !self.text_style
        {
            return Crop;
        }
        let styled = self.fill || self.stroke || self.shadow;
        let geometry = self.moved || self.resized || self.rotated || self.endpoint || self.waypoint;
        if styled && !geometry && !self.text_style {
            return match (self.fill, self.stroke, self.shadow) {
                (true, false, false) => StyleFill,
                (false, true, false) => StyleStroke,
                (false, false, true) => StyleShadow,
                _ => StyleSet,
            };
        }
        // 样式与别的混在一起：没有哪条命令会这样做（格式刷、套主题显式给种类），不硬猜
        if styled {
            return Edit;
        }
        if self.text_style {
            return TextStyle;
        }
        // 只动了连接线的端点 / 拐点（元素自己没挪）：是改接 / 调拐点，不是移动
        if self.endpoint && !self.moved {
            return ConnectorEndpoint;
        }
        if self.waypoint && !self.moved && !self.endpoint {
            return ConnectorWaypoint;
        }
        if self.rotated {
            return Rotate;
        }
        if self.resized {
            return Resize;
        }
        if self.moved || self.endpoint || self.waypoint {
            return Move;
        }
        if self.reordered {
            return ArrangeReorder;
        }
        Edit
    }
}

/// 逐元素的修改：全是新元素是插入，全是拿掉是删除，其余看动了哪些方面。
fn classify_elements(changes: &[ElementChange]) -> HistoryKind {
    if changes.iter().all(|change| change.before.is_none()) {
        // 新拉出来的连接线与「连接线」工具插入的一样
        let only_connectors = changes.iter().all(|change| {
            change
                .after
                .as_ref()
                .is_some_and(|element| matches!(element, Element::Connector(_)))
        });
        return if only_connectors {
            HistoryKind::ConnectorInsert
        } else {
            HistoryKind::Insert
        };
    }
    if changes.iter().all(|change| change.after.is_none()) {
        return HistoryKind::Delete;
    }
    let mut aspects = Aspects::default();
    let mut updates = 0usize;
    for change in changes {
        let (Some(before), Some(after)) = (&change.before, &change.after) else {
            continue;
        };
        updates += 1;
        let mut own = diff_element(before, after);
        own.reordered = change.before_index != change.after_index;
        if before != after && own.untouched() {
            own.other = true;
        }
        aspects.or(&own);
    }
    // 又插又删、没有逐元素的修改：没有哪条命令这样做，归一般修改
    if updates == 0 {
        return HistoryKind::Edit;
    }
    aspects.kind()
}

/// 整页快照：新增 / 删除页面看前后哪一侧缺；两版都在就比页面自身的字段，再比页内元素。
fn classify_pages(pages: &[PageChange]) -> HistoryKind {
    use HistoryKind::*;
    if pages.iter().all(|page| page.before.is_none()) {
        return PageAdd;
    }
    if pages.iter().all(|page| page.after.is_none()) {
        return PageDelete;
    }
    if pages_moved(pages) {
        return PageMove;
    }
    let (mut resized, mut renamed, mut background, mut auto_expand) = (false, false, false, false);
    let mut elements_changed = false;
    let mut aspects = Aspects::default();
    for page in pages {
        let (Some(before), Some(after)) = (&page.before, &page.after) else {
            return Edit;
        };
        resized |= before.size != after.size;
        renamed |= before.name != after.name;
        background |= before.background != after.background;
        auto_expand |= before.auto_expand != after.auto_expand;
        if before.elements == after.elements {
            continue;
        }
        elements_changed = true;
        let after_at: HashMap<&str, &Element> = after
            .elements
            .iter()
            .map(|element| (element.base().id.as_str(), element))
            .collect();
        let after_index: HashMap<&str, usize> = after
            .elements
            .iter()
            .enumerate()
            .map(|(index, element)| (element.base().id.as_str(), index))
            .collect();
        let before_ids: HashSet<&str> = before
            .elements
            .iter()
            .map(|element| element.base().id.as_str())
            .collect();
        // 页里多了或少了元素：不是「改页里的东西」，认不出来就归一般修改
        if after
            .elements
            .iter()
            .any(|element| !before_ids.contains(element.base().id.as_str()))
        {
            return Edit;
        }
        for (index, element) in before.elements.iter().enumerate() {
            let Some(&next) = after_at.get(element.base().id.as_str()) else {
                return Edit;
            };
            let mut own = diff_element(element, next);
            own.reordered = after_index.get(element.base().id.as_str()) != Some(&index);
            if element != next && own.untouched() {
                own.other = true;
            }
            aspects.or(&own);
        }
    }
    if !elements_changed {
        return if resized {
            PageResize
        } else if renamed {
            PageRename
        } else if background {
            PageBackground
        } else if auto_expand {
            PageAutoExpand
        } else {
            Edit
        };
    }
    // 页面尺寸与内容一起变是「适应到绘图」；只变了页内元素就按元素动了什么算（跨页替换是替换文字）
    if resized {
        PageFit
    } else {
        aspects.kind()
    }
}

/// 页面原样换位（`ops::move_page` 把一次移动写成「从原处拿掉」「按新下标插回」两条记录）：
/// 只涉及一个页面 id，恰好一条拿掉（只有 before）与一条插回（只有 after），两版内容完全一致
/// ——只换了下标，页面一个字段都没动。
fn pages_moved(pages: &[PageChange]) -> bool {
    let ids: HashSet<&str> = pages.iter().map(|page| page.id.as_str()).collect();
    if ids.len() != 1 {
        return false;
    }
    let removed: Vec<&PageChange> = pages
        .iter()
        .filter(|page| page.before.is_some() && page.after.is_none())
        .collect();
    let inserted: Vec<&PageChange> = pages
        .iter()
        .filter(|page| page.before.is_none() && page.after.is_some())
        .collect();
    removed.len() == 1 && inserted.len() == 1 && removed[0].before == inserted[0].after
}

/// 比出一个元素的前后两版动了哪些方面（叠放位置由调用方给）。
fn diff_element(before: &Element, after: &Element) -> Aspects {
    let mut out = Aspects::default();
    let (old, new) = (before.base(), after.base());
    out.moved |= old.x != new.x || old.y != new.y;
    out.resized |= old.width != new.width || old.height != new.height;
    out.rotated |= old.rotation != new.rotation;
    out.flipped |= old.flip_h != new.flip_h || old.flip_v != new.flip_v;
    if old.locked != new.locked {
        out.locked = Some(new.locked);
    }
    if old.group_id != new.group_id {
        out.grouped = Some(new.group_id.is_some());
    }
    match (before, after) {
        (Element::Shape(old_shape), Element::Shape(new_shape)) => {
            out.fill |= old_shape.style.fill != new_shape.style.fill;
            out.stroke |= old_shape.style.stroke != new_shape.style.stroke;
            out.shadow |= old_shape.style.shadow != new_shape.style.shadow;
            out.shape |=
                old_shape.shape != new_shape.shape || old_shape.stencil != new_shape.stencil;
            diff_text(old_shape.text.as_ref(), new_shape.text.as_ref(), &mut out);
        }
        (Element::Connector(old_line), Element::Connector(new_line)) => {
            // 「自动避障」与线型是同一组控件（连接线下拉里的开关），归线条
            out.stroke |= old_line.style != new_line.style
                || old_line.connector != new_line.connector
                || old_line.avoid != new_line.avoid
                || old_line.flow_animation != new_line.flow_animation;
            out.endpoint |= old_line.start != new_line.start || old_line.end != new_line.end;
            out.waypoint |= old_line.waypoints != new_line.waypoints;
            diff_text(old_line.text.as_ref(), new_line.text.as_ref(), &mut out);
        }
        (Element::Text(old_text), Element::Text(new_text)) => {
            // 文本框的底与边框和图形的填充、线条是同一组控件
            out.fill |= old_text.style.fill != new_text.style.fill;
            out.stroke |= old_text.style.stroke != new_text.style.stroke;
            diff_text(Some(&old_text.text), Some(&new_text.text), &mut out);
        }
        (Element::Image(old_image), Element::Image(new_image)) => {
            out.crop |= old_image.crop != new_image.crop;
            // 边框、阴影、换图这些没有单独的方面：归一般修改
            out.other |= old_image.style != new_image.style
                || old_image.asset_id != new_image.asset_id
                || old_image.mime != new_image.mime
                || old_image.pixel_width != new_image.pixel_width
                || old_image.pixel_height != new_image.pixel_height
                || old_image.name != new_image.name;
        }
        // 元素换了种类：没有哪条命令这样做，认不出来就归一般修改
        _ => out.other = true,
    }
    out
}

/// 文字的前后两版：内容与样式各看各的。挂上一段空文字（先设好字体等着输入）算改样式；
/// 文字被清掉算改内容。
fn diff_text(before: Option<&TextProps>, after: Option<&TextProps>, out: &mut Aspects) {
    match (before, after) {
        (Some(old), Some(new)) => {
            out.text_content |= old.content != new.content;
            out.text_style |= old.style != new.style;
        }
        (None, Some(new)) => {
            out.text_content |= !new.content.is_empty();
            out.text_style = true;
        }
        (Some(old), None) => {
            out.text_content |= !old.content.is_empty();
            out.text_style = true;
        }
        (None, None) => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::geom::Point;
    use crate::engine::model::{
        AutoFit, ConnectorElement, ConnectorKind, Document, ElementBase, Endpoint, Fill, FillKind,
        PageSize, ShapeElement, ShapeKind, TextElement,
    };
    use crate::engine::ops;

    fn shape(id: &str, x: f64) -> Element {
        let mut element = ShapeElement::new(x, 0.0, 40.0, 30.0, ShapeKind::Rectangle);
        element.base.id = id.to_string();
        Element::Shape(element)
    }

    fn text(id: &str, content: &str) -> Element {
        let mut element = TextElement {
            base: ElementBase::new(0.0, 0.0, 120.0, 40.0),
            style: Default::default(),
            text: TextProps {
                content: content.to_string(),
                style: Default::default(),
                auto_fit: AutoFit::None,
                wrap: true,
            },
        };
        element.base.id = id.to_string();
        Element::Text(element)
    }

    fn connector(id: &str) -> Element {
        let mut element = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start: Endpoint::Free {
                point: Point::new(0.0, 0.0),
            },
            end: Endpoint::Free {
                point: Point::new(100.0, 0.0),
            },
            waypoints: Vec::new(),
            style: Default::default(),
            text: None,
            avoid: true,
            added: None,
            lane_divider: None,
            topic_relation: None,
            detached_dirs: None,
            parallel: None,
            flow_animation: None,
            samples: Vec::new(),
        };
        element.base.id = id.to_string();
        Element::Connector(element)
    }

    fn page_with(elements: &[Element]) -> Page {
        let mut page = Page::new("页面-1", PageSize::A4_LANDSCAPE);
        page.elements = elements.to_vec();
        page
    }

    fn doc_of(pages: Vec<Page>) -> Document {
        Document {
            id: "d".to_string(),
            title: "测试".to_string(),
            pages,
            active_page: 0,
            theme: None,
            sections: Vec::new(),
            template: None,
            repair_notes: Vec::new(),
        }
    }

    fn base_of(element: &mut Element) -> &mut ElementBase {
        match element {
            Element::Shape(shape) => &mut shape.base,
            Element::Connector(connector) => &mut connector.base,
            Element::Text(text) => &mut text.base,
            Element::Image(image) => &mut image.base,
        }
    }

    /// 在页面上把 `edit` 作用到指定元素之后得到的变更。
    fn update(page: &Page, ids: &[&str], edit: impl Fn(&mut Element)) -> ChangeSet {
        let updated: Vec<Element> = page
            .elements
            .iter()
            .filter(|element| ids.contains(&element.base().id.as_str()))
            .map(|element| {
                let mut element = element.clone();
                edit(&mut element);
                element
            })
            .collect();
        ops::update_elements(page, &updated).expect("变更")
    }

    fn snapshot(before: Page, after: Page) -> ChangeSet {
        ChangeSet {
            pages: vec![PageChange {
                id: before.id.clone(),
                before: Some(before),
                after: Some(after),
                before_index: Some(0),
                after_index: Some(0),
            }],
            page_id: None,
            elements: Vec::new(),
        }
    }

    fn keys(entries: &[HistoryKind]) -> Vec<&'static str> {
        entries.iter().map(|kind| kind.key()).collect()
    }

    #[test]
    fn keys_serialize_to_the_stable_strings() {
        assert_eq!(HistoryKind::Move.key(), "move");
        assert_eq!(HistoryKind::StyleFill.key(), "style.fill");
        assert_eq!(HistoryKind::ArrangeGroup.key(), "arrange.group");
        assert_eq!(HistoryKind::PageAdd.key(), "page.add");
        assert_eq!(HistoryKind::PageDuplicate.key(), "page.duplicate");
        assert_eq!(HistoryKind::PageMove.key(), "page.move");
        assert_eq!(
            serde_json::to_value(HistoryKind::TextReplace).expect("序列化"),
            serde_json::json!("text.replace")
        );
        // 键互不重复
        let unique: HashSet<&str> = HistoryKind::ALL.iter().map(|kind| kind.key()).collect();
        assert_eq!(unique.len(), HistoryKind::ALL.len());
    }

    #[test]
    fn inserts_and_deletes_are_told_apart_and_connectors_count_as_connectors() {
        let page = page_with(&[shape("a", 0.0)]);
        let cases: [(&str, ChangeSet, HistoryKind, u32); 4] = [
            (
                "图形",
                ops::insert_elements(&page, &[shape("b", 60.0)]),
                HistoryKind::Insert,
                1,
            ),
            (
                "文本框",
                ops::insert_elements(&page, &[text("t", "")]),
                HistoryKind::Insert,
                1,
            ),
            (
                "连接线",
                ops::insert_elements(&page, &[connector("c")]),
                HistoryKind::ConnectorInsert,
                1,
            ),
            (
                // 悬浮「+」快速添加：图形连同连接线一起插入，算普通插入
                "图形 + 连接线",
                ops::insert_elements(&page, &[shape("b", 60.0), connector("c")]),
                HistoryKind::Insert,
                2,
            ),
        ];
        for (what, change, kind, count) in cases {
            assert_eq!(HistoryKind::of(&change), kind, "{what}");
            assert_eq!(history_count(&change), count, "{what}");
        }
        // 删除：连带一起删的连接线一起数
        let page = page_with(&[shape("a", 0.0), connector("c")]);
        let change = ops::delete_elements(&page, &["a", "c"]).expect("删除");
        assert_eq!(HistoryKind::of(&change), HistoryKind::Delete);
        assert_eq!(history_count(&change), 2);
    }

    #[test]
    fn geometry_and_arrangement_changes_are_classified_by_what_moved() {
        use HistoryKind::*;
        let page = page_with(&[shape("a", 0.0), shape("b", 60.0)]);
        type Case = (&'static str, &'static str, fn(&mut Element), HistoryKind);
        let cases: [Case; 8] = [
            ("移动", "a", |e| base_of(e).x += 10.0, Move),
            ("缩放", "a", |e| base_of(e).width += 10.0, Resize),
            ("旋转", "a", |e| base_of(e).rotation = 30.0, Rotate),
            (
                // 旋转会连着改位置：仍是旋转
                "旋转带位移",
                "a",
                |e| {
                    let base = base_of(e);
                    base.x += 5.0;
                    base.rotation = 90.0;
                },
                Rotate,
            ),
            ("翻转", "a", |e| base_of(e).flip_h = true, ArrangeFlip),
            ("锁定", "a", |e| base_of(e).locked = true, ArrangeLock),
            (
                "替换形状",
                "a",
                |e| {
                    if let Element::Shape(shape) = e {
                        shape.shape = ShapeKind::Ellipse;
                    }
                },
                ArrangeReplaceShape,
            ),
            (
                "换成符号包里的符号",
                "a",
                |e| {
                    if let Element::Shape(shape) = e {
                        shape.stencil = Some("flowchart/process".to_string());
                    }
                },
                ArrangeReplaceShape,
            ),
        ];
        for (what, id, edit, kind) in cases {
            assert_eq!(HistoryKind::of(&update(&page, &[id], edit)), kind, "{what}");
        }
        // 解锁：得先把 b 锁上
        let mut locked_page = page.clone();
        let lock = update(&page, &["b"], |e| base_of(e).locked = true);
        ops::apply_elements(&mut locked_page.elements, &lock.elements);
        assert_eq!(
            HistoryKind::of(&update(&locked_page, &["b"], |e| base_of(e).locked = false)),
            ArrangeUnlock
        );
        // 组合 / 解组：顺带的顺序调整不算层级调整；数量是进组的两个，被挤开的第三个不算
        let page = page_with(&[shape("a", 0.0), shape("b", 60.0), shape("c", 120.0)]);
        let grouped = ops::group_elements(&page, &["a", "c"], "g1").expect("组合");
        assert_eq!(HistoryKind::of(&grouped), ArrangeGroup, "组合");
        assert!(
            grouped.elements.len() > 2,
            "组外的元素在叠放顺序里被挤开，也进了变更"
        );
        assert_eq!(history_count(&grouped), 2);
        let mut grouped_page = page.clone();
        ops::apply_elements(&mut grouped_page.elements, &grouped.elements);
        let ungrouped = ops::ungroup_elements(&grouped_page, &["a", "b"]).expect("解组");
        assert_eq!(HistoryKind::of(&ungrouped), ArrangeUngroup, "解组");
    }

    #[test]
    fn reordering_without_content_changes_is_a_reorder() {
        let page = page_with(&[shape("a", 0.0), shape("b", 60.0)]);
        let change = ops::reorder_elements(&page, &["a"], ops::Reorder::ToFront).expect("层级");
        assert!(!change.is_noop(), "顺序确实变了");
        assert_eq!(HistoryKind::of(&change), HistoryKind::ArrangeReorder);
    }

    #[test]
    fn style_changes_are_told_apart_by_aspect() {
        use HistoryKind::*;
        let page = page_with(&[shape("a", 0.0)]);
        let no_fill = Fill {
            image: None,
            kind: FillKind::None,
            color: None,
            gradient: None,
            opacity: 1.0,
            tone: None,
            end_tone: None,
            tile: None,
        };
        let set = |fill: Option<Fill>, stroke: Option<&str>| {
            update(&page, &["a"], move |element| {
                let Element::Shape(shape) = element else {
                    unreachable!()
                };
                if let Some(fill) = fill.clone() {
                    shape.style.fill = fill;
                }
                if let Some(color) = stroke {
                    shape.style.stroke.color = color.to_string();
                }
            })
        };
        assert_eq!(
            HistoryKind::of(&set(Some(no_fill.clone()), None)),
            StyleFill
        );
        assert_eq!(HistoryKind::of(&set(None, Some("#ff0000"))), StyleStroke);
        assert_eq!(
            HistoryKind::of(&set(Some(no_fill), Some("#ff0000"))),
            StyleSet,
            "填充和线条一起换：归「更改样式」"
        );
        // 阴影
        let shadowed = update(&page, &["a"], |element| {
            if let Element::Shape(shape) = element {
                shape.style.shadow = Some(Default::default());
            }
        });
        assert_eq!(HistoryKind::of(&shadowed), StyleShadow);
        // 连接线的线型 / 线宽与形状的描边是同一组控件：都算线条
        let page = page_with(&[connector("c")]);
        let line = update(&page, &["c"], |element| {
            if let Element::Connector(line) = element {
                line.style.width = 3.0;
            }
        });
        assert_eq!(HistoryKind::of(&line), StyleStroke);
        let kind = update(&page, &["c"], |element| {
            if let Element::Connector(line) = element {
                line.connector = ConnectorKind::Curved;
            }
        });
        assert_eq!(HistoryKind::of(&kind), StyleStroke);
        // 改线宽的同时换了线型（一次请求）：仍只动了「线条」这一个方面
        let both = update(&page, &["c"], |element| {
            if let Element::Connector(line) = element {
                line.connector = ConnectorKind::Curved;
                line.style.width = 3.0;
            }
        });
        assert_eq!(HistoryKind::of(&both), StyleStroke);
    }

    #[test]
    fn text_changes_are_told_apart_from_geometry() {
        use HistoryKind::*;
        let page = page_with(&[text("t", "旧")]);
        // 编辑文字：文本框的高度跟着内容变，仍是编辑文字
        let edited = update(&page, &["t"], |element| {
            if let Element::Text(text) = element {
                text.text.content = "新".to_string();
                text.base.height += 10.0;
            }
        });
        assert_eq!(HistoryKind::of(&edited), TextEdit);
        // 只设文字样式
        let styled = update(&page, &["t"], |element| {
            if let Element::Text(text) = element {
                text.text.style.bold = true;
            }
        });
        assert_eq!(HistoryKind::of(&styled), TextStyle);
        let shapes = page_with(&[shape("a", 0.0)]);
        // 图形还没有文字时先设字体：挂上一段空文字，算设置文字格式
        let preset = update(&shapes, &["a"], |element| {
            if let Element::Shape(shape) = element {
                shape.text = Some(props(""));
            }
        });
        assert_eq!(HistoryKind::of(&preset), TextStyle);
        // 第一次给图形输入文字
        let typed = update(&shapes, &["a"], |element| {
            if let Element::Shape(shape) = element {
                shape.text = Some(props("开始"));
            }
        });
        assert_eq!(HistoryKind::of(&typed), TextEdit);
        // 把图形上的文字清掉
        let with_text = page_with(&[shape("a", 0.0)]);
        let mut with_text = with_text;
        if let Element::Shape(shape) = &mut with_text.elements[0] {
            shape.text = Some(props("开始"));
        }
        let cleared = update(&with_text, &["a"], |element| {
            if let Element::Shape(shape) = element {
                shape.text = None;
            }
        });
        assert_eq!(HistoryKind::of(&cleared), TextEdit);
    }

    fn props(content: &str) -> TextProps {
        TextProps {
            content: content.to_string(),
            style: Default::default(),
            auto_fit: AutoFit::None,
            wrap: true,
        }
    }

    #[test]
    fn connector_endpoints_and_waypoints_are_their_own_kinds() {
        use HistoryKind::*;
        let page = page_with(&[connector("c")]);
        let moved_end = update(&page, &["c"], |element| {
            if let Element::Connector(line) = element {
                line.end = Endpoint::Free {
                    point: Point::new(50.0, 50.0),
                };
            }
        });
        assert_eq!(HistoryKind::of(&moved_end), ConnectorEndpoint);
        let bent = update(&page, &["c"], |element| {
            if let Element::Connector(line) = element {
                line.waypoints.push(Point::new(50.0, 40.0));
            }
        });
        assert_eq!(HistoryKind::of(&bent), ConnectorWaypoint);
        // 连接线自己挪了（自由端点、拐点跟着走）：是移动
        let dragged = update(&page, &["c"], |element| {
            *element = ops::translate_element(element, 10.0, 20.0);
        });
        assert_eq!(HistoryKind::of(&dragged), Move);
    }

    #[test]
    fn page_changes_are_classified_by_which_page_fields_moved() {
        use HistoryKind::*;
        let page = page_with(&[shape("a", 0.0)]);
        let with = |edit: &dyn Fn(&mut Page)| {
            let mut after = page.clone();
            edit(&mut after);
            ops::update_page(&doc_of(vec![page.clone()]), after).expect("页面修改")
        };
        let cases: [(&str, ChangeSet, HistoryKind); 4] = [
            (
                "重命名",
                with(&|page: &mut Page| page.name = "流程".to_string()),
                PageRename,
            ),
            (
                "改尺寸",
                with(&|page: &mut Page| page.size = PageSize::A4_PORTRAIT),
                PageResize,
            ),
            (
                "背景色",
                with(&|page: &mut Page| page.background = Some("#fff8ef".to_string())),
                PageBackground,
            ),
            (
                "自动扩展",
                with(&|page: &mut Page| page.auto_expand = false),
                PageAutoExpand,
            ),
        ];
        for (what, change, kind) in cases {
            assert_eq!(HistoryKind::of(&change), kind, "{what}");
            assert_eq!(
                history_count(&change),
                0,
                "{what}：页面自身的修改不涉及元素"
            );
        }
        let added = ops::insert_page(&doc_of(vec![page.clone()]), page.clone(), None);
        assert_eq!(HistoryKind::of(&added), PageAdd, "加页");
        assert_eq!(history_count(&added), 0);
        let second = Page::new("页面-2", PageSize::A4_LANDSCAPE);
        let id = second.id.clone();
        let deleted = ops::delete_page(&doc_of(vec![page.clone(), second]), &id).expect("删除页面");
        assert_eq!(HistoryKind::of(&deleted), PageDelete, "删页");
        // 适应到绘图：页面尺寸与内容位置一起变
        let fitted = ops::fit_page_to_content(&page).expect("适应");
        let change = ops::update_page(&doc_of(vec![page.clone()]), fitted).expect("页面修改");
        assert_eq!(HistoryKind::of(&change), PageFit);

        // 移动页面：内容原样、只换了下标（拿掉 + 插回两条记录），不涉及元素
        let second = Page::new("页面-2", PageSize::A4_LANDSCAPE);
        let third = Page::new("页面-3", PageSize::A4_LANDSCAPE);
        let moved_id = second.id.clone();
        let doc = doc_of(vec![page.clone(), second, third]);
        let moved = ops::move_page(&doc, &moved_id, 2).expect("移动页面");
        assert_eq!(HistoryKind::of(&moved), PageMove, "移动页面");
        assert_eq!(history_count(&moved), 0);
        let forward = ops::move_page(&doc, &moved_id, 0).expect("移动页面");
        assert_eq!(HistoryKind::of(&forward), PageMove);
        // 复制页面落下来的与加页同形：内容判不出来，种类由命令给（`page` 命令的测试里钉着）
        let duplicated = ops::duplicate_page(&doc, &page, "页面-4", 1);
        assert_eq!(HistoryKind::of(&duplicated), PageAdd);
    }

    #[test]
    fn text_box_borders_and_connector_detour_count_as_style() {
        use HistoryKind::*;
        let page = page_with(&[text("t", "说明")]);
        let set = |edit: &dyn Fn(&mut crate::engine::model::TextBoxStyle)| {
            update(&page, &["t"], |element| {
                if let Element::Text(text) = element {
                    edit(&mut text.style);
                }
            })
        };
        // 文本框的底与边框：和图形的填充、线条是同一组控件
        let filled = set(&|style| {
            style.fill = Fill {
                image: None,
                kind: FillKind::Solid,
                color: Some("#fff8ef".to_string()),
                opacity: 1.0,
                gradient: None,
                tone: None,
                end_tone: None,
                tile: None,
            }
        });
        assert_eq!(HistoryKind::of(&filled), StyleFill);
        // 只改填充不透明度也是填充
        let translucent = set(&|style| style.fill.opacity = 0.5);
        assert_eq!(HistoryKind::of(&translucent), StyleFill);
        let bordered = set(&|style| style.stroke.width = 2.0);
        assert_eq!(HistoryKind::of(&bordered), StyleStroke);

        // 连接线的「自动避障」开关：与线型是同一组控件，归线条
        let page = page_with(&[connector("c")]);
        let detour = update(&page, &["c"], |element| {
            if let Element::Connector(line) = element {
                line.avoid = false;
            }
        });
        assert_eq!(HistoryKind::of(&detour), StyleStroke);
    }

    #[test]
    fn whole_page_snapshots_look_at_the_elements_inside() {
        // 跨页替换用的是整页快照：只换了文字就是编辑文字，数量是有出入的元素数
        let before = page_with(&[text("a", "旧"), text("b", "旧"), text("c", "不变")]);
        let mut after = before.clone();
        for element in after.elements.iter_mut().take(2) {
            if let Element::Text(text) = element {
                text.text.content = "新".to_string();
            }
        }
        let change = snapshot(before, after);
        assert_eq!(HistoryKind::of(&change), HistoryKind::TextEdit);
        assert_eq!(history_count(&change), 2);
        // 页里多了 / 少了元素：不是「改页里的东西」，归一般修改
        let before = page_with(&[shape("a", 0.0)]);
        let mut after = before.clone();
        after.elements.push(shape("b", 60.0));
        assert_eq!(
            HistoryKind::of(&snapshot(before.clone(), after)),
            HistoryKind::Edit
        );
        let mut after = before.clone();
        after.elements.clear();
        assert_eq!(HistoryKind::of(&snapshot(before, after)), HistoryKind::Edit);
    }

    #[test]
    fn count_follows_the_elements_touched() {
        let page = page_with(&[shape("a", 0.0), shape("b", 60.0), shape("c", 120.0)]);
        let moved = update(&page, &["a", "c"], |element| base_of(element).x += 1.0);
        assert_eq!(history_count(&moved), 2);
        let empty = ChangeSet::default();
        assert_eq!(history_count(&empty), 0);
    }

    #[test]
    fn unknown_changes_fall_back_to_edit() {
        // 元素换了种类（没有哪条命令这样做）：认不出来就归一般修改
        let page = page_with(&[shape("a", 0.0)]);
        let change = update(&page, &["a"], |element| *element = text("a", "x"));
        assert_eq!(HistoryKind::of(&change), HistoryKind::Edit);
        // 什么都没变的空修改
        assert_eq!(HistoryKind::of(&ChangeSet::default()), HistoryKind::Edit);
    }

    #[test]
    fn every_kind_has_a_label_in_the_base_locale() {
        // 键进界面语言包：每种种类在 zh（基准）里都要有 `history.<键>`，否则下拉里显示的是原始键
        let bundle: serde_json::Value =
            serde_json::from_str(include_str!("../../../src/i18n/locales/zh.json"))
                .expect("zh.json 是合法 JSON");
        let labels: Vec<String> = flatten_labels(
            bundle.get("history").expect("语言包里有 history 一节"),
            "history.",
        );
        let missing: Vec<&str> = keys(HistoryKind::ALL)
            .into_iter()
            .filter(|key| {
                !labels
                    .iter()
                    .any(|label| label == &format!("history.{key}"))
            })
            .collect();
        assert!(missing.is_empty(), "zh.json 缺少词条: {missing:?}");
    }

    /// 语言包一节里的全部叶子键（点分路径）。
    fn flatten_labels(value: &serde_json::Value, prefix: &str) -> Vec<String> {
        let mut out = Vec::new();
        match value {
            serde_json::Value::Object(map) => {
                for (key, child) in map {
                    out.extend(flatten_labels(child, &format!("{prefix}{key}.")));
                }
            }
            serde_json::Value::String(_) => out.push(prefix.trim_end_matches('.').to_string()),
            _ => {}
        }
        out
    }
}
