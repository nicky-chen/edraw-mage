//! 自定义放映方案：一份文档可以存几套「放哪几页、按什么顺序放」（视图 → 幻灯片 → 自定义幻灯片）。
//!
//! 方案是文档级设置，不是页面内容：不进撤销栈，改了直接落库（`database/dao/slideshows.rs`），
//! 演示本身不动文档（前端拿着 `pages_render` 的只读结果去画）。
//!
//! 方案里记的是**页面 id**，不是页面下标：页面删了、挪了顺序、复制了，方案都不用跟着改——
//! 下发时再按当时的页面顺序换算成下标（[`page_indices`]），已经删掉的页面跳过；
//! 撤销一次删页，方案里的那一页也自己回来。命令的入参用的是下标（前端只认 `SceneDto.pages`
//! 里的下标），[`page_ids`] 负责换回去，越界的下标拒收。
//!
//! 这里只管方案列表的规则（校验、增删改、换算），不知道数据库，也不知道传输层。

use serde::{Deserialize, Serialize};

use super::dto::SlideshowSummary;
use super::model::{new_id, Document};
use crate::error::{AppError, AppResult};

/// 方案名字最多这么多字符；前端名称输入框的 `maxLength` 用的是同一个数。
pub const NAME_MAX_CHARS: usize = 60;

/// 一套自定义放映方案（引擎与库里的形态）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Slideshow {
    pub id: String,
    pub name: String,
    /// 要播放的页面 id，按播放顺序；同一页可以出现多次。
    pub pages: Vec<String>,
}

/// 校验并整理方案名字：去掉首尾空白。全是空白、或超过 [`NAME_MAX_CHARS`] 个字符报 `invalid_input`。
pub fn clean_name(name: &str) -> AppResult<String> {
    let trimmed = name.trim();
    if trimmed.is_empty() {
        return Err(AppError::InvalidInput("方案名称不能为空".to_string()));
    }
    let count = trimmed.chars().count();
    if count > NAME_MAX_CHARS {
        return Err(AppError::InvalidInput(format!(
            "方案名称最多 {NAME_MAX_CHARS} 个字符"
        )));
    }
    Ok(trimmed.to_string())
}

/// 页面下标换算成页面 id。越界的下标（前端拿着删过页的旧列表）拒收，报错里带下标与页数。
pub fn page_ids(doc: &Document, pages: &[u32]) -> AppResult<Vec<String>> {
    let count = doc.pages.len();
    pages
        .iter()
        .map(|&index| {
            doc.pages
                .get(index as usize)
                .map(|page| page.id.clone())
                .ok_or_else(|| {
                    AppError::InvalidInput(format!(
                        "页面下标 {index} 超出范围（文档共 {count} 页）"
                    ))
                })
        })
        .collect()
}

/// 方案此刻要播放的页面下标（按播放顺序）；已经删掉的页面跳过。
pub fn page_indices(doc: &Document, plan: &Slideshow) -> Vec<u32> {
    plan.pages
        .iter()
        .filter_map(|id| {
            doc.pages
                .iter()
                .position(|page| &page.id == id)
                .map(|index| index as u32)
        })
        .collect()
}

/// 按 id 找方案在列表里的位置；找不到报 `not_found`。
fn position_of(plans: &[Slideshow], id: &str) -> AppResult<usize> {
    plans
        .iter()
        .position(|plan| plan.id == id)
        .ok_or_else(|| AppError::NotFound(format!("自定义放映方案 {id} 不存在")))
}

/// 保存一套方案，返回它的 id。`id` 没给是新建：起一个新标识、追加到列表末尾；给了就改那一套
/// 的名字与页面（重命名、改页面顺序都走这里）。`pages` 是页面下标，按播放顺序，可以重复。
///
/// 校验全部在动列表之前做完：名字是空白、一页都没选、下标越界、要改的方案不存在，
/// 列表都原样不动。
pub fn save(
    plans: &mut Vec<Slideshow>,
    id: Option<&str>,
    name: &str,
    doc: &Document,
    pages: &[u32],
) -> AppResult<String> {
    let name = clean_name(name)?;
    if pages.is_empty() {
        return Err(AppError::InvalidInput("方案至少要有一页".to_string()));
    }
    let pages = page_ids(doc, pages)?;
    let Some(id) = id else {
        let id = new_id();
        plans.push(Slideshow {
            id: id.clone(),
            name,
            pages,
        });
        return Ok(id);
    };
    let at = position_of(plans, id)?;
    plans[at].name = name;
    plans[at].pages = pages;
    Ok(id.to_string())
}

/// 删除一套方案，返回删掉的那一套；找不到报 `not_found`。
pub fn remove(plans: &mut Vec<Slideshow>, id: &str) -> AppResult<Slideshow> {
    let at = position_of(plans, id)?;
    Ok(plans.remove(at))
}

/// 下发用：全部方案连同此刻的页面下标，按保存先后。页面全删光的方案也照列（名字还在，
/// 留给用户删），只是 `pages` 是空的。
pub fn summaries(doc: &Document, plans: &[Slideshow]) -> Vec<SlideshowSummary> {
    plans
        .iter()
        .map(|plan| SlideshowSummary {
            id: plan.id.clone(),
            name: plan.name.clone(),
            pages: page_indices(doc, plan),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::model::{Page, PageSize};

    /// 三页的文档（页面 id 是 p1 / p2 / p3）。
    fn doc() -> Document {
        let mut doc = Document::new("方案", PageSize::A4_LANDSCAPE);
        doc.pages[0].id = "p1".to_string();
        for n in 2..=3 {
            doc.pages
                .push(Page::new(format!("页面-{n}"), PageSize::A4_LANDSCAPE));
            doc.pages[n - 1].id = format!("p{n}");
        }
        doc
    }

    fn names(plans: &[Slideshow]) -> Vec<&str> {
        plans.iter().map(|plan| plan.name.as_str()).collect()
    }

    #[test]
    fn names_are_trimmed_and_blank_or_overlong_names_are_rejected() {
        assert_eq!(clean_name("  汇报  ").expect("trim"), "汇报");
        for blank in ["", "   ", "\t\n"] {
            let err = clean_name(blank).expect_err("blank name");
            assert_eq!(err.code(), "invalid_input");
            assert!(err.to_string().contains("方案名称不能为空"), "{err}");
        }
        // 上限按字符数算（一个汉字算一个），恰好到上限还可以
        let limit = "名".repeat(NAME_MAX_CHARS);
        assert_eq!(clean_name(&limit).expect("at limit"), limit);
        let err = clean_name(&format!("{limit}多")).expect_err("over limit");
        assert_eq!(err.code(), "invalid_input");
    }

    #[test]
    fn page_indices_become_ids_and_out_of_range_ones_are_rejected() {
        let doc = doc();
        assert_eq!(
            page_ids(&doc, &[2, 0, 2]).expect("ids"),
            ["p3", "p1", "p3"],
            "按给出的顺序换算，同一页可以重复"
        );
        let err = page_ids(&doc, &[0, 3]).expect_err("out of range");
        assert_eq!(err.code(), "invalid_input");
        assert!(err.to_string().contains("页面下标 3"), "{err}");
        assert!(err.to_string().contains("共 3 页"), "{err}");
    }

    #[test]
    fn saving_without_an_id_appends_and_saving_with_one_renames_and_reorders() {
        let doc = doc();
        let mut plans = Vec::new();

        let first = save(&mut plans, None, " 第一套 ", &doc, &[0, 1]).expect("new");
        let second = save(&mut plans, None, "第二套", &doc, &[2]).expect("new");
        assert_ne!(first, second, "两套方案的标识不同");
        assert_eq!(
            names(&plans),
            ["第一套", "第二套"],
            "新方案追加在末尾，按保存先后"
        );

        // 重命名：只改名字，页面不动
        save(&mut plans, Some(&first), "汇报", &doc, &[0, 1]).expect("rename");
        assert_eq!(names(&plans), ["汇报", "第二套"]);
        assert_eq!(plans[0].pages, ["p1", "p2"]);

        // 改顺序：同一批页面换个顺序
        save(&mut plans, Some(&first), "汇报", &doc, &[1, 0, 1]).expect("reorder");
        assert_eq!(plans[0].pages, ["p2", "p1", "p2"]);
        assert_eq!(names(&plans), ["汇报", "第二套"], "改已有方案不会多出一套");

        // 改一套不存在的方案：拒收，列表不动
        let err = save(&mut plans, Some("ghost"), "幽灵", &doc, &[0]).expect_err("unknown id");
        assert_eq!(err.code(), "not_found");
        assert_eq!(plans.len(), 2);
    }

    #[test]
    fn invalid_saves_leave_the_list_untouched() {
        let doc = doc();
        let mut plans = Vec::new();
        let id = save(&mut plans, None, "第一套", &doc, &[0]).expect("new");
        let before = plans.clone();

        let cases: [(&str, &[u32]); 4] = [
            ("", &[0]),
            ("   ", &[0]),
            ("没选页", &[]),
            ("越界", &[0, 9]),
        ];
        for (name, pages) in cases {
            let err = save(&mut plans, Some(&id), name, &doc, pages).expect_err("invalid save");
            assert_eq!(err.code(), "invalid_input", "{name}");
            assert_eq!(plans, before, "校验不过时列表原样不动");
            // 新建同理：不会留下半套
            assert!(save(&mut plans, None, name, &doc, pages).is_err());
            assert_eq!(plans, before);
        }
    }

    #[test]
    fn removing_takes_exactly_that_plan_and_reports_unknown_ids() {
        let doc = doc();
        let mut plans = Vec::new();
        let first = save(&mut plans, None, "第一套", &doc, &[0]).expect("new");
        save(&mut plans, None, "第二套", &doc, &[1]).expect("new");

        let gone = remove(&mut plans, &first).expect("remove");
        assert_eq!(gone.name, "第一套");
        assert_eq!(names(&plans), ["第二套"]);

        let err = remove(&mut plans, &first).expect_err("already gone");
        assert_eq!(err.code(), "not_found");
    }

    #[test]
    fn plans_follow_pages_by_id_across_deletes_reorders_and_duplicates() {
        let mut doc = doc();
        let mut plans = Vec::new();
        save(&mut plans, None, "全程", &doc, &[0, 1, 2]).expect("new");
        save(&mut plans, None, "开头", &doc, &[0]).expect("new");

        let indices = |doc: &Document, at: usize| page_indices(doc, &plans[at]);
        assert_eq!(indices(&doc, 0), [0, 1, 2]);
        assert_eq!(indices(&doc, 1), [0]);

        // 删掉第 2 页：记着页面 id 的方案跳过它，其余照旧（按 id 认页，不是按下标）
        doc.pages.remove(1);
        assert_eq!(indices(&doc, 0), [0, 1], "原第 1、3 页现在排在 0、1");
        assert_eq!(indices(&doc, 1), [0]);

        // 把最后一页挪到最前：方案跟着页面走，播放的还是那几页
        let last = doc.pages.pop().expect("last page");
        doc.pages.insert(0, last);
        assert_eq!(
            indices(&doc, 0),
            [1, 0],
            "原第 1 页现在是下标 1，原第 3 页是下标 0"
        );
        assert_eq!(indices(&doc, 1), [1]);

        // 复制出的一页是新页面（新的 id），不在任何方案里
        let mut copy = doc.pages[0].clone();
        copy.id = "copy".to_string();
        doc.pages.push(copy);
        assert_eq!(indices(&doc, 0), [1, 0]);

        // 页面全删光的方案（只剩一页时删不掉，这里直接清空模拟）：照列，但一页都不放
        doc.pages.clear();
        assert_eq!(indices(&doc, 0), Vec::<u32>::new());
        let listed = summaries(&doc, &plans);
        assert_eq!(
            names(&plans),
            ["全程", "开头"],
            "方案不会因为页面没了被删掉"
        );
        assert_eq!(
            (listed[0].name.as_str(), listed[0].pages.len()),
            ("全程", 0)
        );
    }

    #[test]
    fn summaries_carry_ids_names_and_the_current_page_indices() {
        let doc = doc();
        let mut plans = Vec::new();
        let id = save(&mut plans, None, "汇报", &doc, &[2, 0]).expect("new");
        let listed = summaries(&doc, &plans);
        assert_eq!(listed.len(), 1);
        assert_eq!(
            (listed[0].id.as_str(), listed[0].name.as_str()),
            (id.as_str(), "汇报")
        );
        assert_eq!(listed[0].pages, [2, 0]);
    }

    #[test]
    fn a_plan_round_trips_through_json() {
        // 库里页面 id 数组按 JSON 存：序列化形态就是落盘形态
        let plan = Slideshow {
            id: "s1".to_string(),
            name: "汇报".to_string(),
            pages: vec!["p1".to_string(), "p3".to_string()],
        };
        let json = serde_json::to_string(&plan).expect("serialize");
        assert_eq!(
            serde_json::from_str::<Slideshow>(&json).expect("deserialize"),
            plan
        );
    }
}
