//! 内置模板：首页「新建」点开一份现成的图。
//!
//! 模板是用 [`dsl`] 搭出来的：目录（分类 → 子分类 → 模板）在 [`registry`]，内容在各分类的
//! 文件里。全部自绘——只用内置符号表与连接线，颜色只从内置主题取。
//!
//! - `template_catalog`：[`catalog`] 把每个模板的第一页渲染成 SVG 片段当缩略图（进程内只算一次）；
//! - `doc_new_from_template`：[`document_of`] 现搭一份全新的文档（元素、页面、文档的 id 都是
//!   新发的）。模板定义本身只是静态数据，不存在被改动、被污染的可能。
//!
//! 每个分类的第一个子分类固定是「全部」，内容是其余子分类的并集；精选推荐是跨分类的集合，
//! 它的子分类引用各分类里已有的模板。

mod architecture;
mod chart;
pub(crate) use chart::data_chart;
mod common;
mod dsl;
mod flowchart;
mod mindmap;
mod network;
mod org;
mod registry;
mod timeline;
pub use timeline::with_count as timeline_with_count;

use std::collections::HashMap;
use std::sync::OnceLock;

use crate::engine::dto::{TemplateCatalog, TemplateCategory, TemplateSubcategory, TemplateSummary};
use crate::engine::model::{new_id, Document};
use crate::engine::render;
use crate::engine::text::TextMeasurer;

#[cfg(test)]
mod tests;

use registry::{find, Category, CATEGORIES};

/// 汇总子分类的标识：每个分类的第一项，内容是这个分类下的全部模板。
const ALL: &str = "all";
/// 汇总子分类的中文名（与语言包里的 `start.sub.all` 对应）。
#[cfg(test)]
const ALL_NAME: &str = "全部";

/// 内置模板目录：每个模板带第一页的缩略图（SVG 片段，尺寸是页面尺寸）。
///
/// 整个进程只算一次：模板是静态的，缩略图只跟系统字体度量有关，而字体度量在一次运行里不会变。
/// 第一次调用时用传进来的度量排版，之后原样返回——首页每回来一次、改一次缩放都要重取目录，
/// 不能每次都把几十张图重画一遍。
pub fn catalog(measurer: &dyn TextMeasurer) -> TemplateCatalog {
    static CACHED: OnceLock<TemplateCatalog> = OnceLock::new();
    CACHED.get_or_init(|| build_catalog(measurer)).clone()
}

/// 不走缓存的目录：测试要用不同的字体度量各排一遍时调它。
#[cfg(test)]
pub(crate) fn catalog_uncached(measurer: &dyn TextMeasurer) -> TemplateCatalog {
    build_catalog(measurer)
}

fn build_catalog(measurer: &dyn TextMeasurer) -> TemplateCatalog {
    CatalogBuilder {
        measurer,
        thumbnails: HashMap::new(),
    }
    .build()
}

/// 一个分类里「全部」子分类的模板：其余子分类的并集——按子分类顺序、去重、保持首次出现的顺序。
fn union_of(category: &Category) -> Vec<&'static str> {
    let mut ids: Vec<&'static str> = Vec::new();
    for id in category
        .subs
        .iter()
        .flat_map(|sub| sub.templates.iter())
        .copied()
    {
        if !ids.contains(&id) {
            ids.push(id);
        }
    }
    ids
}

/// 搭目录的中间状态。缩略图按模板标识缓存：同一个模板会出现在多个子分类里
/// （精选、「全部」、它自己的子分类），只渲染一次。
struct CatalogBuilder<'a> {
    measurer: &'a dyn TextMeasurer,
    thumbnails: HashMap<&'static str, TemplateSummary>,
}

impl CatalogBuilder<'_> {
    fn build(mut self) -> TemplateCatalog {
        TemplateCatalog {
            categories: CATEGORIES
                .iter()
                .map(|category| TemplateCategory {
                    id: category.id.to_string(),
                    subcategories: self.subcategories_of(category),
                })
                .collect(),
        }
    }

    fn summary(&mut self, id: &'static str) -> TemplateSummary {
        if let Some(cached) = self.thumbnails.get(id) {
            return cached.clone();
        }
        let template = find(id).expect("目录里的模板标识都要有定义");
        let page = (template.build)().finish();
        let summary = TemplateSummary {
            id: template.id.to_string(),
            width: page.size.width,
            height: page.size.height,
            thumbnail: render::page_svg_fragment(&page, self.measurer),
        };
        self.thumbnails.insert(id, summary.clone());
        summary
    }

    /// 一个分类的子分类：登记的各子分类，最前面加一项「全部」（其余子分类的并集）。
    fn subcategories_of(&mut self, category: &Category) -> Vec<TemplateSubcategory> {
        let mut subcategories: Vec<TemplateSubcategory> = category
            .subs
            .iter()
            .map(|sub| TemplateSubcategory {
                id: sub.id.to_string(),
                templates: sub.templates.iter().map(|id| self.summary(id)).collect(),
            })
            .collect();
        let templates = union_of(category)
            .into_iter()
            .map(|id| self.summary(id))
            .collect();
        subcategories.insert(
            0,
            TemplateSubcategory {
                id: ALL.to_string(),
                templates,
            },
        );
        subcategories
    }
}

/// 目录的词条表（按展示顺序）：分类 → 子分类 → 模板，每级带中文基准文案。
/// 给语言包生成三语词条用；结构与 [`catalog`] 一致，含每个分类开头的「全部」。
#[cfg(test)]
pub(crate) fn catalog_sheet() -> serde_json::Value {
    let templates_of = |ids: &[&'static str]| -> Vec<serde_json::Value> {
        ids.iter()
            .map(|id| {
                let template = find(id).expect("目录里的模板标识都要有定义");
                serde_json::json!({ "id": template.id, "name": template.name })
            })
            .collect()
    };
    let subs_of = |category: &Category| -> Vec<serde_json::Value> {
        std::iter::once(serde_json::json!({
            "sub": ALL,
            "name": ALL_NAME,
            "templates": templates_of(&union_of(category)),
        }))
        .chain(category.subs.iter().map(|sub| {
            serde_json::json!({
                "sub": sub.id,
                "name": sub.name,
                "templates": templates_of(sub.templates),
            })
        }))
        .collect()
    };
    serde_json::Value::Array(
        CATEGORIES
            .iter()
            .map(|category| {
                serde_json::json!({
                    "category": category.id,
                    "name": category.name,
                    "subs": subs_of(category),
                })
            })
            .collect(),
    )
}

/// 精选和全部只是入口，工作区取原始分类。未知来源按普通绘图打开。
pub fn workspace(id: &str) -> Option<crate::engine::dto::TemplateWorkspace> {
    for category in CATEGORIES.iter().filter(|c| c.id != "featured") {
        for sub in category.subs {
            if sub.templates.contains(&id) {
                return Some(crate::engine::dto::TemplateWorkspace {
                    category: category.id.into(),
                    subcategory: sub.id.into(),
                    template: id.into(),
                });
            }
        }
    }
    None
}

/// 从模板生成一份全新的文档：标题取模板名，内容重新搭一遍（元素、页面、文档的 id 都是新发的）。
/// 模板标识不存在返回 `None`。
pub fn document_of(id: &str) -> Option<Document> {
    let template = find(id)?;
    let page = (template.build)().finish();
    Some(Document {
        id: new_id(),
        title: template.name.to_string(),
        pages: vec![page],
        active_page: 0,
        // 模板不声明用的是哪套主题：文档先不记，用户在画廊里套用后才记
        theme: None,
        sections: Vec::new(),
        template: Some(id.to_string()),
        repair_notes: Vec::new(),
    })
}
