//! 形状的可读编号属于页面。用于展示，文档关系仍按实际元素 id 解析。
use super::model::{Document, Page};
use super::protection::base_mut;
use std::collections::{HashMap, HashSet};

const FIRST: u32 = 101;

/// 撤销栈可能暂时拿掉一个元素。会话中仍保留其编号，重做时用原编号。
#[derive(Default, Debug)]
pub(crate) struct ShapeNumbers(HashMap<String, PageNumbers>);

#[derive(Default, Debug)]
struct PageNumbers {
    by_id: HashMap<String, u32>,
    last: u32,
}

impl ShapeNumbers {
    pub fn update(&mut self, doc: &mut Document) {
        for page in &mut doc.pages {
            let numbers = self
                .0
                .entry(page.id.clone())
                .or_insert_with(|| PageNumbers::restore(page));
            for item in &mut page.elements {
                let base = base_mut(item);
                if let Some(number) = numbers.by_id.get(&base.id) {
                    base.shape_number = Some(*number);
                } else {
                    // 粘贴、再制和拖动复制携带源元素的数据，但在当前页有新的身份。
                    numbers.last += 1;
                    numbers.by_id.insert(base.id.clone(), numbers.last);
                    base.shape_number = Some(numbers.last);
                }
            }
        }
    }
}

impl PageNumbers {
    fn restore(page: &Page) -> Self {
        // 旧文档没有编号。先保留已有且不重复的值，再按初次装入顺序补齐。
        let mut result = Self {
            last: FIRST - 1,
            ..Default::default()
        };
        let mut seen = HashSet::new();
        for item in &page.elements {
            let base = item.base();
            if let Some(number) = base
                .shape_number
                .filter(|n| (FIRST..=i32::MAX as u32).contains(n) && seen.insert(*n))
            {
                result.last = result.last.max(number);
                result.by_id.insert(base.id.clone(), number);
            }
        }
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Element, PageSize, ShapeElement};
    use crate::engine::shapes::ShapeKind;

    fn shape(number: Option<u32>) -> Element {
        let mut rect = ShapeElement::new(5., 5., 25., 25., ShapeKind::Rectangle);
        rect.base.shape_number = number;
        Element::Shape(rect)
    }
    fn numbers(doc: &Document) -> Vec<u32> {
        doc.pages[0]
            .elements
            .iter()
            .map(|item| item.base().shape_number.unwrap())
            .collect()
    }
    #[test]
    fn repair_then_preserve_across_reordering_redo_and_reopen() {
        let mut doc = Document::new(
            "test",
            PageSize {
                width: 842.,
                height: 595.,
            },
        );
        doc.pages[0].elements = vec![
            shape(None),
            shape(Some(101)),
            shape(Some(101)),
            shape(Some(u32::MAX)),
        ];
        let mut index = ShapeNumbers::default();
        index.update(&mut doc);
        assert_eq!(numbers(&doc), [102, 101, 103, 104]);
        doc.pages[0].elements.reverse();
        let mut removed = doc.pages[0].elements.remove(0);
        base_mut(&mut removed).shape_number = None;
        doc.pages[0].elements.push(shape(Some(101)));
        index.update(&mut doc);
        doc.pages[0].elements.push(removed);
        index.update(&mut doc);
        assert_eq!(numbers(&doc), [103, 101, 102, 105, 104]);
        ShapeNumbers::default().update(&mut doc);
        assert_eq!(numbers(&doc), [103, 101, 102, 105, 104]);
    }
}
