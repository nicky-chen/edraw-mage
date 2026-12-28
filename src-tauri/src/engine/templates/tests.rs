//! 内置模板的测试：目录完整性、文档生成、缩略图，以及搭出来的图本身靠不靠得住
//! （内容都在页面里、节点不重叠、连接线不穿过无关节点、文字不溢出图形）。

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use crate::engine::dto::TemplateCatalog;

use super::{
    catalog_sheet, catalog_uncached as build_catalog, document_of, registry::CATEGORIES,
    registry::TEMPLATES,
};
use crate::engine::geom::{element_corners, Bounds, Point};
use crate::engine::model::{Element, Endpoint, Page, PageSize};
use crate::engine::ops;
use crate::engine::render::{route_of, RenderItemKind};
use crate::engine::routing;
use crate::engine::text::{FakeMeasurer, SystemFonts, TextMeasurer};

/// 首页的分类键 `start.category.<id>`，顺序也照它。
const CATEGORY_IDS: [&str; 8] = [
    "featured",
    "flowchart",
    "mindmap",
    "org",
    "network",
    "architecture",
    "common",
    "chart",
];

/// 首页现有的流程图子分类键 `start.sub.<id>`。
const FLOWCHART_SUBS: [&str; 11] = [
    "all", "basic", "creative", "data", "swimlane", "bpmn", "event", "idef", "sdl", "workflow",
    "audit",
];

/// 首页现有的五个精选模板键 `start.template.<id>`，顺序也照它。
const FEATURED: [&str; 5] = ["weekly", "order", "release", "leave", "support"];

/// 测试用的目录：同一种度量整个测试进程只排一遍（几十张缩略图排一遍要好几秒）。
fn catalog(_measurer: &FakeMeasurer) -> &'static TemplateCatalog {
    static CACHED: OnceLock<TemplateCatalog> = OnceLock::new();
    CACHED.get_or_init(|| build_catalog(&FakeMeasurer))
}

fn page_of(id: &str) -> Page {
    document_of(id)
        .expect("模板应能生成文档")
        .pages
        .into_iter()
        .next()
        .expect("一个模板至少一页")
}

fn ids_of(page: &Page) -> Vec<String> {
    let mut ids = vec![page.id.clone()];
    ids.extend(
        page.elements
            .iter()
            .map(|element| element.base().id.clone()),
    );
    ids
}

fn bbox(element: &Element) -> Bounds {
    Bounds::from_points(element_corners(element.base())).expect("元素框")
}

/// 元素是不是「线条」：不描边、没有文字的细长实心矩形（墙、坐标轴、鱼骨图的骨线），
/// 本来就画在别的节点上面或穿过它们。
fn is_stroke(element: &Element) -> bool {
    let Element::Shape(shape) = element else {
        return false;
    };
    shape.text.is_none()
        && shape.style.stroke.width == 0.0
        && shape.style.fill.kind == crate::engine::model::FillKind::Solid
        && shape.base.width.min(shape.base.height) <= 10.0
}

/// 元素是不是「标注圈」：空心、虚线描边的形状（覆盖范围、强调圈），本来就画在别的东西上面。
fn is_annotation(element: &Element) -> bool {
    let Element::Shape(shape) = element else {
        return false;
    };
    shape.style.fill.kind == crate::engine::model::FillKind::None
        && shape.style.stroke.dash == crate::engine::model::DashStyle::Dash
}

/// 元素是不是「底板」：里面还装着别的元素（泳道、分区、表格的父格）。
fn is_backdrop(element: &Element, page: &Page) -> bool {
    let own = bbox(element);
    page.elements.iter().any(|other| {
        !std::ptr::eq(other, element)
            && !matches!(other, Element::Connector(_))
            && own.contains(bbox(other))
            && other.base().id != element.base().id
    })
}

// ---------------------------------------------------------------------------
// 目录
// ---------------------------------------------------------------------------

#[test]
fn categories_follow_the_home_page_keys_in_order() {
    let view = catalog(&FakeMeasurer);
    let ids: Vec<&str> = view
        .categories
        .iter()
        .map(|category| category.id.as_str())
        .collect();
    assert_eq!(ids, CATEGORY_IDS);
    // 顺序稳定：两次调用一模一样
    assert_eq!(view, catalog(&FakeMeasurer));
}

#[test]
fn flowchart_subcategories_match_the_home_page_keys() {
    let catalog = catalog(&FakeMeasurer);
    let flowchart = catalog
        .categories
        .iter()
        .find(|category| category.id == "flowchart")
        .expect("流程图分类");
    let ids: Vec<&str> = flowchart
        .subcategories
        .iter()
        .map(|sub| sub.id.as_str())
        .collect();
    assert_eq!(ids, FLOWCHART_SUBS);
}

#[test]
fn featured_is_a_cross_category_collection_with_the_five_picks_first() {
    let catalog = catalog(&FakeMeasurer);
    let featured = &catalog.categories[0];
    assert_eq!(featured.id, "featured");
    // 「全部」之外还有几组跨分类挑出来的子分类
    assert!(
        featured.subcategories.len() >= 3,
        "精选至少是「全部」加两个子分类，实际 {}",
        featured.subcategories.len()
    );
    let ids = |sub: usize| -> Vec<&str> {
        featured.subcategories[sub]
            .templates
            .iter()
            .map(|template| template.id.as_str())
            .collect()
    };
    // 「全部」的开头就是首页那五个精选模板，顺序照首页；它们也是第一个子分类的全部内容
    assert_eq!(&ids(0)[..FEATURED.len()], FEATURED);
    assert_eq!(ids(1), FEATURED);
    // 精选里的每个模板都是别的分类里已有的
    let elsewhere: HashSet<&str> = catalog.categories[1..]
        .iter()
        .flat_map(|category| &category.subcategories[0].templates)
        .map(|template| template.id.as_str())
        .collect();
    for id in ids(0) {
        assert!(
            elsewhere.contains(id),
            "精选里的 {id} 应是别的分类里已有的模板"
        );
    }
}

#[test]
fn every_category_and_subcategory_is_well_formed() {
    let catalog = catalog(&FakeMeasurer);
    let mut sub_ids = HashSet::new();
    let mut template_ids = HashSet::new();
    for category in &catalog.categories {
        // 「全部」排第一，内容是这个分类下全部模板（去重、按子分类顺序）
        assert_eq!(category.subcategories[0].id, "all", "{}", category.id);
        let rest: Vec<&str> = category.subcategories[1..]
            .iter()
            .flat_map(|sub| sub.templates.iter().map(|template| template.id.as_str()))
            .fold(Vec::new(), |mut acc, id| {
                if !acc.contains(&id) {
                    acc.push(id);
                }
                acc
            });
        let all: Vec<&str> = category.subcategories[0]
            .templates
            .iter()
            .map(|template| template.id.as_str())
            .collect();
        assert_eq!(all, rest, "{} 的「全部」应汇总其余子分类", category.id);

        let distinct: HashSet<&str> = all.iter().copied().collect();
        // 流程图的子分类是首页定死的十一个；其余分类自己定，控制在 3–8 个
        let range = if category.id == "flowchart" {
            3..=11
        } else {
            3..=8
        };
        assert!(
            range.contains(&category.subcategories.len()),
            "{} 应有 {:?} 个子分类，实际 {}",
            category.id,
            range,
            category.subcategories.len()
        );
        assert!(
            distinct.len() >= 4,
            "{} 至少 4 个模板，实际 {}",
            category.id,
            distinct.len()
        );
        for sub in &category.subcategories {
            assert!(
                !sub.templates.is_empty(),
                "{} / {} 没有模板",
                category.id,
                sub.id
            );
            if sub.id != "all" {
                // 「全部」每个分类都有一份，是汇总；其余子分类标识在全库唯一
                assert!(
                    sub_ids.insert(sub.id.as_str()),
                    "子分类标识在全库要唯一：{}",
                    sub.id
                );
            }
            // 同一个模板可以挂在几个子分类下（精选、「全部」），但一个子分类里不重复
            let mut within: HashSet<&str> = HashSet::new();
            for template in &sub.templates {
                assert!(
                    within.insert(template.id.as_str()),
                    "{} / {} 里模板 {} 重复出现",
                    category.id,
                    sub.id,
                    template.id
                );
                template_ids.insert(template.id.as_str());
            }
        }
    }
    // 登记表里的模板都挂进了目录，目录里的模板也都有登记
    let registered: HashSet<&str> = TEMPLATES.iter().map(|template| template.id).collect();
    assert_eq!(registered, template_ids);
    assert!(
        registered.len() >= 30,
        "全库模板不少于 30 个，实际 {}",
        registered.len()
    );
    assert_eq!(CATEGORIES.len(), CATEGORY_IDS.len());
}

#[test]
fn catalog_survives_a_json_round_trip() {
    // 目录只出不进（没有 Deserialize）：比对两次调用的 JSON，确认序列化是确定的
    let first = serde_json::to_value(catalog(&FakeMeasurer)).expect("序列化");
    let second = serde_json::to_value(catalog(&FakeMeasurer)).expect("序列化");
    assert_eq!(first, second);
    assert_eq!(first["categories"][0]["id"], "featured");
    assert!(
        first["categories"][0]["subcategories"][0]["templates"][0]["thumbnail"]
            .as_str()
            .is_some_and(|thumb| thumb.contains("<path"))
    );
}

#[test]
fn every_category_subcategory_and_template_has_a_chinese_name() {
    // 中文名是语言包词条的基准文案：每一级都得有，而且不带首尾空白
    for category in CATEGORIES {
        assert!(
            !category.name.trim().is_empty(),
            "分类 {} 没有中文名",
            category.id
        );
        for sub in category.subs {
            assert!(!sub.name.trim().is_empty(), "子分类 {} 没有中文名", sub.id);
            assert_eq!(
                sub.name.trim(),
                sub.name,
                "子分类 {} 的中文名带首尾空白",
                sub.id
            );
            for id in sub.templates {
                let template = TEMPLATES
                    .iter()
                    .find(|template| template.id == *id)
                    .unwrap_or_else(|| panic!("{} 引用了没登记的模板 {id}", sub.id));
                assert!(
                    !template.name.trim().is_empty(),
                    "模板 {} 没有中文名",
                    template.id
                );
            }
        }
    }
}

/// 词条表与真实目录逐项一致（分类、子分类、模板的标识与顺序），每级都带中文名。
/// `EDRAW_TEMPLATE_CATALOG_EXPORT=<文件> cargo test --lib templates::tests::export` 把它写成 JSON，
/// 给语言包生成三语词条用；不设环境变量时只核对结构。
#[test]
fn export_catalog_for_i18n_entries() {
    let sheet = catalog_sheet();
    let entries = sheet.as_array().expect("词条表是数组");
    let named = |value: &serde_json::Value| -> bool {
        value.as_str().is_some_and(|text| !text.trim().is_empty())
    };
    let catalog = catalog(&FakeMeasurer);
    assert_eq!(entries.len(), catalog.categories.len());
    for (entry, category) in entries.iter().zip(&catalog.categories) {
        assert_eq!(entry["category"], category.id);
        assert!(named(&entry["name"]), "{} 没有中文名", category.id);
        let subs = entry["subs"].as_array().expect("子分类是数组");
        assert_eq!(subs.len(), category.subcategories.len());
        for (sub_entry, sub) in subs.iter().zip(&category.subcategories) {
            assert_eq!(sub_entry["sub"], sub.id);
            assert!(named(&sub_entry["name"]), "{} 没有中文名", sub.id);
            let templates = sub_entry["templates"].as_array().expect("模板是数组");
            let ids: Vec<&str> = templates
                .iter()
                .map(|template| template["id"].as_str().expect("模板标识"))
                .collect();
            let expected: Vec<&str> = sub
                .templates
                .iter()
                .map(|template| template.id.as_str())
                .collect();
            assert_eq!(ids, expected, "{} / {}", category.id, sub.id);
            for template in templates {
                assert!(named(&template["name"]), "{} 没有中文名", template["id"]);
            }
        }
    }
    // 每个分类以「全部」开头；精选的全部以首页那五个开头
    for entry in entries {
        assert_eq!(entry["subs"][0]["sub"], "all", "{}", entry["category"]);
        assert_eq!(entry["subs"][0]["name"], "全部", "{}", entry["category"]);
    }
    assert_eq!(entries[0]["category"], "featured");
    assert_eq!(entries[0]["subs"][0]["templates"][0]["id"], "weekly");
    assert_eq!(
        entries[0]["subs"][0]["templates"][0]["name"],
        "项目周报流程"
    );

    let Ok(path) = std::env::var("EDRAW_TEMPLATE_CATALOG_EXPORT") else {
        return;
    };
    let json = serde_json::to_string_pretty(&sheet).expect("序列化词条表");
    std::fs::write(&path, format!("{json}\n"))
        .unwrap_or_else(|error| panic!("写词条表 {path}：{error}"));
}

// ---------------------------------------------------------------------------
// 文档
// ---------------------------------------------------------------------------

#[test]
fn every_template_builds_a_non_empty_document_with_fresh_ids() {
    for template in TEMPLATES {
        let first = document_of(template.id).expect("模板应存在");
        let second = document_of(template.id).expect("模板应存在");
        assert_eq!(first.title, template.name, "{}", template.id);
        assert_eq!(first.pages.len(), 1, "{}", template.id);
        assert_eq!(first.active_page, 0);
        assert!(
            !first.pages[0].elements.is_empty(),
            "{} 应有内容",
            template.id
        );
        assert!(
            matches!(
                first.pages[0].size,
                PageSize::A4_PORTRAIT | PageSize::A4_LANDSCAPE
            ),
            "{} 的页面应是 A4 纵向或横向",
            template.id
        );
        // 一次生成的文档里 id 不重复；两次生成互不相干
        let a = ids_of(&first.pages[0]);
        let b = ids_of(&second.pages[0]);
        let unique: HashSet<&str> = a.iter().map(String::as_str).collect();
        assert_eq!(unique.len(), a.len(), "{} 内部有重复 id", template.id);
        assert!(
            a.iter().all(|id| !b.contains(id)),
            "{} 两次生成的 id 重复了",
            template.id
        );
        assert_ne!(first.id, second.id);
        // 两次生成的内容一样（模板是确定性的，不存在被上一次生成改掉的状态）
        let shape_of = |doc: &crate::engine::model::Document| -> String {
            doc.pages[0]
                .elements
                .iter()
                .map(|element| match element {
                    Element::Shape(shape) => format!("{:?}", shape.shape),
                    Element::Connector(_) => "c".to_string(),
                    Element::Text(_) => "t".to_string(),
                    Element::Image(_) => "i".to_string(),
                })
                .collect::<Vec<_>>()
                .join(",")
        };
        assert_eq!(shape_of(&first), shape_of(&second), "{}", template.id);
    }
}

#[test]
fn unknown_template_ids_have_no_document() {
    assert!(document_of("nope").is_none());
    assert!(document_of("").is_none());
    assert!(document_of("Order").is_none(), "标识区分大小写");
}

#[test]
fn connectors_are_pinned_to_existing_elements() {
    let mut total_connectors = 0;
    for template in TEMPLATES {
        let page = page_of(template.id);
        let shapes: HashSet<&str> = page
            .elements
            .iter()
            .filter(|element| !matches!(element, Element::Connector(_)))
            .map(|element| element.base().id.as_str())
            .collect();
        for element in &page.elements {
            let Element::Connector(connector) = element else {
                continue;
            };
            total_connectors += 1;
            for (side, endpoint) in [("起点", &connector.start), ("终点", &connector.end)] {
                let Endpoint::Port { element_id, .. } = endpoint else {
                    panic!("{} 的连接线{side}应钉在端口上", template.id);
                };
                assert!(
                    shapes.contains(element_id.as_str()),
                    "{} 的连接线{side}指向不存在的元素 {element_id}",
                    template.id
                );
                assert_ne!(
                    element_id.as_str(),
                    element.base().id.as_str(),
                    "{} 的连接线连到自己",
                    template.id
                );
            }
        }
    }
    // 图表、清单这类模板本来就没有连接线，但全库加起来得有，而且全部钉在端口上
    assert!(total_connectors > 100, "全库连接线太少：{total_connectors}");
}

#[test]
fn template_contents_are_all_different() {
    let mut seen: HashMap<String, &str> = HashMap::new();
    let mut names = HashSet::new();
    for template in TEMPLATES {
        assert!(names.insert(template.name), "模板名重复：{}", template.name);
        let page = page_of(template.id);
        // 指纹：页面方向 + 每个元素的种类与文字 + 连线关系
        let describe_endpoint = |endpoint: &Endpoint| match endpoint {
            Endpoint::Port { element_id, port } => format!("{element_id:?}/{port:?}"),
            Endpoint::Free { point } => format!("{point:?}"),
        };
        let mut fingerprint = format!("{:?};", page.size);
        for element in &page.elements {
            match element {
                Element::Shape(shape) => {
                    fingerprint.push_str(&format!(
                        "[{:?}|{:?}|{:?}|{:.0},{:.0},{:.0},{:.0}]",
                        shape.shape,
                        shape.text.as_ref().map(|text| text.content.as_str()),
                        shape.style.fill,
                        shape.base.x,
                        shape.base.y,
                        shape.base.width,
                        shape.base.height
                    ));
                }
                Element::Text(text) => fingerprint.push_str(&format!("[T|{}]", text.text.content)),
                Element::Image(image) => fingerprint.push_str(&format!("[I|{}]", image.asset_id)),
                Element::Connector(connector) => {
                    // 端点换成它在页面里的序号：id 每次生成都是新的，不能进指纹
                    let index_of = |id: &str| {
                        page.elements
                            .iter()
                            .position(|element| element.base().id == id)
                    };
                    let (
                        Endpoint::Port { element_id: a, .. },
                        Endpoint::Port { element_id: b, .. },
                    ) = (&connector.start, &connector.end)
                    else {
                        panic!("{} 的连接线应钉在端口上", template.id);
                    };
                    fingerprint.push_str(&format!(
                        "[C|{:?}|{:?}|{}|{:?}|{}]",
                        connector.connector,
                        index_of(a),
                        describe_endpoint(&connector.start),
                        index_of(b),
                        describe_endpoint(&connector.end)
                    ));
                }
            }
        }
        if let Some(other) = seen.insert(fingerprint, template.id) {
            panic!("{} 与 {} 的内容完全一样", template.id, other);
        }
    }
}

// ---------------------------------------------------------------------------
// 缩略图与渲染
// ---------------------------------------------------------------------------

#[test]
fn thumbnails_are_svg_fragments_with_paths_and_text() {
    let catalog = catalog(&FakeMeasurer);
    let mut checked = 0;
    for category in &catalog.categories {
        for sub in &category.subcategories {
            for template in &sub.templates {
                let page = page_of(&template.id);
                assert_eq!(
                    (template.width, template.height),
                    (page.size.width, page.size.height)
                );
                assert!(!template.thumbnail.trim().is_empty(), "{}", template.id);
                let thumb = &template.thumbnail;
                assert!(
                    !thumb.contains("<svg"),
                    "{} 的缩略图不应带外层 <svg>",
                    template.id
                );
                assert!(thumb.contains("<path"), "{} 的缩略图应有路径", template.id);
                assert!(
                    thumb.contains("<text"),
                    "{} 的缩略图应保留文字行",
                    template.id
                );
                // 片段要能反复嵌进同一个页面：不带会撞名的滤镜 id
                assert!(
                    !thumb.contains("<defs"),
                    "{} 的缩略图不该带阴影滤镜",
                    template.id
                );
                checked += 1;
            }
        }
    }
    assert!(checked >= 30);
}

#[test]
fn renderer_handles_every_template_without_panicking() {
    let system = SystemFonts::new();
    for measurer in [
        &FakeMeasurer as &dyn TextMeasurer,
        &system as &dyn TextMeasurer,
    ] {
        let catalog = build_catalog(measurer);
        for category in &catalog.categories {
            for sub in &category.subcategories {
                for template in &sub.templates {
                    let page = page_of(&template.id);
                    assert!(!template.thumbnail.is_empty());
                    let items = crate::engine::render::render_page(
                        &page,
                        measurer,
                        &crate::engine::placeholders::TextEnv::bare(),
                    );
                    assert_eq!(items.len(), page.elements.len());
                    let full = crate::engine::render::page_to_svg(&page, measurer);
                    assert!(
                        full.starts_with("<svg xmlns=\"http://www.w3.org/2000/svg\""),
                        "{}",
                        template.id
                    );
                    assert!(full.ends_with("</svg>"));
                    assert!(
                        full.contains(&template.thumbnail),
                        "整页 SVG 应包着同一个片段"
                    );
                }
            }
        }
    }
}

/// 开发用：把全部模板的缩略图写成 SVG，方便转成图片肉眼检查版面。
/// `EDRAW_TEMPLATE_DUMP=<目录> cargo test --lib templates::tests::dump`；不设环境变量时只空跑。
#[test]
fn dump_thumbnails_for_manual_review() {
    let Ok(dir) = std::env::var("EDRAW_TEMPLATE_DUMP") else {
        return;
    };
    std::fs::create_dir_all(&dir).expect("建导出目录");
    let catalog = build_catalog(&SystemFonts::new());
    let mut index = String::from("<!doctype html><meta charset=\"utf-8\"><style>body{margin:0;background:#ecebf1;font:12px sans-serif}div{display:inline-block;margin:8px}svg{width:421px;height:298px;background:#fff;border:1px solid #ccc}p{text-align:center;margin:2px}</style>");
    for category in &catalog.categories {
        for sub in &category.subcategories {
            for template in &sub.templates {
                let path = std::path::Path::new(&dir).join(format!("{}.svg", template.id));
                let content = format!(
                    "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {} {}\">{}</svg>",
                    template.width, template.height, template.thumbnail
                );
                std::fs::write(&path, content).expect("写 SVG");
                index.push_str(&format!(
                    "<div><svg viewBox=\"0 0 {} {}\" preserveAspectRatio=\"xMidYMid meet\">{}</svg><p>{}</p></div>",
                    template.width, template.height, template.thumbnail, template.id
                ));
            }
        }
    }
    std::fs::write(std::path::Path::new(&dir).join("index.html"), index).expect("写索引");
}

// ---------------------------------------------------------------------------
// 搭出来的图靠不靠得住
// ---------------------------------------------------------------------------

#[test]
fn template_content_fits_inside_the_page() {
    for template in TEMPLATES {
        let page = page_of(template.id);
        let content = ops::content_bounds(&page).expect("模板应有内容");
        assert!(
            content.min_x >= 0.0 && content.min_y >= 0.0,
            "{} 的内容伸到页面外（左上）：{:?}",
            template.id,
            content
        );
        assert!(
            content.max_x <= page.size.width && content.max_y <= page.size.height,
            "{} 的内容伸到页面外（右下）：{:?}，页面 {:?}",
            template.id,
            content,
            page.size
        );
    }
}

#[test]
fn nodes_do_not_overlap_each_other() {
    for template in TEMPLATES {
        let page = page_of(template.id);
        let nodes: Vec<&Element> = page
            .elements
            .iter()
            .filter(|element| !matches!(element, Element::Connector(_)))
            .collect();
        for (index, a) in nodes.iter().enumerate() {
            for b in &nodes[index + 1..] {
                let (box_a, box_b) = (bbox(a), bbox(b));
                // 标注圈（覆盖范围这类）与线条本来就压在别的节点上
                if is_annotation(a) || is_annotation(b) || is_stroke(a) || is_stroke(b) {
                    continue;
                }
                // 一个把另一个整个装在里面：是泳道 / 分区 / 底板与它的内容，不算重叠
                let nests = box_a.contains(box_b) || box_b.contains(box_a);
                if nests {
                    continue;
                }
                // 共用一条边不算重叠（表格格子、相邻的泳道）：收进去半个点再比
                let inner = Bounds::from_rect(
                    box_a.min_x + 0.5,
                    box_a.min_y + 0.5,
                    box_a.width() - 1.0,
                    box_a.height() - 1.0,
                );
                let overlap = inner.intersects(box_b);
                assert!(
                    !overlap,
                    "{} 里两个节点叠在一起：{:?} 与 {:?}",
                    template.id, box_a, box_b
                );
            }
        }
    }
}

#[test]
fn connectors_do_not_run_through_unrelated_nodes() {
    for template in TEMPLATES {
        let page = page_of(template.id);
        // 只有「叶子」节点算障碍：泳道、分区这类底板里的线本来就该穿过去
        let obstacles: Vec<(&Element, Bounds)> = page
            .elements
            .iter()
            .filter(|element| {
                !matches!(element, Element::Connector(_))
                    && !is_backdrop(element, &page)
                    && !is_annotation(element)
                    && !is_stroke(element)
            })
            .map(|element| (element, bbox(element)))
            .collect();
        for element in &page.elements {
            let Element::Connector(connector) = element else {
                continue;
            };
            let attached: Vec<&str> = [&connector.start, &connector.end]
                .iter()
                .filter_map(|endpoint| match endpoint {
                    Endpoint::Port { element_id, .. } => Some(element_id.as_str()),
                    Endpoint::Free { .. } => None,
                })
                .collect();
            let route = route_of(&page, connector);
            let points = routing::flatten(&route, 24);
            for (other, box_) in &obstacles {
                if attached.contains(&other.base().id.as_str()) {
                    continue;
                }
                // 两端落在同一个底板里时，连线可以进到别的节点所在的框——只查真正的节点
                let shrunk = Bounds::from_rect(
                    box_.min_x + 1.5,
                    box_.min_y + 1.5,
                    box_.width() - 3.0,
                    box_.height() - 3.0,
                );
                for segment in points.windows(2) {
                    assert!(
                        !segment_hits_rect(segment[0], segment[1], shrunk),
                        "{} 的连接线穿过了节点「{}」",
                        template.id,
                        text_of(other)
                    );
                }
            }
        }
    }
}

fn text_of(element: &Element) -> String {
    match element {
        Element::Shape(shape) => shape
            .text
            .as_ref()
            .map(|text| text.content.clone())
            .unwrap_or_default(),
        Element::Text(text) => text.text.content.clone(),
        Element::Connector(connector) => connector
            .text
            .as_ref()
            .map(|text| text.content.clone())
            .unwrap_or_default(),
        Element::Image(_) => String::new(),
    }
}

/// 线段与矩形（轴对齐）有没有交点：Liang–Barsky 裁剪。
fn segment_hits_rect(a: Point, b: Point, rect: Bounds) -> bool {
    let (dx, dy) = (b.x - a.x, b.y - a.y);
    let mut t0 = 0.0f64;
    let mut t1 = 1.0f64;
    for (p, q) in [
        (-dx, a.x - rect.min_x),
        (dx, rect.max_x - a.x),
        (-dy, a.y - rect.min_y),
        (dy, rect.max_y - a.y),
    ] {
        if p == 0.0 {
            if q < 0.0 {
                return false;
            }
        } else {
            let r = q / p;
            if p < 0.0 {
                if r > t1 {
                    return false;
                }
                t0 = t0.max(r);
            } else {
                if r < t0 {
                    return false;
                }
                t1 = t1.min(r);
            }
        }
    }
    t0 <= t1
}

#[test]
fn text_stays_inside_its_shape() {
    // 假度量（确定性）与真系统字体各查一遍：换台机器字体变了，文字也不该溢出
    let system = SystemFonts::new();
    for measurer in [
        &FakeMeasurer as &dyn TextMeasurer,
        &system as &dyn TextMeasurer,
    ] {
        for template in TEMPLATES {
            let page = page_of(template.id);
            for item in crate::engine::render::render_page(
                &page,
                measurer,
                &crate::engine::placeholders::TextEnv::bare(),
            ) {
                if matches!(item.kind, RenderItemKind::Connector | RenderItemKind::Text) {
                    continue;
                }
                for line in &item.text {
                    assert!(
                        line.x >= -0.5 && line.x + line.width <= item.width + 0.5,
                        "{} 的「{}」这一行横向溢出图形（{} + {} > {}）",
                        template.id,
                        line.content,
                        line.x,
                        line.width,
                        item.width
                    );
                    let half = 6.0;
                    assert!(
                        line.y - half >= -0.5 && line.y + half <= item.height + 0.5,
                        "{} 的「{}」这一行纵向溢出图形（中心 {}，高 {}）",
                        template.id,
                        line.content,
                        line.y,
                        item.height
                    );
                    // 不该有只剩一个标点的孤行
                    let lone_punctuation = line.content.trim().chars().count() == 1
                        && line
                            .content
                            .trim()
                            .chars()
                            .all(|c| "？?!！。，,：:；;、".contains(c));
                    assert!(
                        !lone_punctuation,
                        "{} 的「{}」折行后剩一个标点",
                        template.id, line.content
                    );
                }
            }
        }
    }
}

#[test]
fn templates_only_use_builtin_symbols() {
    for template in TEMPLATES {
        let page = page_of(template.id);
        for element in &page.elements {
            let Element::Shape(shape) = element else {
                continue;
            };
            assert!(
                shape.stencil.is_none(),
                "{} 用了符号包符号 {}",
                template.id,
                shape.stencil.as_deref().unwrap_or_default()
            );
            // 尺寸取符号表的默认尺寸（或它的等比缩放 / 明确指定）：不许是 0 或负数
            assert!(
                shape.base.width > 0.0 && shape.base.height > 0.0,
                "{}",
                template.id
            );
        }
    }
}
