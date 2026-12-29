//! 页面分节：文档级的有序分节列表（`Document.sections`）与页面的归属（`Page.section_id`）。
//!
//! 页面按文档顺序排；同一节的页面保持连续的一段（拖动标签跨过节边界就是把页面移进那一节），
//! 未分节的页面可以任意分布、不显示节标题。分节列表本身不在 `ChangeSet` 里，而由
//! [`SectionsChange`] 随页面改动一并入历史（见 `engine::history::DocChange`）。

use super::history::SectionsChange;
use super::model::{new_id, Document, DocumentSection, Page};
use super::ops::{self, ChangeSet, PageChange};
use crate::error::{AppError, AppResult};

/// 一次分节编辑：页面归属 / 顺序的修改 + 分节列表的前后快照（合起来是一步撤销）。
#[derive(Debug, Clone, PartialEq)]
pub struct SectionEdit {
    pub change: ChangeSet,
    pub sections: SectionsChange,
}

fn validate_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() || trimmed.chars().count() > 60 || trimmed.chars().any(char::is_control) {
        return Err(AppError::InvalidInput(
            "分节名称需为 1–60 个字符，不能含控制字符".to_string(),
        ));
    }
    Ok(trimmed.to_string())
}

/// 当前页所在连续段的闭开范围 `[start, end)`（同一 `section_id` 的一段）。
fn block_range(doc: &Document, index: usize) -> (usize, usize) {
    let target = &doc.pages[index].section_id;
    let mut start = index;
    while start > 0 && &doc.pages[start - 1].section_id == target {
        start -= 1;
    }
    let mut end = index + 1;
    while end < doc.pages.len() && &doc.pages[end].section_id == target {
        end += 1;
    }
    (start, end)
}

fn empty_edit(doc: &Document) -> SectionEdit {
    SectionEdit {
        change: ChangeSet::default(),
        sections: SectionsChange {
            before: doc.sections.clone(),
            after: doc.sections.clone(),
        },
    }
}

/// 分节列表去掉已经没有任何页面的分节（按 `pages` 里的实际归属算）。
fn prune_sections(sections: &[DocumentSection], pages: &[Page]) -> Vec<DocumentSection> {
    sections
        .iter()
        .filter(|section| {
            pages
                .iter()
                .any(|page| page.section_id.as_deref() == Some(section.id.as_str()))
        })
        .cloned()
        .collect()
}

/// 新建分节：从第 `index` 页起，把这一页所在连续段（同一节 / 未分节）里从这一页到段尾的
/// 页面一起放进新分节；原分节整段搬空时从列表里去掉。页面顺序不变。
pub fn new_section(doc: &Document, index: usize, name: &str) -> AppResult<SectionEdit> {
    let name = validate_name(name)?;
    if index >= doc.pages.len() {
        return Err(AppError::NotFound(format!("页面 {index} 不存在")));
    }
    let old = doc.pages[index].section_id.clone();
    let (_, end) = block_range(doc, index);
    let id = new_id();
    let mut pages = Vec::new();
    for page in doc.pages[index..end].iter() {
        let after = Page {
            section_id: Some(id.clone()),
            ..page.clone()
        };
        pages.extend(ops::update_page(doc, after)?.pages);
    }
    let mut after_sections = doc.sections.clone();
    if let Some(old) = &old {
        let remains =
            doc.pages.iter().enumerate().any(|(i, p)| {
                (i < index || i >= end) && p.section_id.as_deref() == Some(old.as_str())
            });
        if !remains {
            after_sections.retain(|section| &section.id != old);
        }
    }
    after_sections.push(DocumentSection { id, name });
    Ok(SectionEdit {
        change: ChangeSet {
            page_id: None,
            elements: Vec::new(),
            pages,
        },
        sections: SectionsChange {
            before: doc.sections.clone(),
            after: after_sections,
        },
    })
}

/// 重命名分节。
pub fn rename_section(doc: &Document, section: &str, name: &str) -> AppResult<SectionEdit> {
    let name = validate_name(name)?;
    let Some(index) = doc.sections.iter().position(|s| s.id == section) else {
        return Err(AppError::NotFound(format!("分节 {section} 不存在")));
    };
    if doc.sections[index].name == name {
        return Ok(empty_edit(doc));
    }
    let mut after = doc.sections.clone();
    after[index].name = name;
    Ok(SectionEdit {
        change: ChangeSet::default(),
        sections: SectionsChange {
            before: doc.sections.clone(),
            after,
        },
    })
}

/// 把第 `index` 页移进 `section`（`None` 是移出分节，留在原位）；`to` 给出最终位置时按它挪
/// （拖动标签跨过节边界：落点就是新的页面顺序下标），不给就放到目标节的末尾（移出分节时不动）。
/// 原分节因此没有页面了就一并去掉。
pub fn move_to_section(
    doc: &Document,
    index: usize,
    section: Option<&str>,
    to: Option<usize>,
) -> AppResult<SectionEdit> {
    if index >= doc.pages.len() {
        return Err(AppError::NotFound(format!("页面 {index} 不存在")));
    }
    if let Some(id) = section {
        if !doc.sections.iter().any(|s| s.id == id) {
            return Err(AppError::NotFound(format!("分节 {id} 不存在")));
        }
    }
    let before = &doc.pages[index];
    if before.section_id.as_deref() == section && to.is_none() {
        return Ok(empty_edit(doc));
    }
    let final_index = match to {
        Some(target) => {
            if target >= doc.pages.len() {
                return Err(AppError::NotFound(format!("页面 {target} 不存在")));
            }
            target
        }
        None => match section {
            // 放到目标节的末尾（数的时候跳过本页自己）
            Some(id) => {
                let last = doc
                    .pages
                    .iter()
                    .enumerate()
                    .filter(|(i, p)| *i != index && p.section_id.as_deref() == Some(id))
                    .map(|(i, _)| i)
                    .max();
                match last {
                    Some(last) if index <= last => last,
                    Some(last) => last + 1,
                    None => index,
                }
            }
            None => index,
        },
    };
    let after_page = Page {
        section_id: section.map(str::to_string),
        ..before.clone()
    };
    let mut pages = Vec::new();
    if final_index == index {
        pages.extend(ops::update_page(doc, after_page)?.pages);
    } else {
        pages.push(PageChange {
            id: before.id.clone(),
            before: Some(before.clone()),
            after: None,
            before_index: Some(index),
            after_index: None,
        });
        pages.push(PageChange {
            id: before.id.clone(),
            before: None,
            after: Some(after_page),
            before_index: None,
            after_index: Some(final_index),
        });
    }
    // 移出 / 换节之后原节可能空了：按移动后的页面归属把空节去掉
    let mut after_pages = doc.pages.clone();
    after_pages[index].section_id = section.map(str::to_string);
    let moved = after_pages.remove(index);
    after_pages.insert(final_index, moved);
    let after_sections = prune_sections(&doc.sections, &after_pages);
    Ok(SectionEdit {
        change: ChangeSet {
            page_id: None,
            elements: Vec::new(),
            pages,
        },
        sections: SectionsChange {
            before: doc.sections.clone(),
            after: after_sections,
        },
    })
}

/// 删掉 / 移走一些页面之后分节列表的前后快照：谁都不剩的分节去掉。
pub fn after_removing(doc: &Document, removed: &[String]) -> SectionsChange {
    let remaining: Vec<Page> = doc
        .pages
        .iter()
        .filter(|page| !removed.iter().any(|id| id == &page.id))
        .cloned()
        .collect();
    SectionsChange {
        before: doc.sections.clone(),
        after: prune_sections(&doc.sections, &remaining),
    }
}

/// 把一叠页面搬到另一份文档时带上它们引用的分节：每个被引用的分节换一个新标识，页面上的
/// `section_id` 跟着改；返回新文档要用的分节列表（按原来分节列表的顺序）。
pub fn carry_sections(pages: &mut [Page], sections: &[DocumentSection]) -> Vec<DocumentSection> {
    let mut mapping = std::collections::HashMap::new();
    let mut carried = Vec::new();
    for section in sections {
        let used = pages
            .iter()
            .any(|page| page.section_id.as_deref() == Some(section.id.as_str()));
        if used {
            let id = new_id();
            mapping.insert(section.id.clone(), id.clone());
            carried.push(DocumentSection {
                id,
                name: section.name.clone(),
            });
        }
    }
    for page in pages.iter_mut() {
        page.section_id = page
            .section_id
            .as_ref()
            .and_then(|old| mapping.get(old).cloned());
    }
    carried
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::PageSize;

    fn doc(pages: usize) -> Document {
        let mut doc = Document::new("测试", PageSize::A4_LANDSCAPE);
        doc.pages[0].name = "页 1".to_string();
        for i in 2..=pages {
            let mut page = Page::new(format!("页 {i}"), PageSize::A4_LANDSCAPE);
            page.id = format!("p{i}");
            doc.pages.push(page);
        }
        doc.pages[0].id = "p1".to_string();
        doc
    }

    fn section(id: &str, name: &str) -> DocumentSection {
        DocumentSection {
            id: id.to_string(),
            name: name.to_string(),
        }
    }

    #[test]
    fn a_new_section_takes_the_page_and_its_tail_without_reordering() {
        let mut doc = doc(4);
        let edit = new_section(&doc, 1, "第二节").unwrap();
        assert_eq!(edit.sections.after.len(), 1);
        assert_eq!(edit.sections.after[0].name, "第二节");
        edit.change.apply(&mut doc).unwrap();
        doc.sections = edit.sections.after.clone();
        let new_id = &doc.sections[0].id;
        // 页 2、3 进新节，页 1 不动
        assert_eq!(doc.pages[0].section_id, None);
        assert_eq!(doc.pages[1].section_id.as_deref(), Some(new_id.as_str()));
        assert_eq!(doc.pages[2].section_id.as_deref(), Some(new_id.as_str()));
        assert_eq!(doc.pages[3].section_id.as_deref(), Some(new_id.as_str()));
        assert_eq!(
            doc.pages.iter().map(|p| p.id.as_str()).collect::<Vec<_>>(),
            ["p1", "p2", "p3", "p4"]
        );
    }

    #[test]
    fn splitting_inside_a_section_keeps_the_head_and_new_tail() {
        let mut doc = doc(4);
        doc.sections = vec![section("s1", "旧节")];
        for page in doc.pages.iter_mut().skip(1) {
            page.section_id = Some("s1".to_string());
        }
        // 从第 3 页（下标 2）起分出新节：s1 留下页 2
        let edit = new_section(&doc, 2, "新节").unwrap();
        assert_eq!(edit.sections.after.len(), 2);
        assert_eq!(edit.sections.after[0].id, "s1");
        assert_eq!(edit.sections.after[1].name, "新节");
        let mut after = doc.clone();
        edit.change.apply(&mut after).unwrap();
        after.sections = edit.sections.after.clone();
        assert_eq!(after.pages[1].section_id.as_deref(), Some("s1"));
        assert_eq!(
            after.pages[2].section_id,
            Some(edit.sections.after[1].id.clone())
        );
        assert_eq!(
            after.pages[3].section_id,
            Some(edit.sections.after[1].id.clone())
        );

        // 从一节的开头分出新节：旧节整段搬空，从列表里去掉
        let edit = new_section(&doc, 1, "整段").unwrap();
        assert_eq!(edit.sections.after.len(), 1);
        assert_eq!(edit.sections.after[0].name, "整段");
    }

    #[test]
    fn renaming_a_section_changes_only_the_name() {
        let mut doc = doc(2);
        doc.sections = vec![section("s1", "旧名")];
        let edit = rename_section(&doc, "s1", "  新名  ").unwrap();
        assert!(edit.change.is_empty());
        assert_eq!(edit.sections.after[0].name, "新名");
        assert_eq!(edit.sections.before[0].name, "旧名");
        assert!(rename_section(&doc, "s1", "   ").is_err());
        assert!(rename_section(&doc, "missing", "名字").is_err());
        // 同名：两边一样、空变更
        let same = rename_section(&doc, "s1", "旧名").unwrap();
        assert_eq!(same.sections.before, same.sections.after);
        assert!(same.change.is_empty());
    }

    #[test]
    fn moving_a_page_into_a_section_puts_it_at_the_end_and_prunes_the_old_section() {
        let mut doc = doc(4);
        doc.sections = vec![section("s1", "甲"), section("s2", "乙")];
        doc.pages[0].section_id = Some("s1".to_string());
        doc.pages[3].section_id = Some("s2".to_string());
        // 把未分节的页 3（下标 2）移进乙：排到页 4 后面
        let edit = move_to_section(&doc, 2, Some("s2"), None).unwrap();
        let mut after = doc.clone();
        edit.change.apply(&mut after).unwrap();
        after.sections = edit.sections.after.clone();
        assert_eq!(
            after
                .pages
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            ["p1", "p2", "p4", "p3"]
        );
        assert_eq!(after.pages[3].section_id.as_deref(), Some("s2"));
        assert_eq!(after.pages[2].section_id.as_deref(), Some("s2"));
        // inverse 还原
        let mut back = after.clone();
        edit.change.invert().apply(&mut back).unwrap();
        back.sections = edit.sections.before.clone();
        assert_eq!(back.pages, doc.pages);

        // 把甲独有的页 1 移进乙：甲空了被去掉
        let edit = move_to_section(&doc, 0, Some("s2"), None).unwrap();
        assert_eq!(edit.sections.after.len(), 1);
        assert_eq!(edit.sections.after[0].id, "s2");
        let mut after = doc.clone();
        edit.change.apply(&mut after).unwrap();
        assert_eq!(after.pages.last().unwrap().id, "p1");
        assert_eq!(
            after.pages.last().unwrap().section_id.as_deref(),
            Some("s2")
        );
    }

    #[test]
    fn unassigning_keeps_the_position_and_drops_empty_sections() {
        let mut doc = doc(3);
        doc.sections = vec![section("s1", "甲"), section("s2", "乙")];
        doc.pages[0].section_id = Some("s1".to_string());
        doc.pages[1].section_id = Some("s1".to_string());
        doc.pages[2].section_id = Some("s2".to_string());
        let edit = move_to_section(&doc, 1, None, None).unwrap();
        let mut after = doc.clone();
        edit.change.apply(&mut after).unwrap();
        after.sections = edit.sections.after.clone();
        assert_eq!(after.pages[1].section_id, None);
        assert_eq!(after.pages[0].section_id.as_deref(), Some("s1"));
        assert_eq!(after.sections.len(), 2, "甲还有一页，保留");
        // 甲的最后一页也移出：只剩空节，被去掉；乙不动
        let mut only = doc.clone();
        only.pages[1].section_id = Some("s2".to_string());
        let edit = move_to_section(&only, 0, None, None).unwrap();
        assert_eq!(edit.sections.after.len(), 1);
        assert_eq!(edit.sections.after[0].id, "s2", "只删掉空了的那个");
    }

    #[test]
    fn moving_across_sections_with_an_explicit_slot_reorders_and_assigns() {
        let mut doc = doc(4);
        doc.sections = vec![section("s1", "甲"), section("s2", "乙")];
        doc.pages[0].section_id = Some("s1".to_string());
        doc.pages[1].section_id = Some("s1".to_string());
        doc.pages[2].section_id = Some("s2".to_string());
        doc.pages[3].section_id = Some("s2".to_string());
        // 拖页 1（下标 0）到乙的中间（最终位置 2）：变成 p2, p3, p1, p4（p1 在 s2 里）
        let edit = move_to_section(&doc, 0, Some("s2"), Some(2)).unwrap();
        let mut after = doc.clone();
        edit.change.apply(&mut after).unwrap();
        assert_eq!(
            after
                .pages
                .iter()
                .map(|p| p.id.as_str())
                .collect::<Vec<_>>(),
            ["p2", "p3", "p1", "p4"]
        );
        assert_eq!(after.pages[2].section_id.as_deref(), Some("s2"));
        assert_eq!(edit.sections.after.len(), 2);
    }

    #[test]
    fn deleting_the_last_page_of_a_section_prunes_it() {
        let mut doc = doc(2);
        doc.sections = vec![section("s1", "甲"), section("s2", "乙")];
        doc.pages[0].section_id = Some("s1".to_string());
        doc.pages[1].section_id = Some("s2".to_string());
        let change = after_removing(&doc, &["p2".to_string()]);
        assert_eq!(change.before.len(), 2);
        assert_eq!(change.after.len(), 1);
        assert_eq!(change.after[0].id, "s1");
        let none = after_removing(&doc, &["p1".to_string(), "p2".to_string()]);
        assert!(none.after.is_empty());
    }

    #[test]
    fn carrying_sections_to_another_document_renames_ids_and_drops_unused() {
        let mut pages = vec![
            Page::new("甲", PageSize::A4_LANDSCAPE),
            Page::new("乙", PageSize::A4_LANDSCAPE),
        ];
        pages[0].section_id = Some("s1".to_string());
        let sections = vec![section("s1", "甲节"), section("s2", "乙节")];
        let carried = carry_sections(&mut pages, &sections);
        assert_eq!(carried.len(), 1);
        assert_eq!(carried[0].name, "甲节");
        assert_ne!(carried[0].id, "s1");
        assert_eq!(pages[0].section_id.as_deref(), Some(carried[0].id.as_str()));
        assert_eq!(pages[1].section_id, None);
        // 引用了不存在的分节：清掉
        let mut pages = vec![Page::new("丙", PageSize::A4_LANDSCAPE)];
        pages[0].section_id = Some("missing".to_string());
        let carried = carry_sections(&mut pages, &sections);
        assert!(carried.is_empty());
        assert_eq!(pages[0].section_id, None);
    }
}
