//! 保护清单：「锁定」下拉里逐项的保护开关。每个元素带一组布尔（[`Protection`]），分别限制
//! 它的一个方面；`ElementBase::locked` 是一把全锁，叠在清单之上、优先于清单
//! （[`ElementBase::protects`]）。
//!
//! 各项的含义（`ProtectionAspect` 与之一一对应）：
//! - **宽 / 高 / 纵横比**：只管缩放。锁了的维度不跟着指针走，另一维照常；纵横比锁着等同于一直
//!   按着 Shift（只能等比）；纵横比锁着而某一维也锁着时，另一维要保持比例只能一起不动。
//!   「大小」面板、「调整为一样」同样遵守。连接线没有尺寸，这三项对它不起作用。
//! - **水平 / 垂直位置**：只管平移——拖动、方向键微调、对齐、分布、「位置」输入框；旋转、缩放
//!   顺带改了位置不算（那是它们自己的几何变化，由旋转 / 尺寸锁管）。
//! - **旋转**：旋转手柄、「旋转」下拉、「大小」里的角度、「调整为一样」的角度都不生效。
//! - **起点 / 终点**（连接线）：那一端不能拖走、不能重新接；整条线被挪动（平移 / 旋转 / 跟着
//!   选区缩放）时它也留在原处，拐点与另一端照常跟着走。两头都钉在元素上的线本来就不动。
//! - **取消组合**：所在的组不能取消组合——组里任一成员开着就不行。
//! - **编辑文本**：不能进入文字编辑；文字样式、查找替换对它不生效。
//! - **选中**：画布上点不到、框选不进，「全选」「按类型选择」也跳过它（对拾取而言等同于隐藏）。
//!   程序设置的选择集（`selection_set`）不受限。
//! - **删除**：删除、剪切跳过它；清空文本框的文字也不把它收走。
//! - **连接**：不能从它身上拉出新连接线（胶点不显示、「+」快速添加拒绝），新线的端点拖过去
//!   也不吸它；已有的连接线照常。
//! - **样式**：样式（填充 / 线条 / 阴影 / 箭头 / 线型）、文字样式、快速样式、格式刷对它不生效。
//! - **组合样式 / 组合填充**：样式命令一次作用到多个元素时（多选、整组、格式刷一次刷多个）不改
//!   它——「跟着大家一起套」的那一次跳过；只选中它自己时照常。「组合填充」只管填充这一项
//!   （图形与文本框的底、快速样式里的填充），线条与文字照常跟着套。是否成组不区分：多选就是
//!   「一起套」。套主题不看这两项，只看「主题」。
//! - **主题**：套主题时不重新着色（也不占形状的取色序号）。
//! - **边缘拾取**：只有点在图形内部才选得中，贴着描边的「边缘带」不算（带宽与点选容差是
//!   同一个量，见 [`super::geom::hit::edge_band`]）；空心图形、连接线本来就只能点线，不受影响。
//!
//! 整组操作的口径分两类：
//! - **几何整体操作**（平移、对齐、分布、旋转、整组缩放）：组合是一个单元，单元里任一成员的
//!   某一方面被保护，整个单元在这一方面不动（见 [`unit_permissions`]）；没成组的元素各算各的。
//! - **逐个元素的操作**（删除、剪切、复制、样式、文字、主题、拾取、连接）：只看这个元素自己。

use serde::{Deserialize, Serialize};
use ts_rs::TS;

use super::model::{ConnectorElement, Element, ElementBase};

/// 一个元素上开着的保护项；全部缺省为关（旧文档没有这个字段时全不保护）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/Protection.ts")]
pub struct Protection {
    /// 锁定宽度。
    #[serde(default)]
    pub width: bool,
    /// 锁定高度。
    #[serde(default)]
    pub height: bool,
    /// 锁定纵横比（只能等比缩放）。
    #[serde(default)]
    pub aspect: bool,
    /// 锁定水平位置。
    #[serde(default)]
    pub x: bool,
    /// 锁定垂直位置。
    #[serde(default)]
    pub y: bool,
    /// 锁定旋转。
    #[serde(default)]
    pub rotation: bool,
    /// 锁定起点（连接线）。
    #[serde(default)]
    pub start: bool,
    /// 锁定终点（连接线）。
    #[serde(default)]
    pub end: bool,
    /// 阻止取消组合。
    #[serde(default)]
    pub ungroup: bool,
    /// 阻止编辑文本。
    #[serde(default)]
    pub text: bool,
    /// 阻止选中。
    #[serde(default)]
    pub select: bool,
    /// 阻止删除。
    #[serde(default)]
    pub delete: bool,
    /// 阻止连接。
    #[serde(default)]
    pub connect: bool,
    /// 锁定样式。
    #[serde(default)]
    pub style: bool,
    /// 锁定组合样式（多选时套样式不改它）。
    #[serde(default)]
    pub group_style: bool,
    /// 锁定组合填充（多选时套样式，填充不改它）。
    #[serde(default)]
    pub group_fill: bool,
    /// 锁定主题（套主题时不重新着色）。
    #[serde(default)]
    pub theme: bool,
    /// 阻止边缘拾取（只有点在图形内部才选得中）。
    #[serde(default)]
    pub edge_pick: bool,
}

/// 保护清单里的一项（设置保护时指明是哪一项）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/ProtectionAspect.ts")]
pub enum ProtectionAspect {
    Width,
    Height,
    Aspect,
    X,
    Y,
    Rotation,
    Start,
    End,
    Ungroup,
    Text,
    Select,
    Delete,
    Connect,
    Style,
    GroupStyle,
    GroupFill,
    Theme,
    EdgePick,
}

impl ProtectionAspect {
    /// 全部保护项（清单的顺序）。
    pub const ALL: [Self; 18] = [
        Self::Width,
        Self::Height,
        Self::Aspect,
        Self::X,
        Self::Y,
        Self::Rotation,
        Self::Start,
        Self::End,
        Self::Ungroup,
        Self::Text,
        Self::Select,
        Self::Delete,
        Self::Connect,
        Self::Style,
        Self::GroupStyle,
        Self::GroupFill,
        Self::Theme,
        Self::EdgePick,
    ];
}

impl Protection {
    /// 这一项开没开。
    pub fn has(&self, aspect: ProtectionAspect) -> bool {
        match aspect {
            ProtectionAspect::Width => self.width,
            ProtectionAspect::Height => self.height,
            ProtectionAspect::Aspect => self.aspect,
            ProtectionAspect::X => self.x,
            ProtectionAspect::Y => self.y,
            ProtectionAspect::Rotation => self.rotation,
            ProtectionAspect::Start => self.start,
            ProtectionAspect::End => self.end,
            ProtectionAspect::Ungroup => self.ungroup,
            ProtectionAspect::Text => self.text,
            ProtectionAspect::Select => self.select,
            ProtectionAspect::Delete => self.delete,
            ProtectionAspect::Connect => self.connect,
            ProtectionAspect::Style => self.style,
            ProtectionAspect::GroupStyle => self.group_style,
            ProtectionAspect::GroupFill => self.group_fill,
            ProtectionAspect::Theme => self.theme,
            ProtectionAspect::EdgePick => self.edge_pick,
        }
    }

    /// 开 / 关一项。
    pub fn set(&mut self, aspect: ProtectionAspect, on: bool) {
        match aspect {
            ProtectionAspect::Width => self.width = on,
            ProtectionAspect::Height => self.height = on,
            ProtectionAspect::Aspect => self.aspect = on,
            ProtectionAspect::X => self.x = on,
            ProtectionAspect::Y => self.y = on,
            ProtectionAspect::Rotation => self.rotation = on,
            ProtectionAspect::Start => self.start = on,
            ProtectionAspect::End => self.end = on,
            ProtectionAspect::Ungroup => self.ungroup = on,
            ProtectionAspect::Text => self.text = on,
            ProtectionAspect::Select => self.select = on,
            ProtectionAspect::Delete => self.delete = on,
            ProtectionAspect::Connect => self.connect = on,
            ProtectionAspect::Style => self.style = on,
            ProtectionAspect::GroupStyle => self.group_style = on,
            ProtectionAspect::GroupFill => self.group_fill = on,
            ProtectionAspect::Theme => self.theme = on,
            ProtectionAspect::EdgePick => self.edge_pick = on,
        }
    }

    /// 一项都没开（序列化时不写出这个字段，旧文档读出来也是这样）。
    pub fn is_empty(&self) -> bool {
        ProtectionAspect::ALL
            .iter()
            .all(|aspect| !self.has(*aspect))
    }
}

impl ElementBase {
    /// 这一方面受不受保护：`locked` 是一把全锁，优先于保护清单。
    pub fn protects(&self, aspect: ProtectionAspect) -> bool {
        self.locked || self.protection.has(aspect)
    }
}

/// 连接线的两端是不是被「锁定起点 / 终点」保护：`[起点, 终点]`。整条线被挪动（平移 / 旋转 /
/// 跟着选区缩放）时被保护的端点留在原处，拐点与另一端照常跟着走。
pub fn locked_ends(connector: &ConnectorElement) -> [bool; 2] {
    [
        connector.base.protects(ProtectionAspect::Start),
        connector.base.protects(ProtectionAspect::End),
    ]
}

/// 元素的可变几何与状态（就地改元素上的字段用；按 id 整个替换元素的场合不用它）。
pub fn base_mut(element: &mut Element) -> &mut ElementBase {
    match element {
        Element::Shape(shape) => &mut shape.base,
        Element::Connector(connector) => &mut connector.base,
        Element::Text(text) => &mut text.base,
        Element::Image(image) => &mut image.base,
    }
}

/// 一次收集受保护的组，供同一批手势或排列按原顺序查询。未成组的元素单独判断。
pub fn unit_permissions(
    elements: &[Element],
    aspect: ProtectionAspect,
) -> impl Fn(usize) -> bool + '_ {
    let blocked: std::collections::HashSet<_> = elements
        .iter()
        .filter(|e| e.base().protects(aspect))
        .filter_map(|e| e.base().group_id.as_deref())
        .collect();
    move |index| {
        elements.get(index).is_some_and(|e| {
            let base = e.base();
            !base.protects(aspect)
                && !base
                    .group_id
                    .as_deref()
                    .is_some_and(|g| blocked.contains(g))
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn unit_allows(elements: &[Element], index: usize, aspect: ProtectionAspect) -> bool {
        unit_permissions(elements, aspect)(index)
    }
    use crate::engine::model::{
        ConnectorElement, ConnectorKind, Endpoint, Page, ShapeElement, ShapeKind,
    };

    fn shape(id: &str, group: Option<&str>) -> Element {
        let mut shape = ShapeElement::new(0.0, 0.0, 40.0, 40.0, ShapeKind::Rectangle);
        shape.base.id = id.to_string();
        shape.base.group_id = group.map(str::to_string);
        Element::Shape(shape)
    }

    fn connector(id: &str) -> Element {
        let mut connector = ConnectorElement {
            base: ElementBase::new(0.0, 0.0, 0.0, 0.0),
            connector: ConnectorKind::Straight,
            start: Endpoint::Free {
                point: crate::engine::geom::Point::ZERO,
            },
            end: Endpoint::Free {
                point: crate::engine::geom::Point::new(100.0, 0.0),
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
        connector.base.id = id.to_string();
        Element::Connector(connector)
    }

    #[test]
    fn every_aspect_reads_and_writes_its_own_flag() {
        let mut protection = Protection::default();
        assert!(protection.is_empty(), "缺省全不保护");
        for aspect in ProtectionAspect::ALL {
            protection.set(aspect, true);
            assert!(protection.has(aspect), "{aspect:?}");
            assert!(
                ProtectionAspect::ALL
                    .iter()
                    .filter(|other| protection.has(**other))
                    .count()
                    >= 1
            );
        }
        assert!(!protection.is_empty());
        for aspect in ProtectionAspect::ALL {
            protection.set(aspect, false);
            assert!(!protection.has(aspect), "{aspect:?}");
        }
        assert!(protection.is_empty());
        // 开一项不会顺带开别的
        protection.set(ProtectionAspect::GroupFill, true);
        assert!(protection.group_fill);
        assert!(!protection.group_style && !protection.style && !protection.theme);
    }

    #[test]
    fn locked_wins_over_the_list() {
        let mut element = shape("a", None);
        for aspect in ProtectionAspect::ALL {
            assert!(!element.base().protects(aspect));
        }
        base_mut(&mut element).locked = true;
        for aspect in ProtectionAspect::ALL {
            assert!(
                element.base().protects(aspect),
                "锁定 = 一把全锁：{aspect:?}"
            );
        }
    }

    #[test]
    fn a_group_moves_on_an_axis_only_if_no_member_is_protected_there() {
        let free = shape("a", Some("g"));
        let mut locked = shape("b", Some("g"));
        base_mut(&mut locked).protection.x = true;
        let mut lone = shape("c", None);
        base_mut(&mut lone).protection.y = true;
        let elements = [free, locked, lone, connector("d")];
        // 组 g：b 锁了水平位置 → a、b 都不能横着动；竖着都能动
        assert!(
            !unit_allows(&elements, 0, ProtectionAspect::X),
            "a 被 b 带住"
        );
        assert!(
            !unit_allows(&elements, 1, ProtectionAspect::X),
            "b 自己锁着"
        );
        assert!(unit_allows(&elements, 0, ProtectionAspect::Y));
        assert!(unit_allows(&elements, 1, ProtectionAspect::Y));
        // 没成组的 c 各算各的：只锁了竖直
        assert!(unit_allows(&elements, 2, ProtectionAspect::X));
        assert!(!unit_allows(&elements, 2, ProtectionAspect::Y));
        // 不受保护的方面照常
        assert!(unit_allows(&elements, 2, ProtectionAspect::Rotation));
        assert!(unit_allows(&elements, 3, ProtectionAspect::Rotation));
        // 越界当作不能动
        assert!(!unit_allows(&elements, 9, ProtectionAspect::Rotation));
    }

    #[test]
    fn page_with_protected_elements_roundtrips_as_json() {
        let mut page = Page::new("页面-1", crate::engine::model::PageSize::A4_LANDSCAPE);
        let mut element = connector("c");
        {
            let protection = &mut base_mut(&mut element).protection;
            protection.start = true;
            protection.end = true;
            protection.theme = true;
        }
        page.elements.push(element);
        let json = serde_json::to_string(&page).expect("serialize");
        assert!(json.contains(r#""protection""#), "{json}");
        let back: Page = serde_json::from_str(&json).expect("deserialize");
        let Element::Connector(connector) = &back.elements[0] else {
            panic!("应是连接线");
        };
        assert!(connector.base.protection.start && connector.base.protection.end);
        assert!(connector.base.protection.theme);
        assert!(!connector.base.protection.width);
    }
}
