//! 本地任务一次只保留一个候选结果。生成线程只持有输入和独立的结果槽。
mod client;
use crate::{
    commands::{active_page, arrange, doc, image, mermaid, style},
    engine::{
        dto::{AppSettings, ClipboardImportRequest, NewDocRequest, SceneDto, TextCommitRequest},
        layers,
        model::{new_id, Element, Endpoint, Page},
        protection::ProtectionAspect,
    },
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

use crate::engine::mermaid as engine_mermaid;
use ts_rs::TS;

#[derive(Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AiConfig.ts")]
pub struct AiConfig {
    pub url: String,
    pub model: String,
    pub timeout: u32,
    pub image_url: String,
    pub image_model: String,
    pub edit_model: String,
    pub vision_model: String,
}
impl Default for AiConfig {
    fn default() -> Self {
        Self {
            url: "http://127.0.0.1:11434".into(),
            timeout: 90,
            model: String::new(),
            image_url: "http://127.0.0.1:7860".into(),
            image_model: String::new(),
            edit_model: String::new(),
            vision_model: String::new(),
        }
    }
}
#[derive(Clone, Copy, Serialize, Deserialize, TS, PartialEq)]
#[serde(rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/AiTask.ts")]
pub enum AiTask {
    Probe,
    Agent,
    /// 按选区局部改图：只发改成代码图的选中子图（带稳定编号），结果合回原图保留位置与样式。
    EditSelection,
    Diagram,
    Generate,
    Analyze,
    Help,
    Cutout,
    Erase,
    Enhance,
    Rewrite,
    Ocr,
}
impl AiTask {
    fn picture(self) -> bool {
        matches!(
            self,
            Self::Generate | Self::Cutout | Self::Erase | Self::Enhance
        )
    }
    fn diagram(self) -> bool {
        matches!(self, Self::Diagram | Self::Agent | Self::EditSelection)
    }
}
/// 应用到文档时那张代码图的快照：Mermaid 原文与它在页面上的所有者元素 id（图重生成后所有者会变）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AiSnapshot.ts")]
pub struct AiSnapshot {
    pub code: String,
    pub owner: String,
}

#[derive(Clone, Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AiExchange.ts")]
pub struct AiExchange {
    task: AiTask,
    prompt: String,
    answer: String,
    /// 图示应用到哪一份文档（文档 id）；只在真的落到文档上之后才有。旧记录没有这个字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    doc: Option<String>,
    /// 应用时图里的节点文字（去重）。下次在同一份文档里让 Agent 改图时，用它算出「用户后来删掉的
    /// 节点」——上次有、现在页面上没有了的文字——提醒模型别补回来。旧记录没有这个字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    labels: Option<Vec<String>>,
    /// 当时应用的 Mermaid 与图的所有者：历史卡片套用 / 对比 / 高亮改动用。旧记录没有这个字段。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    snapshot: Option<AiSnapshot>,
}
#[derive(Deserialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/AiRequest.ts")]
pub enum AiRequest {
    Preferences,
    Configure {
        config: AiConfig,
        key: Option<String>,
    },
    History,
    Clear,
    Start {
        task: AiTask,
        prompt: String,
        attachment: Option<String>,
        size: Option<String>,
        home: bool,
    },
    Poll {
        id: String,
    },
    Stop {
        id: String,
    },
    Apply {
        id: String,
        new_document: bool,
        zoom: f64,
        #[serde(default)]
        #[ts(optional)]
        corrected_text: Option<String>,
    },
    /// 套用历史卡片里的一个版本（按快照原地更新图，所有者不在了就插一张新图；同时重置墓碑）。
    ApplyVersion {
        entry: AiExchange,
        zoom: f64,
    },
}
#[derive(Serialize, TS)]
#[serde(tag = "kind", rename_all = "snake_case")]
#[ts(export, export_to = "../../src/lib/types/bindings/AiReply.ts")]
pub enum AiReply {
    Preferences {
        config: AiConfig,
        has_key: bool,
    },
    History {
        entries: Vec<AiExchange>,
    },
    Pending {
        id: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        partial: Option<String>,
        /// 流式文字画出来的实时预览（试解析出来的那部分；还画不出东西就不带）。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        preview: Option<Box<crate::engine::dto::PagePreview>>,
    },
    Failed {
        reason: String,
    },
    Ready {
        id: String,
        answer: String,
        original: String,
        diagram: Option<Box<mermaid::MermaidParseResult>>,
        /// 图示代码整理时自动修过的地方（每条一句话）。没有修过就不带。
        #[serde(default, skip_serializing_if = "Option::is_none")]
        #[ts(optional)]
        fixes: Option<Vec<String>>,
    },
    Stopped,
    Applied {
        scene: Box<SceneDto>,
    },
}
#[derive(Default)]
pub struct LocalAi {
    key: String,
    job: Option<Job>,
}
struct Snapshot {
    doc: String,
    page: Page,
    selection: Vec<String>,
}
struct Job {
    id: String,
    task: AiTask,
    prompt: String,
    snapshot: Option<Snapshot>,
    original: String,
    settings: AppSettings,
    /// 发出去的那份请求：回修时沿用同一个模型、同一份系统提示。
    input: client::Input,
    /// 回修过几次（把解析器报的问题交回模型再要一版）。
    attempt: u8,
    /// 各轮整理时修过的地方，结果出来时一起给界面。
    fixes: Vec<String>,
    /// Agent 的选区落在一张 Mermaid 画出来的图里：那张图的原文所在的元素，结果原位重生成。
    replace: Option<String>,
    /// 按选区局部改图的计划（稳定编号与旧元素 id 的对应）。
    edit: Option<engine_mermaid::EditPlan>,
    preview: Arc<std::sync::Mutex<String>>,
    result: Arc<OnceLock<Result<String, &'static str>>>,
    worker: tauri::async_runtime::JoinHandle<()>,
    recorded: bool,
    /// 记进 `ai_history` 的那一行（应用之后把文档与节点文字补写进去）。
    recorded_id: Option<i64>,
    /// 增量预览：上次试解析时的字数与之后的轮询次数（节流用），以及上次画出来的预览。
    preview_chars: usize,
    preview_polls: u32,
    preview_page: Option<Box<crate::engine::dto::PagePreview>>,
}
impl Drop for Job {
    fn drop(&mut self) {
        self.worker.abort();
    }
}
fn fail(reason: &str) -> AiReply {
    AiReply::Failed {
        reason: reason.into(),
    }
}
fn config(state: &EngineState) -> AppResult<AiConfig> {
    Ok(state
        .db
        .ai_preferences()?
        .and_then(|v| serde_json::from_str(&v).ok())
        .unwrap_or_default())
}
fn text_of(el: &Element) -> &str {
    match el {
        Element::Shape(s) => s.text.as_ref(),
        Element::Connector(c) => c.text.as_ref(),
        Element::Text(t) => Some(&t.text),
        Element::Image(_) => None,
    }
    .map(|t| t.content.as_str())
    .unwrap_or("")
}
fn snapshot(state: &EngineState) -> Option<Snapshot> {
    let editor = state.editor.as_ref()?;
    Some(Snapshot {
        doc: editor.doc.id.clone(),
        page: active_page(editor).ok()?.clone(),
        selection: editor.selection.clone(),
    })
}
/// 回修的次数上限：把问题交回模型改一次；再不行就把问题给用户看。
const MAX_REPAIRS: u8 = 1;
/// 问题太多、或代码太长就不回修：提示装不下，模型也改不过来。
fn repairable(issues: usize, code_bytes: usize) -> bool {
    issues <= 20 && code_bytes <= 32_000
}

/// 回修的提示：把解析器报出的问题逐条列出，要一版改好的完整代码。
fn repair_prompt(code: &str, issues: &[engine_mermaid::MermaidIssue]) -> String {
    let mut out = String::from("The Mermaid code below could not be drawn in this editor:\n");
    for issue in issues.iter().take(20) {
        out.push_str(&format!("- line {}: {}\n", issue.line, issue.message));
    }
    out.push_str(
        "\nFix every problem above and return the complete corrected Mermaid code only, without fences or explanation.\n\nCode:\n",
    );
    out.push_str(code);
    out
}

/// 画布上下文里最多列几个节点 / 连线、整段最多多少字。
const CONTEXT_NODES: usize = 150;
const CONTEXT_EDGES: usize = 200;
const CONTEXT_CHARS: usize = 12_000;

/// 画布上下文：当前页上的节点（编成 N1、N2 …，带形状名与文字）与它们之间的连线，给 Agent 当参考。
/// 空页面不给；藏着的层里的不算；多了截断。
fn page_context(page: &Page) -> Option<String> {
    let visible = |e: &&Element| !layers::is_hidden(page, e);
    let mut alias: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut nodes = Vec::new();
    for e in page.elements.iter().filter(visible) {
        if matches!(e, Element::Connector(_)) || nodes.len() >= CONTEXT_NODES {
            continue;
        }
        alias.insert(e.base().id.as_str(), nodes.len() + 1);
        nodes.push(format!(
            "N{} {} \"{}\"",
            nodes.len() + 1,
            kind_of(e),
            brief(text_of(e), 40)
        ));
    }
    if nodes.is_empty() {
        return None;
    }
    let end = |end: &Endpoint| match end {
        Endpoint::Port { element_id, .. } => alias.get(element_id.as_str()).copied(),
        _ => None,
    };
    let mut edges = Vec::new();
    for c in page.elements.iter().filter_map(|e| match e {
        Element::Connector(c) if visible(&e) => Some(c),
        _ => None,
    }) {
        if edges.len() >= CONTEXT_EDGES {
            break;
        }
        let (Some(a), Some(b)) = (end(&c.start), end(&c.end)) else {
            continue;
        };
        edges.push(format!(
            "N{a}->N{b} \"{}\"",
            brief(c.text.as_ref().map_or("", |t| t.content.as_str()), 30)
        ));
    }
    let mut out = format!(
        "Nodes [id shape \"label\"]: {}\nEdges: {}",
        nodes.join("; "),
        if edges.is_empty() {
            "none".to_string()
        } else {
            edges.join("; ")
        }
    );
    if out.chars().count() > CONTEXT_CHARS {
        let cut = out
            .char_indices()
            .nth(CONTEXT_CHARS)
            .map_or(CONTEXT_CHARS, |(at, _)| at);
        out.truncate(cut);
        out.push('…');
    }
    Some(out)
}

/// 文字截短：换行、引号换成空格与单引号，免得把上下文的格式搅乱。
fn brief(text: &str, chars: usize) -> String {
    text.chars()
        .take(chars)
        .collect::<String>()
        .replace(['\n', '\r', '"'], " ")
        .trim()
        .to_string()
}

/// 元素的「名字」给模型看：形状给形状标识（挂了符号包符号的给 `包/符号`），文字框是 text，图片是 image。
fn kind_of(element: &Element) -> String {
    match element {
        Element::Shape(shape) => shape
            .stencil
            .clone()
            .unwrap_or_else(|| shape.shape.id().to_string()),
        Element::Text(_) => "text".into(),
        Element::Image(_) => "image".into(),
        Element::Connector(_) => "connector".into(),
    }
}

/// 墓碑清单最多列这么多条、整段最多这么多字；一条节点文字最多列这么多字（换行、引号换成空格）。
const TOMBSTONES: usize = 60;
const TOMBSTONE_CHARS: usize = 2000;
const TOMBSTONE_LABEL_CHARS: usize = 60;

/// 上一次把图示应用到这份文档之后，用户从页面上删掉的节点文字：这份文档最近一条应用记录的
/// `labels`，减去当前页上还在的文字。每条先截短再过 `brief`；一条放不下就跳过它，后面的照列。
fn deleted_labels(state: &EngineState, doc: &str, page: &Page) -> AppResult<Vec<String>> {
    let Some(labels) = state
        .db
        .latest_tagged_ai_exchange(doc)?
        .and_then(|row| serde_json::from_str::<AiExchange>(&row).ok())
        .and_then(|entry| entry.labels)
    else {
        return Ok(Vec::new());
    };
    // 「还在的文字」看整份文档、连藏着的层一起看：图在别的页上、或节点被收进隐藏层，都不算删掉
    fn texts_of<'a>(
        pages: impl Iterator<Item = &'a Page>,
        present: &mut std::collections::HashSet<&'a str>,
    ) {
        for element in pages.flat_map(|page| &page.elements) {
            let text = text_of(element).trim();
            if !text.is_empty() {
                present.insert(text);
            }
        }
    }
    let mut present: std::collections::HashSet<&str> = std::collections::HashSet::new();
    match state.editor.as_ref().filter(|editor| editor.doc.id == doc) {
        Some(editor) => texts_of(editor.doc.pages.iter(), &mut present),
        None => texts_of(std::iter::once(page), &mut present),
    }
    let mut out: Vec<String> = Vec::new();
    let mut used = 0usize;
    for label in labels {
        let full = label.trim();
        if full.is_empty() || present.contains(full) {
            continue;
        }
        let shown = brief(full, TOMBSTONE_LABEL_CHARS);
        if shown.is_empty() || out.contains(&shown) {
            continue;
        }
        let cost = shown.chars().count() + 2;
        if used + cost > TOMBSTONE_CHARS {
            continue;
        }
        used += cost;
        out.push(shown);
        if out.len() >= TOMBSTONES {
            break;
        }
    }
    Ok(out)
}

/// 墓碑提示：删掉的节点别补回来（没有删掉的就不提）。
fn tombstone_note(state: &EngineState, doc: &str, page: &Page) -> AppResult<String> {
    let deleted = deleted_labels(state, doc, page)?;
    Ok(if deleted.is_empty() {
        String::new()
    } else {
        format!(
            "\n\nThe user deleted these nodes from the canvas after the previous result. Do not bring any of them back unless the request asks for it: {}",
            deleted.join(", ")
        )
    })
}

/// 一张代码图（按所有者认出全部成员）里的节点文字，去重、保序。
fn labels_for_owner(page: &Page, owner: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for element in page.elements.iter().filter(|element| {
        element
            .base()
            .mermaid
            .as_ref()
            .is_some_and(|member| member.owner == owner)
    }) {
        if matches!(element, Element::Connector(_)) {
            continue;
        }
        let text = text_of(element).trim();
        if !text.is_empty() && !out.iter().any(|known| known == text) {
            out.push(text.to_string());
        }
    }
    out
}

/// 当前页上源码正好是 `code` 的那张图：返回（所有者 id，存着的源码）。只认唯一命中——页上有两张
/// 同码的图（复制过）就分不清是哪张，当作没有。
fn diagram_with_code(page: &Page, code: &str) -> Option<(String, String)> {
    let mut hits = page.elements.iter().filter(|element| {
        element
            .base()
            .mermaid
            .as_ref()
            .is_some_and(|member| member.code.as_deref() == Some(code))
    });
    let source = hits.next()?.base().mermaid.as_ref()?;
    let stored = source.code.clone()?;
    (hits.next().is_none()).then(|| (source.owner.clone(), stored))
}

/// 场景快照的选区里的那张代码图：插新图 / 原位重生成之后 `editor.selection` 就是它的全部成员，
/// 其中的所有者（`mermaid.owner` 是自己的 id）存着源码。返回（所有者 id，存着的源码）；选区里
/// 没有所有者、或不止一个（选区跨了几张图）就不认。
fn owner_in_selection(page: &Page, scene: &SceneDto) -> Option<(String, String)> {
    let ids = &scene.selection.as_ref()?.ids;
    let mut owners = page.elements.iter().filter(|element| {
        let Some(member) = element.base().mermaid.as_ref() else {
            return false;
        };
        member.owner == element.base().id && ids.contains(&member.owner)
    });
    let source = owners.next()?.base().mermaid.as_ref()?;
    let stored = source.code.clone()?;
    (owners.next().is_none()).then(|| (source.owner.clone(), stored))
}

fn valid(state: &EngineState, source: &Snapshot) -> bool {
    state.editor.as_ref().is_some_and(|e| {
        e.gesture.is_none()
            && e.doc.id == source.doc
            && e.selection == source.selection
            && active_page(e).is_ok_and(|p| *p == source.page)
    })
}
fn start(
    state: &mut EngineState,
    task: AiTask,
    prompt: String,
    mut attachment: Option<String>,
    size: Option<String>,
    home: bool,
) -> AppResult<AiReply> {
    use AiTask::*;
    let config = config(state)?;
    if prompt.len() > 16000 || attachment.as_ref().is_some_and(|s| s.len() > 28_000_000) {
        return Ok(fail("size"));
    }
    let from_text = task == Generate && attachment.is_none();
    if from_text && config.image_model.trim().is_empty()
        || task.picture() && !from_text && config.edit_model.trim().is_empty()
    {
        return Ok(fail("model"));
    }
    let size = size.unwrap_or_else(|| "1024x1024".into());
    if !matches!(size.as_str(), "1024x1536" | "1536x1024")
        && ![1024, 1536, 2048].into_iter().any(|long| {
            [long, long * 3 / 4, long * 9 / 16]
                .into_iter()
                .any(|short| size == format!("{long}x{short}") || size == format!("{short}x{long}"))
        })
    {
        return Ok(fail("size"));
    }
    if let Some(url) = &attachment {
        if !matches!(task, Agent | Diagram | Generate | Ocr | Analyze)
            || crate::engine::image::parse_data_url(url).is_err()
        {
            return Ok(fail("image"));
        }
    }
    let source = if home || matches!(task, Probe | Help) {
        None
    } else {
        snapshot(state)
    };
    let mut original = String::new();
    let mut message = prompt.clone();
    if matches!(task, Cutout | Erase | Enhance | Rewrite | Ocr) && attachment.is_none() {
        let Some(s) = &source else {
            return Ok(fail("selection"));
        };
        let Some(el) = s
            .page
            .elements
            .iter()
            .find(|el| s.selection.len() == 1 && s.selection[0] == el.base().id)
        else {
            return Ok(fail("selection"));
        };
        if layers::is_hidden(&s.page, el) || layers::is_locked(&s.page, el) {
            return Ok(fail("selection"));
        }
        if task == Rewrite {
            if el.base().protects(ProtectionAspect::Text) || text_of(el).trim().is_empty() {
                return Ok(fail("selection"));
            }
            original = text_of(el).to_string();
            message.push_str(&format!("\nOriginal:\n{original}"));
        } else {
            let Element::Image(image) = el else {
                return Ok(fail("image"));
            };
            let Some(asset) = state.db.load_asset(&image.asset_id)? else {
                return Ok(fail("image"));
            };
            attachment = Some(crate::engine::image::to_data_url(&asset.mime, &asset.data));
        }
    }
    if task == Analyze && attachment.is_none() {
        let Some(s) = &source else {
            return Ok(fail("selection"));
        };
        let labels: Vec<_> = s
            .page
            .elements
            .iter()
            .filter(|e| {
                !layers::is_hidden(&s.page, e)
                    && (s.selection.is_empty() || s.selection.contains(&e.base().id))
            })
            .take(300)
            .map(|e| {
                let b = e.base();
                let kind = match e {
                    Element::Shape(_) => "shape",
                    Element::Text(_) => "text",
                    Element::Image(_) => "image",
                    Element::Connector(_) => "connector",
                };
                serde_json::json!([
                    kind,
                    b.x,
                    b.y,
                    text_of(e).chars().take(300).collect::<String>()
                ])
            })
            .collect();
        message.push_str(&format!(
            "\nDiagram [kind,x,y,label]: {}",
            serde_json::to_string(&labels)?
        ));
    }
    // Agent 带上画布上下文：选区落在一张 Mermaid 画出来的图里就把原文交给模型（结果原位重生成），
    // 否则把页面上现有的节点与连线列给它当参考。两条路都带上「上次应用之后被删掉的节点」——原位
    // 重生成用的是存着的原文，删掉的节点还在原文里，不说一声就补回来了
    // 这一段是画布上下文，跟在用户原话后面；服务说上下文太长时客户端会去掉它只留原话重发一次
    let mut canvas = String::new();
    let mut replace = None;
    let mut edit = None;
    if task == EditSelection {
        let Some(s) = &source else {
            return Ok(fail("selection"));
        };
        let verdict = engine_mermaid::local_edit(&s.page, &s.selection);
        let Some((plan, code)) = engine_mermaid::edit_subgraph(&s.page, &s.selection) else {
            return Ok(fail(if verdict == engine_mermaid::LocalEdit::Unsupported {
                "unsupported"
            } else {
                "selection"
            }));
        };
        canvas.push_str("\n\nSelected subgraph (Mermaid), the part to change:\n");
        canvas.push_str(&code);
        canvas.push_str(
            "\n\nKeep the stable node ids (n1, n2, ...) for nodes that remain, use new unique ids for added nodes, omit removed nodes. Return only the complete replacement Mermaid flowchart subgraph, without fences or explanation.",
        );
        canvas.push_str(&tombstone_note(state, &s.doc, &s.page)?);
        edit = Some(plan);
    } else if task == Agent {
        if let Some(s) = &source {
            let selected: Vec<&Element> = s
                .page
                .elements
                .iter()
                .filter(|e| s.selection.contains(&e.base().id))
                .collect();
            match engine_mermaid::selected_source(&s.page, &selected)
                .filter(|(_, code)| code.len() <= 20_000)
            {
                Some((owner, code)) => {
                    replace = Some(owner);
                    canvas.push_str("\n\nCurrent diagram source (Mermaid), the thing to change:\n");
                    canvas.push_str(&code);
                }
                None => {
                    if let Some(context) = page_context(&s.page) {
                        canvas.push_str("\n\nExisting page on the canvas, for reference:\n");
                        canvas.push_str(&context);
                    }
                }
            }
            canvas.push_str(&tombstone_note(state, &s.doc, &s.page)?);
        }
    }
    if message.len() + canvas.len() > 90000 {
        return Ok(fail("size"));
    }
    let input = client::Input {
        config,
        key: state.ai.key.clone(),
        task,
        prompt: message,
        context: (!canvas.is_empty()).then_some(canvas),
        essential: replace.is_some() || task == EditSelection,
        attachment,
        size,
    };
    let id = new_id();
    let stored = input.clone();
    let result = Arc::new(OnceLock::new());
    let destination = result.clone();
    let preview = Arc::new(std::sync::Mutex::new(String::new()));
    let draft = preview.clone();
    let worker = tauri::async_runtime::spawn(async move {
        let _ = destination.set(client::run(input, &draft).await);
    });
    state.ai.job = Some(Job {
        id: id.clone(),
        task,
        prompt,
        snapshot: source,
        original,
        settings: state.settings.clone(),
        input: stored,
        attempt: 0,
        fixes: Vec::new(),
        replace,
        edit,
        result,
        preview,
        worker,
        recorded: false,
        recorded_id: None,
        preview_chars: 0,
        preview_polls: 0,
        preview_page: None,
    });
    Ok(AiReply::Pending {
        id,
        partial: None,
        preview: None,
    })
}

/// 增量预览的节流：流式文字比上次试解析时多了这么多字、或者轮询了这么多次，才再试一次。
const PREVIEW_DELTA: usize = 40;
const PREVIEW_POLLS: u32 = 4;
/// 流式文字超过这个量级（行数或画出来的元素数）就不试了：预览的解析不该比正式的还重。
const PREVIEW_LIMIT: usize = 300;

/// 把流式文字试解析成预览：先整理，再解析；有问题就只取第一个问题之前的那些行再试一次。
/// 什么都画不出来（还没有图类型声明、第一行就有问题、太长）就返回 `None`，不报错。
fn preview_of_partial(
    state: &EngineState,
    partial: &str,
) -> Option<crate::engine::dto::PagePreview> {
    if partial.lines().count() > PREVIEW_LIMIT {
        return None;
    }
    let code = engine_mermaid::tidy(partial).code;
    let style = engine_mermaid::MermaidStyle::from_settings(&state.settings);
    let mut diagram = engine_mermaid::build(&code, &state.fonts, &style);
    if let Some(issue) = diagram.issues.first() {
        // 断在半句上：只画第一个问题之前的行
        let line = issue.line.max(1) as usize;
        let head: String = code
            .lines()
            .take(line.saturating_sub(1))
            .collect::<Vec<_>>()
            .join("\n");
        if head.is_empty() {
            return None;
        }
        diagram = engine_mermaid::build(&head, &state.fonts, &style);
        if !diagram.issues.is_empty() {
            return None;
        }
    }
    if diagram.elements.is_empty() || diagram.elements.len() > PREVIEW_LIMIT {
        return None;
    }
    Some(mermaid::preview_of(
        state,
        &diagram.elements,
        diagram.width,
        diagram.height,
    ))
}
fn poll(state: &mut EngineState, id: String) -> AppResult<AiReply> {
    let (task, original, recorded, attempt, mut fixes, settings, input, answer) = {
        let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) else {
            return Ok(AiReply::Stopped);
        };
        let Some(result) = job.result.get() else {
            let partial = job
                .preview
                .lock()
                .ok()
                .filter(|p| !p.is_empty())
                .map(|p| p.clone());
            // 节流：字数变化够了或轮询次数够了才重新试解析；其余时候沿用上次的预览
            let mut preview = job.preview_page.clone();
            let chars = partial.as_ref().map_or(0, |text| text.chars().count());
            job.preview_polls += 1;
            let due = partial.is_some()
                && (chars >= job.preview_chars + PREVIEW_DELTA
                    || job.preview_polls >= PREVIEW_POLLS);
            if due {
                job.preview_chars = chars;
                job.preview_polls = 0;
            }
            if due {
                let parsed = partial
                    .as_deref()
                    .and_then(|text| preview_of_partial(state, text));
                preview = parsed.map(Box::new);
                if let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) {
                    job.preview_page = preview.clone();
                }
            }
            return Ok(AiReply::Pending {
                id,
                partial,
                preview,
            });
        };
        let answer = match result {
            Err(reason) => return Ok(fail(reason)),
            Ok(s) => s.clone(),
        };
        (
            job.task,
            job.original.clone(),
            job.recorded,
            job.attempt,
            std::mem::take(&mut job.fixes),
            job.settings.clone(),
            job.input.clone(),
            answer,
        )
    };
    if task.diagram() {
        if state.settings != settings {
            return Ok(fail("conflict"));
        }
        // 围栏、说明文字、指令、新式写法这些能确定修的先修好；修过什么随结果带给界面
        let tidied = engine_mermaid::tidy(&answer);
        let code = tidied.code;
        if code.lines().count() > 300 {
            return Ok(fail("response"));
        }
        let parsed = mermaid::handle_mermaid_parse(
            state,
            mermaid::MermaidParseRequest { code: code.clone() },
        )?;
        if !parsed.issues.is_empty()
            && attempt < MAX_REPAIRS
            && repairable(parsed.issues.len(), code.len())
        {
            // 回修：把问题交回模型再要一版。换一个新的结果槽，界面照旧轮询
            let fixes = fixes
                .iter()
                .chain(tidied.fixes.iter())
                .cloned()
                .collect::<Vec<_>>();
            let prompt = repair_prompt(&code, &parsed.issues);
            let input = client::Input {
                prompt,
                context: None,
                attachment: None,
                ..input
            };
            let result = Arc::new(OnceLock::new());
            let preview = Arc::new(std::sync::Mutex::new(String::new()));
            let destination = result.clone();
            let draft = preview.clone();
            let worker = tauri::async_runtime::spawn(async move {
                let _ = destination.set(client::run(input, &draft).await);
            });
            if let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) {
                job.attempt = attempt + 1;
                job.fixes = fixes;
                job.result = result;
                job.preview = preview;
                job.worker = worker;
                // 新回复从空缓冲区开始：上一版的预览与节流计数不能带过来
                job.preview_page = None;
                job.preview_chars = 0;
                job.preview_polls = 0;
            }
            return Ok(AiReply::Pending {
                id,
                partial: None,
                preview: None,
            });
        }
        fixes.extend(tidied.fixes);
        let fixes = (!fixes.is_empty()).then_some(fixes);
        let ok = parsed.issues.is_empty()
            && parsed
                .preview
                .as_ref()
                .is_some_and(|page| !page.items.is_empty() && page.items.len() <= 500);
        if !ok {
            state.ai.job = None;
            return Ok(AiReply::Ready {
                id,
                answer: code,
                original,
                diagram: Some(Box::new(mermaid::MermaidParseResult {
                    issues: parsed.issues,
                    preview: None,
                    missing_stencils: parsed.missing_stencils,
                })),
                fixes,
            });
        }
        if !recorded && task != AiTask::Probe {
            let recorded_id =
                state
                    .db
                    .record_ai_exchange(Some(&serde_json::to_string(&AiExchange {
                        task,
                        prompt: prompt_of(state, &id),
                        answer: code.clone(),
                        doc: None,
                        labels: None,
                        snapshot: None,
                    })?))?;
            if let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) {
                job.recorded = true;
                job.recorded_id = recorded_id;
            }
        }
        return Ok(AiReply::Ready {
            id,
            answer: code,
            original,
            diagram: Some(Box::new(parsed)),
            fixes,
        });
    }
    if !recorded && task != AiTask::Probe {
        let exchange = AiExchange {
            task,
            prompt: prompt_of(state, &id),
            answer: if task.picture() {
                String::new()
            } else {
                answer.clone()
            },
            doc: None,
            labels: None,
            snapshot: None,
        };
        let recorded_id = state
            .db
            .record_ai_exchange(Some(&serde_json::to_string(&exchange)?))?;
        if let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) {
            job.recorded = true;
            job.recorded_id = recorded_id;
        }
    }
    Ok(AiReply::Ready {
        id,
        answer,
        original,
        diagram: None,
        fixes: None,
    })
}

/// 这次任务用户的原话（记进历史用）。
fn prompt_of(state: &EngineState, id: &str) -> String {
    state
        .ai
        .job
        .as_ref()
        .filter(|j| j.id == id)
        .map(|j| j.prompt.clone())
        .unwrap_or_default()
}

fn checked_correction(task: AiTask, text: &str) -> Result<(), &'static str> {
    if task != AiTask::Ocr || text.trim().is_empty() {
        return Err("response");
    }
    if text.len() > 64_000 {
        return Err("size");
    }
    Ok(())
}

fn apply(
    state: &mut EngineState,
    id: String,
    new_document: bool,
    zoom: f64,
    corrected_text: Option<String>,
) -> AppResult<AiReply> {
    use AiTask::*;
    let Some(job) = state.ai.job.as_ref().filter(|j| j.id == id && j.recorded) else {
        return Ok(AiReply::Stopped);
    };
    let Some(Ok(answer)) = job.result.get() else {
        return Ok(AiReply::Stopped);
    };
    let task = job.task;
    let recorded_id = job.recorded_id;
    // 校订只替换本次识别的输出，候选任务、文档和选区仍由原请求决定。
    let answer = if let Some(text) = corrected_text {
        if let Err(reason) = checked_correction(task, &text) {
            return Ok(fail(reason));
        }
        text
    } else {
        answer.clone()
    };
    if matches!(task, Probe | Analyze | Help)
        || new_document && !(task.diagram() || matches!(task, Generate | Ocr))
    {
        return Ok(fail("selection"));
    }
    if state.settings != job.settings
        || !new_document && !job.snapshot.as_ref().is_some_and(|s| valid(state, s))
    {
        return Ok(fail("conflict"));
    }
    if !new_document
        && job
            .snapshot
            .as_ref()
            .is_some_and(|s| !layers::is_usable(&s.page, s.page.active_layer.as_deref()))
    {
        return Ok(fail("selection"));
    }
    let selected = job
        .snapshot
        .as_ref()
        .and_then(|s| s.selection.first())
        .cloned()
        .unwrap_or_default();
    let replace = job.replace.clone();
    let edit_plan = job.edit.clone();
    if task == EditSelection {
        if new_document {
            return Ok(fail("selection"));
        }
        let Some(plan) = edit_plan else {
            return Ok(fail("selection"));
        };
        let code = engine_mermaid::tidy(&answer).code;
        let (scene, owner, full_code) = match mermaid::apply_edit(state, &plan, &code, zoom) {
            Ok(result) => result,
            Err(_) => return Ok(fail("response")),
        };
        if let (Some(row), Some(editor)) = (recorded_id, state.editor.as_ref()) {
            let page = active_page(editor)?;
            let labels = labels_for_owner(page, &owner);
            let doc = editor.doc.id.clone();
            state.db.tag_ai_exchange(
                row,
                &doc,
                &labels,
                Some((full_code.as_str(), owner.as_str())),
            )?;
        }
        state.ai.job = None;
        return Ok(AiReply::Applied {
            scene: Box::new(scene),
        });
    }
    if new_document {
        doc::handle_doc_new(
            state,
            NewDocRequest {
                template: None,
                title: Some(job.prompt.chars().take(50).collect()),
            },
        )?;
    }
    let applied_answer = if task.diagram() {
        engine_mermaid::tidy(&answer).code
    } else {
        answer.clone()
    };
    let scene = match task {
        // Agent 的选区在一张 Mermaid 图里：结果原位重生成（手工改过的地方留着）；其余插成新图
        Diagram | Agent => mermaid::handle_mermaid_insert(
            state,
            mermaid::MermaidInsertRequest {
                replace: if new_document { None } else { replace },
                code: applied_answer.clone(),
                zoom,
                at: None,
            },
        )?,
        Rewrite => style::handle_text_commit(
            state,
            TextCommitRequest {
                id: selected,
                content: answer,
                zoom,
            },
        )?,
        Generate => {
            let size = active_page(
                state
                    .editor
                    .as_ref()
                    .ok_or_else(|| AppError::NotFound("document".into()))?,
            )?
            .size;
            image::handle_image_insert(
                state,
                image::InsertImageRequest {
                    target: None,
                    data_url: answer,
                    x: size.width / 2.,
                    y: size.height / 2.,
                    zoom,
                    within: None,
                    name: None,
                },
            )?
        }
        Ocr => arrange::handle_clipboard_import(
            state,
            ClipboardImportRequest {
                rich: None,
                target: None,
                json: None,
                text: Some(answer),
                within: None,
                zoom,
            },
        )?,
        _ => image::handle_image_replace(
            state,
            image::ImageReplaceRequest {
                id: selected,
                data_url: answer,
                zoom,
                name: None,
            },
        )?,
    };
    // 图示落到文档上了：记下是哪份文档、图里有哪些节点文字与当时的源码 / 所有者。
    // 所有者按场景快照的选区认（刚落下 / 重生成的图就是选区）：页上有两张同码的图（复制过）时
    // 按源码找会认到更早的那张；选区里认不出才退回按源码找，且只认唯一命中
    if task.diagram() {
        if let (Some(row), Some(editor)) = (recorded_id, state.editor.as_ref()) {
            let page = active_page(editor)?;
            let doc = editor.doc.id.clone();
            if let Some((owner, stored)) = owner_in_selection(page, &scene)
                .or_else(|| diagram_with_code(page, &applied_answer))
            {
                let labels = labels_for_owner(page, &owner);
                state.db.tag_ai_exchange(
                    row,
                    &doc,
                    &labels,
                    Some((stored.as_str(), owner.as_str())),
                )?;
            }
        }
    }
    state.ai.job = None;
    Ok(AiReply::Applied {
        scene: Box::new(scene),
    })
}
pub fn handle_local_ai(state: &mut EngineState, req: AiRequest) -> AppResult<AiReply> {
    match req {
        AiRequest::Preferences => Ok(AiReply::Preferences {
            config: config(state)?,
            has_key: !state.ai.key.is_empty(),
        }),
        AiRequest::Configure { config: next, key } => {
            if client::base(&next.url).is_err() || client::base(&next.image_url).is_err() {
                return Ok(fail("address"));
            }
            if !(3..=600).contains(&next.timeout) {
                return Ok(fail("timeout"));
            }
            let same = client::base(&config(state)?.url) == client::base(&next.url);
            state
                .db
                .set_ai_preferences(&serde_json::to_string(&next)?)?;
            if let Some(key) = key {
                state.ai.key = key;
            } else if !same {
                state.ai.key.clear();
            }
            state.ai.job = None;
            Ok(AiReply::Preferences {
                config: next,
                has_key: !state.ai.key.is_empty(),
            })
        }
        AiRequest::History => Ok(AiReply::History {
            entries: state
                .db
                .ai_history()?
                .into_iter()
                .filter_map(|row| serde_json::from_str(&row).ok())
                .collect(),
        }),
        AiRequest::Clear => {
            state.db.record_ai_exchange(None)?;
            Ok(AiReply::History {
                entries: Vec::new(),
            })
        }
        AiRequest::Start {
            task,
            prompt,
            attachment,
            size,
            home,
        } => start(state, task, prompt, attachment, size, home),
        AiRequest::Poll { id } => poll(state, id),
        AiRequest::Stop { id } => {
            if state.ai.job.as_ref().is_some_and(|j| j.id == id) {
                state.ai.job = None;
            }
            Ok(AiReply::Stopped)
        }
        AiRequest::Apply {
            id,
            new_document,
            zoom,
            corrected_text,
        } => apply(state, id, new_document, zoom, corrected_text),
        AiRequest::ApplyVersion { entry, zoom } => apply_version(state, entry, zoom),
    }
}

/// 套用历史卡片里的一个版本：当前文档里所有者还在就原地替换那张图（保留不了就按错误返回），
/// 否则当新图插到当前页；随后把这一版记成最新历史，重置「删掉的别补回来」的墓碑。
fn apply_version(state: &mut EngineState, mut entry: AiExchange, zoom: f64) -> AppResult<AiReply> {
    let Some(snapshot) = entry.snapshot.clone() else {
        return Ok(fail("response"));
    };
    let doc_id = state.editor.as_ref().map(|editor| editor.doc.id.clone());
    let replace = doc_id.is_some()
        && entry.doc.as_deref() == doc_id.as_deref()
        && state.editor.as_ref().is_some_and(|editor| {
            active_page(editor).is_ok_and(|page| {
                page.elements.iter().any(|element| {
                    element.base().id == snapshot.owner
                        && element
                            .base()
                            .mermaid
                            .as_ref()
                            .is_some_and(|member| member.owner == snapshot.owner)
                })
            })
        });
    let scene = if replace {
        // 原地替换不了（受保护、被外部引用、所有者已不在页上）：报清楚原因，别让界面以为是回复有问题。
        // 正在跑的生成任务不动：它回来时会发现页面变了，按「文档已改变」处理
        match mermaid::replace_owned_diagram(state, &snapshot.owner, &snapshot.code, zoom)? {
            Some(scene) => scene,
            None => return Ok(fail("protected")),
        }
    } else {
        mermaid::handle_mermaid_insert(
            state,
            mermaid::MermaidInsertRequest {
                replace: None,
                code: snapshot.code.clone(),
                zoom,
                at: None,
            },
        )?
    };
    let (owner, stored, labels, doc) = {
        let editor = state
            .editor
            .as_ref()
            .ok_or_else(|| AppError::NotFound("document".into()))?;
        let page = active_page(editor)?;
        // 刚替换 / 插入的图就是选区：按选区认所有者，页上有同码的图也不会认到别张
        let (owner, stored) = owner_in_selection(page, &scene)
            .or_else(|| diagram_with_code(page, &snapshot.code))
            .ok_or_else(|| AppError::InvalidInput("套用后找不到图".into()))?;
        let labels = labels_for_owner(page, &owner);
        (owner, stored, labels, editor.doc.id.clone())
    };
    entry.doc = Some(doc);
    entry.labels = Some(labels);
    entry.snapshot = Some(AiSnapshot {
        code: stored,
        owner,
    });
    state
        .db
        .record_ai_exchange(Some(&serde_json::to_string(&entry)?))?;
    Ok(AiReply::Applied {
        scene: Box::new(scene),
    })
}

#[tauri::command]
pub fn local_ai(state: tauri::State<'_, SharedState>, req: AiRequest) -> AppResult<AiReply> {
    let mut guard = state.lock().map_err(|_| AppError::StateLock)?;
    handle_local_ai(&mut guard, req)
}

#[cfg(test)]
mod correction_tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use crate::commands::edit::handle_element_insert;
    use crate::engine::dto::InsertShapeRequest;
    use crate::engine::model::PortRef;
    use crate::engine::protection::base_mut;

    #[test]
    fn corrections_are_nonempty_bounded_and_only_for_ocr() {
        assert_eq!(checked_correction(AiTask::Ocr, "订单\n明细"), Ok(()));
        assert_eq!(checked_correction(AiTask::Ocr, " \n\t"), Err("response"));
        assert_eq!(
            checked_correction(AiTask::Ocr, &"图".repeat(22_000)),
            Err("size")
        );
        for task in [AiTask::Generate, AiTask::Rewrite, AiTask::Diagram] {
            assert_eq!(checked_correction(task, "text"), Err("response"));
        }
    }

    /// 一个连不上的地址：任务起了之后立刻以「连接失败」收场，测试不会真的去调模型。
    fn dead_end(state: &mut EngineState) {
        let _ = handle_local_ai(
            state,
            AiRequest::Configure {
                config: AiConfig {
                    url: "http://127.0.0.1:1".into(),
                    model: "test".into(),
                    ..AiConfig::default()
                },
                key: None,
            },
        );
    }

    fn started(state: &mut EngineState, task: AiTask) -> String {
        dead_end(state);
        match handle_local_ai(
            state,
            AiRequest::Start {
                task,
                prompt: "加一步审核".into(),
                attachment: None,
                size: None,
                home: false,
            },
        )
        .unwrap()
        {
            AiReply::Pending { id, .. } => id,
            AiReply::Failed { reason } => panic!("起不来：{reason}"),
            _ => panic!("应当是 Pending"),
        }
    }

    /// 轮询到出结果为止（连不上的地址很快就失败）。按墙上时钟等、不按次数：Windows 对关着的本地端口
    /// 要先重发两次 SYN 才认拒绝，CI 的慢机器上要两秒以上，数次数的 2 秒上限会在那儿等不到收场。
    fn settled(state: &mut EngineState, id: &str) -> AiReply {
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(30);
        loop {
            match handle_local_ai(state, AiRequest::Poll { id: id.into() }).unwrap() {
                AiReply::Pending { .. } if std::time::Instant::now() < deadline => {
                    std::thread::sleep(std::time::Duration::from_millis(10));
                }
                AiReply::Pending { .. } => panic!("任务 30 秒还没收场"),
                reply => return reply,
            }
        }
    }

    fn page_with_diagram(state: &mut EngineState, code: &str) -> String {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
        mermaid::handle_mermaid_insert(
            state,
            mermaid::MermaidInsertRequest {
                replace: None,
                code: code.into(),
                zoom: 1.0,
                at: None,
            },
        )
        .expect("插入 Mermaid");
        let editor = state.editor.as_ref().unwrap();
        editor.selection[0].clone()
    }

    #[test]
    fn the_agent_carries_the_selected_diagram_source_and_regenerates_in_place() {
        let mut state = EngineState::in_memory();
        let owner = page_with_diagram(&mut state, "flowchart TD\n  a[Start] --> b[Finish]");
        let _ = started(&mut state, AiTask::Agent);
        let job = state.ai.job.as_ref().unwrap();
        assert_eq!(job.replace.as_deref(), Some(owner.as_str()));
        let context = job.input.context.as_deref().unwrap();
        assert!(
            context.contains("flowchart TD\n  a[Start] --> b[Finish]"),
            "原文交给模型、跟在原话后面：{context}"
        );
        assert!(job.input.prompt.contains("加一步审核"));
        assert!(!job.input.prompt.contains("flowchart TD"));
        assert_eq!(job.attempt, 0);
        // 空选区：没有原文可带，只列页面上的节点与连线（带形状名）；图示制作不带上下文
        state.editor.as_mut().unwrap().selection.clear();
        let _ = started(&mut state, AiTask::Agent);
        let job = state.ai.job.as_ref().unwrap();
        assert!(job.replace.is_none());
        let context = job.input.context.as_deref().unwrap();
        assert!(context.contains("Existing page on the canvas"));
        assert!(context.contains("N1 rectangle \"Start\""), "{context}");
        let _ = started(&mut state, AiTask::Diagram);
        assert!(state.ai.job.as_ref().unwrap().input.context.is_none());
    }

    #[test]
    fn a_job_that_cannot_reach_the_model_fails_and_the_canvas_fingerprint_gates_apply() {
        let mut state = EngineState::in_memory();
        let owner = page_with_diagram(&mut state, "flowchart TD\n  a --> b");
        let source = snapshot(&state).unwrap();
        assert!(valid(&state, &source), "页面没动：指纹对得上");
        // 页面上多了一个元素：指纹变了，结果不能再应用
        let editor = state.editor.as_mut().unwrap();
        let page = &mut editor.doc.pages[0];
        let mut extra = page.elements[0].clone();
        base_mut(&mut extra).id = "extra".into();
        page.elements.push(extra);
        assert!(!valid(&state, &source));
        assert_ne!(owner, "extra");

        let mut state = EngineState::in_memory();
        let _ = page_with_diagram(&mut state, "flowchart TD\n  a --> b");
        let id = started(&mut state, AiTask::Diagram);
        match settled(&mut state, &id) {
            AiReply::Failed { reason } => assert_eq!(reason, "connection"),
            _ => panic!("连不上模型应当以失败收场"),
        }
        // 没有就绪的结果就没有可应用的东西
        assert!(matches!(
            handle_local_ai(
                &mut state,
                AiRequest::Apply {
                    id,
                    new_document: false,
                    zoom: 1.0,
                    corrected_text: None
                },
            )
            .unwrap(),
            AiReply::Stopped
        ));
    }

    #[test]
    fn repair_prompts_list_the_issues_and_only_small_failures_go_back() {
        let issues = vec![
            engine_mermaid::MermaidIssue {
                line: 3,
                message: "无法识别的语句「end --> x」".into(),
            },
            engine_mermaid::MermaidIssue {
                line: 9,
                message: "连线「-->」后面缺少节点".into(),
            },
        ];
        let prompt = repair_prompt(
            "flowchart TD
  a --> b",
            &issues,
        );
        assert!(prompt.starts_with(
            "The Mermaid code below could not be drawn in this editor:
- line 3: "
        ));
        assert!(prompt.contains(
            "- line 9: 连线「-->」后面缺少节点
"
        ));
        assert!(prompt.ends_with(
            "Code:
flowchart TD
  a --> b"
        ));
        assert!(repairable(2, 20));
        assert!(!repairable(21, 20));
        assert!(!repairable(2, 32_001));
    }

    #[test]
    fn canvas_context_lists_nodes_and_edges_and_skips_hidden_layers() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).expect("新建");
        let page_of = |state: &EngineState| state.editor.as_ref().unwrap().doc.pages[0].clone();
        assert!(page_context(&page_of(&state)).is_none(), "空页面不给上下文");
        let a = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 80.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .unwrap()
        .selection
        .unwrap()
        .ids[0]
            .clone();
        let b = handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 200.0,
                y: 10.0,
                width: 80.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .unwrap()
        .selection
        .unwrap()
        .ids[0]
            .clone();
        let line = arrange::handle_connector_insert(
            &mut state,
            crate::engine::dto::ConnectorInsertRequest {
                start: crate::engine::geom::Point::new(90.0, 30.0),
                end: crate::engine::geom::Point::new(200.0, 30.0),
                connector: crate::engine::model::ConnectorKind::Straight,
                zoom: 1.0,
            },
        )
        .unwrap()
        .selection
        .unwrap()
        .ids[0]
            .clone();
        style::handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: line.clone(),
                content: "提交\"申请\"".into(),
                zoom: 1.0,
            },
        )
        .unwrap();
        {
            let page = &mut state.editor.as_mut().unwrap().doc.pages[0];
            let mut found = None;
            for e in page.elements.iter_mut() {
                if e.base().id == line {
                    found = Some(e);
                }
            }
            let Element::Connector(c) = found.unwrap() else {
                panic!()
            };
            c.start = Endpoint::Port {
                element_id: a.clone(),
                port: PortRef::Index { index: 1 },
            };
            c.end = Endpoint::Port {
                element_id: b.clone(),
                port: PortRef::Index { index: 3 },
            };
        }
        let context = page_context(&page_of(&state)).unwrap();
        // 两个没写字的图形、一条钉在它们之间、写着「提交"申请"」的线（引号换成空格，免得搅乱格式）
        assert!(
            context.contains("Nodes [id shape \"label\"]: N1 rectangle \"\"; N2 rectangle \"\""),
            "{context}"
        );
        assert!(context.contains("Edges: N1->N2 \"提交 申请\""), "{context}");
        // 把两个图形挪进藏起来的层：上下文也就空了
        {
            let editor = state.editor.as_mut().unwrap();
            let page = &mut editor.doc.pages[0];
            page.layers.push(crate::engine::model::Layer {
                id: "L".into(),
                name: "L".into(),
                visible: false,
                locked: false,
                printable: None,
            });
            for id in [&a, &b] {
                let element = page
                    .elements
                    .iter_mut()
                    .find(|e| e.base().id == *id)
                    .unwrap();
                base_mut(element).layer_id = Some("L".into());
            }
        }
        assert!(page_context(&page_of(&state)).is_none());
    }

    #[test]
    fn old_apply_requests_keep_the_model_output() {
        let req: AiRequest =
            serde_json::from_str(r#"{"kind":"apply","id":"x","new_document":false,"zoom":1}"#)
                .unwrap();
        assert!(matches!(
            req,
            AiRequest::Apply {
                corrected_text: None,
                ..
            }
        ));
    }

    #[test]
    fn tombstone_labels_are_shortened_and_one_long_label_does_not_drop_the_rest() {
        let mut state = EngineState::in_memory();
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let doc = state.editor.as_ref().unwrap().doc.id.clone();
        // 页面上什么都没有：记录里的节点文字全都算「删掉了」
        let long = format!("开头\n带\"引号\"的{}收尾", "长".repeat(2500));
        let shorts: Vec<String> = (0..20).map(|n| format!("短{n}")).collect();
        let mut labels = vec![long.clone(), "留着的".into(), "  ".into()];
        labels.extend(shorts.iter().cloned());
        labels.push("a\"b".into());
        labels.push("a b".into());
        let row = state
            .db
            .record_ai_exchange(Some(
                &serde_json::json!({"task": "diagram", "prompt": "p", "answer": "a"}).to_string(),
            ))
            .unwrap()
            .unwrap();
        // 页面上还留着的那个不列
        handle_element_insert(
            &mut state,
            InsertShapeRequest {
                shape: crate::engine::model::ShapeKind::Rectangle,
                x: 10.0,
                y: 10.0,
                width: 80.0,
                height: 40.0,
                zoom: 1.0,
                stencil: None,
                within: None,
                exact: Some(true),
                square: None,
                onto: None,
            },
        )
        .unwrap();
        let kept = state.editor.as_ref().unwrap().selection[0].clone();
        style::handle_text_commit(
            &mut state,
            TextCommitRequest {
                id: kept,
                content: "留着的".into(),
                zoom: 1.0,
            },
        )
        .unwrap();
        state.db.tag_ai_exchange(row, &doc, &labels, None).unwrap();
        let page = state.editor.as_ref().unwrap().doc.pages[0].clone();
        let deleted = deleted_labels(&state, &doc, &page).unwrap();
        // 原来第一条超 2000 字就整张清单清零；现在截到 60 字，换行与引号换成空格
        assert_eq!(deleted.len(), 22, "{deleted:?}");
        let first = &deleted[0];
        assert_eq!(first.chars().count(), TOMBSTONE_LABEL_CHARS);
        assert!(first.starts_with("开头 带 引号 的长"), "{first}");
        assert!(!first.contains(['\n', '"']), "{first}");
        assert!(!first.contains("收尾"), "截掉了尾巴");
        assert!(!deleted.iter().any(|l| l == "留着的"), "页面上还在的不列");
        assert_eq!(&deleted[1..21], shorts.as_slice(), "长标签后面的短标签照列");
        // `a"b` 与 `a b` 截短之后是同一条：只列一次
        assert_eq!(&deleted[21..], ["a b".to_string()]);
        let total: usize = deleted.iter().map(|l| l.chars().count() + 2).sum();
        assert!(total <= TOMBSTONE_CHARS, "{total}");
        // 条数上限到了才停：后面的再短也不列
        let many: Vec<String> = (0..80).map(|n| format!("节点{n}")).collect();
        state.db.tag_ai_exchange(row, &doc, &many, None).unwrap();
        let deleted = deleted_labels(&state, &doc, &page).unwrap();
        assert_eq!(deleted.len(), TOMBSTONES);
        assert!(deleted[0].starts_with("节点0"));
        // 整段放不下那一条就跳过它、不挡后面的短标签：32 条 60 字（1984）之后再来一条长的放不下，短的放得下
        let sixty = |n: usize| format!("长{n:02}{}", "x".repeat(57));
        let mut mixed: Vec<String> = (0..33).map(sixty).collect();
        mixed.push("短的".into());
        state.db.tag_ai_exchange(row, &doc, &mixed, None).unwrap();
        let deleted = deleted_labels(&state, &doc, &page).unwrap();
        assert_eq!(deleted.len(), 33, "{deleted:?}");
        assert_eq!(deleted[31], sixty(31));
        assert_eq!(deleted[32], "短的");
    }
}

/// 用录播回复走一遍真实的 HTTP 路径：本机起一个假服务，按顺序回预先写好的响应。
#[cfg(test)]
mod recorded_tests {
    use super::*;
    use crate::commands::doc::handle_doc_new;
    use std::io::{Read, Write};
    use std::time::{Duration, Instant};

    /// 回复的种类名（`AiReply` 没实现 `Debug`，断言信息里用）。
    fn kind(reply: &AiReply) -> String {
        match reply {
            AiReply::Preferences { .. } => "preferences".into(),
            AiReply::History { .. } => "history".into(),
            AiReply::Pending { .. } => "pending".into(),
            AiReply::Failed { reason } => format!("failed:{reason}"),
            AiReply::Ready { .. } => "ready".into(),
            AiReply::Stopped => "stopped".into(),
            AiReply::Applied { .. } => "applied".into(),
        }
    }

    /// 一段录播：状态码、额外的头、分几段写出的正文（每段写完停多久——模拟模型边想边写）。
    #[derive(Clone)]
    struct Step {
        status: u16,
        headers: Vec<(&'static str, String)>,
        chunks: Vec<(String, Duration)>,
    }

    impl Step {
        /// 流式回一段 Mermaid 代码（一个内容事件、收尾事件、`[DONE]`），可以分成几段写。
        fn sse(parts: Vec<(&str, Duration)>) -> Self {
            let mut chunks = Vec::new();
            for (text, pause) in parts {
                chunks.push((
                    format!(
                        "data: {}\n\n",
                        serde_json::json!({"choices":[{"delta":{"content":text}}]})
                    ),
                    pause,
                ));
            }
            chunks.push((
                "data: {\"choices\":[{\"delta\":{},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n"
                    .into(),
                Duration::ZERO,
            ));
            Self {
                status: 200,
                headers: vec![("Content-Type", "text/event-stream".into())],
                chunks,
            }
        }
        /// 整段回一个 JSON（非流式）。
        fn json(status: u16, body: serde_json::Value) -> Self {
            Self {
                status,
                headers: vec![("Content-Type", "application/json".into())],
                chunks: vec![(body.to_string(), Duration::ZERO)],
            }
        }
        fn rejected(status: u16, message: &str) -> Self {
            Self::json(status, serde_json::json!({"error": {"message": message}}))
        }
        fn with_header(mut self, name: &'static str, value: &str) -> Self {
            self.headers.push((name, value.into()));
            self
        }
    }

    /// 假服务：随机端口监听，每来一个连接回一段录播（`Connection: close`，下次请求另开连接），
    /// 请求报文按顺序记下来。
    struct Recorded {
        url: String,
        requests: Arc<std::sync::Mutex<Vec<String>>>,
    }

    fn record(steps: Vec<Step>) -> Recorded {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("监听");
        let port = listener.local_path_port();
        let requests = Arc::new(std::sync::Mutex::new(Vec::new()));
        let log = Arc::clone(&requests);
        std::thread::spawn(move || {
            for step in steps {
                let Ok((mut stream, _)) = listener.accept() else {
                    break;
                };
                let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
                // 读到请求正文结束（按 Content-Length）
                let mut buf = Vec::new();
                let mut chunk = [0u8; 8192];
                let mut body_end = None;
                while let Ok(n) = stream.read(&mut chunk) {
                    if n == 0 {
                        break;
                    }
                    buf.extend_from_slice(&chunk[..n]);
                    if body_end.is_none() {
                        if let Some(at) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                            let head = String::from_utf8_lossy(&buf[..at]).to_ascii_lowercase();
                            let length = head
                                .lines()
                                .find_map(|line| line.strip_prefix("content-length:"))
                                .and_then(|value| value.trim().parse::<usize>().ok())
                                .unwrap_or(0);
                            body_end = Some(at + 4 + length);
                        }
                    }
                    if buf.len() >= body_end.unwrap_or(usize::MAX) {
                        break;
                    }
                }
                log.lock()
                    .unwrap()
                    .push(String::from_utf8_lossy(&buf).to_string());
                let mut head = format!(
                    "HTTP/1.1 {} {}\r\nConnection: close\r\n",
                    step.status,
                    if step.status == 200 { "OK" } else { "Error" }
                );
                for (name, value) in &step.headers {
                    head.push_str(&format!("{name}: {value}\r\n"));
                }
                head.push_str("\r\n");
                let _ = stream.write_all(head.as_bytes());
                for (text, pause) in step.chunks {
                    let _ = stream.write_all(text.as_bytes());
                    let _ = stream.flush();
                    std::thread::sleep(pause);
                }
            }
        });
        Recorded {
            url: format!("http://127.0.0.1:{port}"),
            requests,
        }
    }

    trait LocalPort {
        fn local_path_port(&self) -> u16;
    }
    impl LocalPort for std::net::TcpListener {
        fn local_path_port(&self) -> u16 {
            self.local_addr().unwrap().port()
        }
    }

    fn page_with_diagram(state: &mut EngineState, code: &str) {
        handle_doc_new(state, NewDocRequest::default()).expect("新建");
        mermaid::handle_mermaid_insert(
            state,
            mermaid::MermaidInsertRequest {
                replace: None,
                code: code.into(),
                zoom: 1.0,
                at: None,
            },
        )
        .expect("插入 Mermaid");
    }

    fn configure(state: &mut EngineState, server: &Recorded) {
        handle_local_ai(
            state,
            AiRequest::Configure {
                config: AiConfig {
                    url: server.url.clone(),
                    model: "test".into(),
                    ..AiConfig::default()
                },
                key: None,
            },
        )
        .unwrap();
    }

    fn start(state: &mut EngineState, task: AiTask) -> String {
        match handle_local_ai(
            state,
            AiRequest::Start {
                task,
                prompt: "画一张图".into(),
                attachment: None,
                size: None,
                home: false,
            },
        )
        .unwrap()
        {
            AiReply::Pending { id, .. } => id,
            other => panic!("起不来：{}", kind(&other)),
        }
    }

    fn settle(state: &mut EngineState, id: &str) -> AiReply {
        for _ in 0..1200 {
            match handle_local_ai(state, AiRequest::Poll { id: id.into() }).unwrap() {
                AiReply::Pending { .. } => std::thread::sleep(Duration::from_millis(10)),
                reply => return reply,
            }
        }
        panic!("任务一直没收场");
    }

    fn apply(state: &mut EngineState, id: &str) -> AiReply {
        handle_local_ai(
            state,
            AiRequest::Apply {
                id: id.into(),
                new_document: false,
                zoom: 1.0,
                corrected_text: None,
            },
        )
        .unwrap()
    }

    fn history(state: &mut EngineState) -> Vec<AiExchange> {
        match handle_local_ai(state, AiRequest::History).unwrap() {
            AiReply::History { entries } => entries,
            _ => unreachable!(),
        }
    }

    fn texts(state: &EngineState, ids: &[String]) -> Vec<String> {
        let editor = state.editor.as_ref().unwrap();
        let page = active_page(editor).unwrap();
        let mut out: Vec<String> = Vec::new();
        for element in page.elements.iter().filter(|e| ids.contains(&e.base().id)) {
            let text = text_of(element).trim();
            if !text.is_empty() && !out.iter().any(|known| known == text) {
                out.push(text.to_string());
            }
        }
        out
    }

    #[test]
    fn applying_a_diagram_records_its_labels_and_the_next_agent_request_names_the_deleted_nodes() {
        let mut state = EngineState::in_memory();
        let server = record(vec![
            Step::sse(vec![(
                "flowchart TD\n  a[\"开始\"] --> b[\"审核\"]\n  b --> c[\"结束\"]",
                Duration::ZERO,
            )]),
            Step::sse(vec![(
                "flowchart TD\n  a[\"开始\"] --> c[\"结束\"]",
                Duration::ZERO,
            )]),
        ]);
        configure(&mut state, &server);
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let doc = state.editor.as_ref().unwrap().doc.id.clone();
        let id = start(&mut state, AiTask::Diagram);
        let AiReply::Ready { .. } = settle(&mut state, &id) else {
            panic!("录播的回复应当就绪");
        };
        let AiReply::Applied { scene } = apply(&mut state, &id) else {
            panic!("应当应用成功");
        };
        let inserted = texts(&state, &scene.selection.unwrap().ids);
        assert_eq!(inserted, ["开始", "审核", "结束"]);
        let entries = history(&mut state);
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0].doc.as_deref(), Some(doc.as_str()));
        assert_eq!(entries[0].labels, Some(inserted.clone()));
        // 用户删掉了「审核」：下一次 Agent 请求里要点名，别的节点不提
        {
            let editor = state.editor.as_mut().unwrap();
            let page = &mut editor.doc.pages[0];
            let removed: Vec<String> = page
                .elements
                .iter()
                .filter(|e| text_of(e).trim() == "审核")
                .map(|e| e.base().id.clone())
                .collect();
            page.elements.retain(|e| !removed.contains(&e.base().id));
            page.elements.retain(|e| match e {
                Element::Connector(c) => {
                    !removed.contains(&match &c.end {
                        Endpoint::Port { element_id, .. } => element_id.clone(),
                        _ => String::new(),
                    }) && !removed.contains(&match &c.start {
                        Endpoint::Port { element_id, .. } => element_id.clone(),
                        _ => String::new(),
                    })
                }
                _ => true,
            });
            editor.selection.clear();
        }
        let _ = start(&mut state, AiTask::Agent);
        let context = state
            .ai
            .job
            .as_ref()
            .unwrap()
            .input
            .context
            .clone()
            .unwrap();
        assert!(
            context.contains("Do not bring any of them back unless the request asks for it: 审核"),
            "{context}"
        );
        assert!(!context.contains("it: 开始"), "{context}");
        // 第二版应用上去之后以它为准：新图里没有「审核」，墓碑也就清了
        let id = state.ai.job.as_ref().unwrap().id.clone();
        let AiReply::Ready { .. } = settle(&mut state, &id) else {
            panic!("第二版也该就绪");
        };
        let reply = apply(&mut state, &id);
        assert!(matches!(reply, AiReply::Applied { .. }), "{}", kind(&reply));
        let entries = history(&mut state);
        assert_eq!(entries.len(), 2);
        assert_eq!(
            entries[0].labels,
            Some(vec!["开始".to_string(), "结束".to_string()])
        );
        let _ = start(&mut state, AiTask::Agent);
        let job = state.ai.job.as_ref().unwrap();
        let context = job.input.context.clone().unwrap_or_default();
        assert!(
            !context.contains("Do not bring any of them back"),
            "{context}"
        );
        // 另一份文档里不提这份文档的墓碑
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let _ = start(&mut state, AiTask::Agent);
        let job = state.ai.job.as_ref().unwrap();
        assert!(job.input.context.is_none());
        assert_eq!(server.requests.lock().unwrap().len(), 2);
    }

    #[test]
    fn a_diagram_applied_into_a_new_document_is_remembered_for_that_document() {
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::sse(vec![(
            "flowchart TD\n  a[\"下单\"] --> b[\"支付\"]",
            Duration::ZERO,
        )])]);
        configure(&mut state, &server);
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let first_doc = state.editor.as_ref().unwrap().doc.id.clone();
        let id = start(&mut state, AiTask::Diagram);
        let AiReply::Ready { .. } = settle(&mut state, &id) else {
            panic!("应当就绪");
        };
        let reply = handle_local_ai(
            &mut state,
            AiRequest::Apply {
                id: id.clone(),
                new_document: true,
                zoom: 1.0,
                corrected_text: None,
            },
        )
        .unwrap();
        assert!(matches!(reply, AiReply::Applied { .. }));
        let new_doc = state.editor.as_ref().unwrap().doc.id.clone();
        assert_ne!(new_doc, first_doc);
        let entries = history(&mut state);
        assert_eq!(entries[0].doc.as_deref(), Some(new_doc.as_str()));
        assert_eq!(
            entries[0].labels,
            Some(vec!["下单".to_string(), "支付".to_string()])
        );
    }

    #[test]
    fn rejections_are_classified_and_rate_limits_are_waited_out() {
        for (step, expected, requests) in [
            (Step::rejected(401, "unauthorized"), "key", 1),
            (Step::rejected(403, "forbidden"), "key", 1),
            (
                Step::rejected(404, "model 'x' not found, try pulling it first"),
                "model_missing",
                1,
            ),
            (Step::rejected(404, "Not Found"), "connection", 1),
            (Step::rejected(500, "boom"), "connection", 1),
            (Step::rejected(429, "slow down"), "rate_limit", 2),
            // 图示制作不带画布上下文：上下文过长没有可去的，不重试
            (
                Step::rejected(400, "input length exceeds context length"),
                "context",
                1,
            ),
            // HTTP 200 但流里发了一个错误对象（Ollama 的模型不存在是 404 带字符串，llama.cpp /
            // vLLM 是 200 带 code / type）：按内容归类，不再一律说「结果无法应用」
            (
                Step {
                    status: 200,
                    headers: vec![("Content-Type", "text/event-stream".into())],
                    chunks: vec![(
                        "data: {\"error\":\"model 'x' not found\"}\n\n".into(),
                        Duration::ZERO,
                    )],
                },
                "model_missing",
                1,
            ),
            (
                Step::json(200, serde_json::json!({"error": {"message": "Invalid API key", "type": "invalid_api_key"}})),
                "key",
                1,
            ),
            // 流里说限流：没有状态码可认，等一会儿原样再发一次，还限流才算了
            (
                Step::json(
                    200,
                    serde_json::json!({"error": {"message": "The server is overloaded", "type": "rate_limit_error"}}),
                )
                .with_header("Retry-After", "0"),
                "rate_limit",
                2,
            ),
        ] {
            let mut state = EngineState::in_memory();
            let server = record(vec![step.clone(), step]);
            configure(&mut state, &server);
            let id = start(&mut state, AiTask::Diagram);
            match settle(&mut state, &id) {
                AiReply::Failed { reason } => assert_eq!(reason, expected),
                other => panic!("{expected}: {}", kind(&other)),
            }
            assert_eq!(
                server.requests.lock().unwrap().len(),
                requests,
                "{expected}"
            );
        }
        // 限流一次之后回正常的：等了服务说的那会儿（Retry-After）再发一次，第二次成功
        let mut state = EngineState::in_memory();
        let server = record(vec![
            Step::rejected(429, "slow down").with_header("Retry-After", "1"),
            Step::sse(vec![("flowchart TD\n  a --> b", Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        let id = start(&mut state, AiTask::Diagram);
        let began = Instant::now();
        match settle(&mut state, &id) {
            AiReply::Ready { answer, .. } => assert_eq!(answer, "flowchart TD\n  a --> b"),
            other => panic!("{}", kind(&other)),
        }
        assert!(
            began.elapsed() >= Duration::from_millis(900),
            "等够了 Retry-After"
        );
        assert_eq!(server.requests.lock().unwrap().len(), 2);
        // 流里报的限流也一样：等一会儿再发一次，第二次回正常的
        let mut state = EngineState::in_memory();
        let server = record(vec![
            Step::json(
                200,
                serde_json::json!({"error": {"code": 429, "message": "busy"}}),
            )
            .with_header("Retry-After", "0"),
            Step::sse(vec![("flowchart TD\n  a --> b", Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        let id = start(&mut state, AiTask::Diagram);
        match settle(&mut state, &id) {
            AiReply::Ready { answer, .. } => assert_eq!(answer, "flowchart TD\n  a --> b"),
            other => panic!("{}", kind(&other)),
        }
        assert_eq!(server.requests.lock().unwrap().len(), 2);
        // 纯分类函数：几种服务对上下文太长的说法都认得
        for (status, body, expected) in [
            (400, "input length exceeds context length", Some("context")),
            (
                400,
                "This model's maximum context length is 4096 tokens",
                Some("context"),
            ),
            (400, "Context window exceeded", Some("context")),
            (400, "bad request", None),
            (
                404,
                r#"{"error":{"message":"model not found"}}"#,
                Some("model_missing"),
            ),
            (404, "The model `x` does not exist.", Some("model_missing")),
            (404, "not found", None),
            (429, "", Some("rate_limit")),
            (403, "", Some("key")),
        ] {
            assert_eq!(client::rejection(status, body), expected, "{body}");
        }
    }

    #[test]
    fn a_too_long_context_is_dropped_and_the_request_sent_once_more() {
        // 页面上有东西，Agent 的请求才带上下文
        let mut state = EngineState::in_memory();
        let server = record(vec![
            Step::rejected(400, "prompt is too long: 99999 tokens > context length"),
            Step::sse(vec![("flowchart TD\n  x[\"新图\"]", Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        page_with_diagram(&mut state, "flowchart TD\n  a[Start] --> b[Finish]");
        state.editor.as_mut().unwrap().selection.clear();
        let id = start(&mut state, AiTask::Agent);
        match settle(&mut state, &id) {
            AiReply::Ready { answer, .. } => assert_eq!(answer, "flowchart TD\n  x[\"新图\"]"),
            other => panic!("{}", kind(&other)),
        }
        let requests = server.requests.lock().unwrap().clone();
        assert_eq!(requests.len(), 2);
        assert!(requests[0].contains("Existing page on the canvas"));
        assert!(requests[1].contains("画一张图"));
        assert!(
            !requests[1].contains("Existing page on the canvas"),
            "第二次不带上下文"
        );
        // 系统提示两次都是带图形手册的那一份
        assert!(requests[1].contains("Shape handbook"));
        // 不带上下文的请求遇到上下文过长就不重试了
        let mut state = EngineState::in_memory();
        let server = record(vec![
            Step::rejected(400, "context length exceeded"),
            Step::sse(vec![("flowchart TD\n  a", Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        let id = start(&mut state, AiTask::Diagram);
        assert!(matches!(
            settle(&mut state, &id),
            AiReply::Failed { reason } if reason == "context"
        ));
        assert_eq!(server.requests.lock().unwrap().len(), 1);
    }

    #[test]
    fn an_essential_context_is_never_dropped_and_tombstones_look_at_the_whole_document() {
        // 选区落在一张代码图里：上下文就是要改的那张图。服务说太长也不去掉它重发——
        // 去掉了模型只能凭空另画一张，落回时却照样替换原图
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::rejected(400, "context length exceeded")]);
        configure(&mut state, &server);
        page_with_diagram(&mut state, "flowchart TD\n  a[开始] --> b[审核]\n");
        let id = start(&mut state, AiTask::Agent);
        assert!(matches!(
            settle(&mut state, &id),
            AiReply::Failed { reason } if reason == "context"
        ));
        assert_eq!(server.requests.lock().unwrap().len(), 1, "不去掉上下文重发");
        let doc = state.editor.as_ref().unwrap().doc.clone();
        assert!(doc.pages[0]
            .elements
            .iter()
            .any(|e| text_of(e).trim() == "审核"));

        // 图在第 1 页应用过、人切到第 2 页再问 Agent：不能把整张图都说成「用户删掉了」
        let mut state = EngineState::in_memory();
        let server = record(vec![
            Step::sse(vec![(
                "flowchart TD\n  a[开始] --> b[审核]",
                Duration::ZERO,
            )]),
            Step::sse(vec![("flowchart TD\n  x[新]", Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        crate::commands::doc::handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let id = start(&mut state, AiTask::Diagram);
        assert!(matches!(settle(&mut state, &id), AiReply::Ready { .. }));
        assert!(matches!(apply(&mut state, &id), AiReply::Applied { .. }));
        crate::commands::arrange::handle_page(
            &mut state,
            crate::engine::dto::PageRequest {
                action: crate::engine::dto::PageAction::Add,
                zoom: 1.0,
            },
        )
        .unwrap();
        state.editor.as_mut().unwrap().selection.clear();
        let id = start(&mut state, AiTask::Agent);
        assert!(matches!(settle(&mut state, &id), AiReply::Ready { .. }));
        let requests = server.requests.lock().unwrap().clone();
        assert_eq!(requests.len(), 2);
        assert!(
            !requests[1].contains("deleted these nodes"),
            "图在别的页上不算删掉：{}",
            requests[1]
        );
    }

    #[test]
    fn the_stream_is_previewed_while_the_model_is_still_writing() {
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::sse(vec![
            (
                "flowchart TD\n  a[\"开始\"] --> b[\"审核\"]\n  b -->",
                Duration::from_millis(900),
            ),
            (" c[\"结束\"]", Duration::ZERO),
        ])]);
        configure(&mut state, &server);
        let id = start(&mut state, AiTask::Diagram);
        let mut saw_preview = false;
        let mut polls = 0;
        loop {
            match handle_local_ai(&mut state, AiRequest::Poll { id: id.clone() }).unwrap() {
                AiReply::Pending {
                    partial, preview, ..
                } => {
                    if let Some(text) = &partial {
                        assert!(text.contains("开始"), "{text}");
                        if let Some(page) = &preview {
                            saw_preview = true;
                            let labels: Vec<&str> = page
                                .items
                                .iter()
                                .filter_map(|item| item.raw_text.as_deref())
                                .collect();
                            assert!(
                                labels.contains(&"开始") && labels.contains(&"审核"),
                                "{labels:?}"
                            );
                            assert!(!labels.contains(&"结束"), "还没写到的节点不在预览里");
                        }
                    }
                    polls += 1;
                    assert!(polls < 400, "流式预览一直没出");
                    std::thread::sleep(Duration::from_millis(20));
                }
                AiReply::Ready {
                    answer, diagram, ..
                } => {
                    assert!(answer.ends_with("c[\"结束\"]"), "{answer}");
                    let page = diagram.unwrap().preview.unwrap();
                    assert!(page.items.len() >= 5, "最终的预览是整张图");
                    break;
                }
                other => panic!("{}", kind(&other)),
            }
        }
        assert!(saw_preview, "写出第一段时就有预览");
    }

    #[test]
    fn edit_selection_sends_only_the_subgraph_and_merges_the_reply_in_place() {
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::sse(vec![(
            "flowchart TD\n  n1@{ shape: \"rectangle\", label: \"开始\" }\n  n2@{ shape: \"rectangle\", label: \"复核\" }\n  n3@{ shape: \"rectangle\", label: \"归档\" }\n  n1 --> n2\n  n2 --> n3",
            Duration::ZERO,
        )])]);
        configure(&mut state, &server);
        page_with_diagram(
            &mut state,
            "flowchart TD\n  a[开始] --> b[审核]\n  b --> c[结束]\n",
        );
        let (a, b, ab) = {
            let editor = state.editor.as_mut().unwrap();
            let page = &mut editor.doc.pages[0];
            let id_of = |text: &str| {
                page.elements
                    .iter()
                    .find(|e| text_of(e).trim() == text)
                    .map(|e| e.base().id.clone())
                    .unwrap()
            };
            let a = id_of("开始");
            let b = id_of("审核");
            let ab = page
                .elements
                .iter()
                .find(|e| {
                    let Element::Connector(c) = e else {
                        return false;
                    };
                    let ids = |end: &Endpoint| match end {
                        Endpoint::Port { element_id, .. } => Some(element_id.clone()),
                        _ => None,
                    };
                    ids(&c.start) == Some(a.clone()) && ids(&c.end) == Some(b.clone())
                })
                .map(|e| e.base().id.clone())
                .expect("a->b 连线");
            editor.selection = vec![a.clone(), b.clone(), ab.clone()];
            (a, b, ab)
        };
        // 选区只发子图（带稳定编号），不带没选中的节点
        let id = start(&mut state, AiTask::EditSelection);
        let AiReply::Ready { .. } = settle(&mut state, &id) else {
            panic!("录播回复应就绪");
        };
        let request = server.requests.lock().unwrap().clone();
        assert_eq!(request.len(), 1);
        assert!(
            request[0].contains("n1@{") && request[0].contains("开始"),
            "{}",
            request[0]
        );
        assert!(request[0].contains("审核"), "{}", request[0]);
        assert!(
            !request[0].contains("结束"),
            "未选中的节点不发给模型：{}",
            request[0]
        );
        let AiReply::Applied { scene } = apply(&mut state, &id) else {
            panic!("应选中的子图应能落回原图");
        };
        // 原节点 id 保留、文字更新；未选中的节点不动；新节点插入
        let page = state.editor.as_ref().unwrap().doc.pages[0].clone();
        assert!(page
            .elements
            .iter()
            .any(|e| e.base().id == a && text_of(e).trim() == "开始"));
        assert!(page
            .elements
            .iter()
            .any(|e| e.base().id == b && text_of(e).trim() == "复核"));
        assert!(page.elements.iter().any(|e| e.base().id == ab));
        assert!(page.elements.iter().any(|e| text_of(e).trim() == "结束"));
        assert!(page.elements.iter().any(|e| text_of(e).trim() == "归档"));
        // 历史里记下了应用后的源码 / 所有者与刷新后的 labels
        let entries = history(&mut state);
        assert_eq!(entries.len(), 1);
        let snapshot = entries[0].snapshot.as_ref().expect("有快照");
        assert!(
            snapshot.code.contains("复核") && snapshot.code.contains("归档"),
            "{}",
            snapshot.code
        );
        assert!(
            snapshot.code.contains("结束"),
            "更新后的整图源码包含未选中节点"
        );
        assert!(page.elements.iter().any(|e| e.base().id == snapshot.owner));
        let labels = entries[0].labels.as_ref().unwrap();
        assert!(labels.contains(&"复核".to_string()));
        assert!(labels.contains(&"归档".to_string()));
        assert!(labels.contains(&"结束".to_string()));
        assert!(!labels.contains(&"审核".to_string()));
        assert!(scene.selection.is_some());
        // 刚记下的这一版再套用一次：快照是能直接编译的传统写法，原地替换成功、不多出垃圾节点
        let again = handle_local_ai(
            &mut state,
            AiRequest::ApplyVersion {
                entry: entries[0].clone(),
                zoom: 1.0,
            },
        )
        .expect("套用版本不应报错");
        let AiReply::Applied { .. } = again else {
            panic!("套用这一版应成功：{}", kind(&again));
        };
        let page = state.editor.as_ref().unwrap().doc.pages[0].clone();
        let mut texts: Vec<String> = page
            .elements
            .iter()
            .map(|e| text_of(e).trim().to_string())
            .filter(|text| !text.is_empty())
            .collect();
        texts.sort();
        let mut expected = ["开始", "复核", "归档", "结束"].map(String::from).to_vec();
        expected.sort();
        assert_eq!(texts, expected);
        assert_eq!(history(&mut state).len(), 2, "套用记成最新一条");

        // 回复整批解析不过：不落文档、不报错到崩溃，应用返回 response 失败
        let mut state = EngineState::in_memory();
        let bad = "flowchart TD\n  n1[开始] -->";
        let server = record(vec![
            Step::sse(vec![(bad, Duration::ZERO)]),
            Step::sse(vec![(bad, Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        page_with_diagram(&mut state, "flowchart TD\n  a[开始] --> b[审核]\n");
        crate::commands::edit::handle_selection_set(
            &mut state,
            crate::engine::dto::SelectionSetRequest {
                ids: vec![],
                zoom: 1.0,
                nested: None,
            },
        )
        .unwrap();
        // 选第一个节点
        let first = {
            let editor = state.editor.as_mut().unwrap();
            let id = editor.doc.pages[0].elements[0].base().id.clone();
            editor.selection = vec![id];
            editor.selection.clone()
        };
        let before = state.editor.as_ref().unwrap().doc.clone();
        let id = start(&mut state, AiTask::EditSelection);
        let ready = settle(&mut state, &id);
        let AiReply::Ready {
            diagram: Some(_), ..
        } = ready
        else {
            panic!("应到就绪态（带问题）");
        };
        let failed = apply(&mut state, &id);
        match failed {
            AiReply::Failed { .. } | AiReply::Stopped => {}
            other => panic!("整批解析不过时应用应失败：{}", kind(&other)),
        }
        assert_eq!(
            state.editor.as_ref().unwrap().doc,
            before,
            "整批失败不动文档"
        );
        assert_eq!(first.len(), 1);
    }

    #[test]
    fn a_local_edit_is_refused_before_calling_the_model_when_it_cannot_be_merged_back() {
        let mut state = EngineState::in_memory();
        let server = record(Vec::new());
        configure(&mut state, &server);
        page_with_diagram(&mut state, "sequenceDiagram\n  Alice->>Bob: 你好\n");
        {
            let editor = state.editor.as_mut().unwrap();
            editor.selection = vec![editor.doc.pages[0].elements[0].base().id.clone()];
        }
        let reply = handle_local_ai(
            &mut state,
            AiRequest::Start {
                task: AiTask::EditSelection,
                prompt: "改一下".into(),
                attachment: None,
                size: None,
                home: false,
            },
        )
        .unwrap();
        assert_eq!(
            kind(&reply),
            "failed:unsupported",
            "时序图不做局部改图，原因要说清楚"
        );
        // 选区里有锁定的元素：同样是发请求之前就拒掉
        page_with_diagram(&mut state, "flowchart TD\n  a[开始] --> b[审核]\n");
        {
            let editor = state.editor.as_mut().unwrap();
            let page = &mut editor.doc.pages[0];
            let id = page
                .elements
                .iter()
                .find(|e| text_of(e).trim() == "开始")
                .unwrap()
                .base()
                .id
                .clone();
            for element in &mut page.elements {
                if element.base().id == id {
                    crate::engine::protection::base_mut(element).locked = true;
                }
            }
            editor.selection = vec![id];
        }
        let reply = handle_local_ai(
            &mut state,
            AiRequest::Start {
                task: AiTask::EditSelection,
                prompt: "改一下".into(),
                attachment: None,
                size: None,
                home: false,
            },
        )
        .unwrap();
        assert_eq!(kind(&reply), "failed:selection");
        assert!(
            server.requests.lock().unwrap().is_empty(),
            "两种情况都没调模型"
        );
    }

    #[test]
    fn applying_a_history_version_replaces_or_inserts_and_resets_the_tombstone() {
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::sse(vec![(
            "flowchart TD\n  a[\"开始\"] --> b[\"审核\"]",
            Duration::ZERO,
        )])]);
        configure(&mut state, &server);
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let doc = state.editor.as_ref().unwrap().doc.id.clone();
        let id = start(&mut state, AiTask::Diagram);
        let AiReply::Ready { .. } = settle(&mut state, &id) else {
            panic!("录播应就绪");
        };
        let AiReply::Applied { .. } = apply(&mut state, &id) else {
            panic!("应应用成功");
        };
        let entries = history(&mut state);
        let version = entries[0].clone();
        let snapshot = version.snapshot.clone().expect("应用后带快照");
        assert!(snapshot.code.contains("审核"));
        assert_eq!(
            version.labels.as_deref(),
            Some(&["开始".to_string(), "审核".to_string()][..])
        );
        // 用户删掉「审核」：下一次 Agent 请求会点名墓碑
        let b = {
            let editor = state.editor.as_mut().unwrap();
            let page = &mut editor.doc.pages[0];
            let b = page
                .elements
                .iter()
                .find(|e| text_of(e).trim() == "审核")
                .unwrap()
                .base()
                .id
                .clone();
            editor.selection = vec![b.clone()];
            b
        };
        crate::commands::edit::handle_element_delete(
            &mut state,
            crate::engine::dto::DeleteRequest { zoom: 1.0 },
        )
        .unwrap();
        {
            let editor = state.editor.as_ref().unwrap();
            let page = active_page(editor).unwrap();
            let note = tombstone_note(&state, &doc, page).unwrap();
            assert!(note.contains("审核"), "{note}");
        }
        // 套用历史版本：所有者还在就原地替换，文字回来，并追加一条最新历史 → 墓碑清空
        let AiReply::Applied { scene } = handle_local_ai(
            &mut state,
            AiRequest::ApplyVersion {
                entry: version.clone(),
                zoom: 1.0,
            },
        )
        .unwrap() else {
            panic!("套用历史版本应成功");
        };
        assert!(!scene.items.is_empty());
        {
            let editor = state.editor.as_ref().unwrap();
            let page = active_page(editor).unwrap();
            assert!(page.elements.iter().any(|e| text_of(e).trim() == "审核"));
            assert!(page.elements.iter().all(|e| e.base().id != b));
            let note = tombstone_note(&state, &doc, page).unwrap();
            assert!(note.is_empty(), "套用版本后墓碑应清空：{note}");
        }
        let entries = history(&mut state);
        assert_eq!(entries.len(), 2, "套用版本记成最新一条");
        assert_eq!(entries[0].doc.as_deref(), Some(doc.as_str()));
        assert!(entries[0]
            .labels
            .as_ref()
            .unwrap()
            .contains(&"审核".to_string()));
        assert!(entries[0].snapshot.is_some());

        // 把图整张删掉后再套用：所有者不在了就当新图插到当前页
        let old_owner = entries[0].snapshot.as_ref().unwrap().owner.clone();
        let all_ids: Vec<String> = state.editor.as_ref().unwrap().doc.pages[0]
            .elements
            .iter()
            .map(|e| e.base().id.clone())
            .collect();
        crate::commands::edit::handle_selection_set(
            &mut state,
            crate::engine::dto::SelectionSetRequest {
                ids: all_ids,
                zoom: 1.0,
                nested: None,
            },
        )
        .unwrap();
        crate::commands::edit::handle_element_delete(
            &mut state,
            crate::engine::dto::DeleteRequest { zoom: 1.0 },
        )
        .unwrap();
        assert!(state.editor.as_ref().unwrap().doc.pages[0]
            .elements
            .is_empty());
        let AiReply::Applied { scene } = handle_local_ai(
            &mut state,
            AiRequest::ApplyVersion {
                entry: version,
                zoom: 1.0,
            },
        )
        .unwrap() else {
            panic!("所有者不在时套用应插入新图");
        };
        assert!(!scene.items.is_empty());
        let entries = history(&mut state);
        assert_eq!(entries.len(), 3);
        let newest = entries[0].snapshot.as_ref().expect("新图也有快照");
        assert_ne!(newest.owner, old_owner);
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        assert!(page.elements.iter().any(|e| text_of(e).trim() == "审核"));
        assert!(page.elements.iter().any(|e| e.base().id == newest.owner));
    }

    #[test]
    fn a_reply_that_picks_an_unloaded_stencil_is_ready_and_names_the_missing_stencils() {
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::sse(vec![(
            "flowchart TD\n  a@{ shape: rect, label: \"入库\", stencil: \"nope/box\" } --> b@{ shape: nope/lid, label: \"出库\" }\n  b --> c[\"结束\"]",
            Duration::ZERO,
        )])]);
        configure(&mut state, &server);
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let id = start(&mut state, AiTask::Diagram);
        let AiReply::Ready {
            answer,
            diagram,
            fixes,
            ..
        } = settle(&mut state, &id)
        else {
            panic!("没装载的包不算问题，应当就绪");
        };
        let diagram = diagram.expect("图示结果带解析结果");
        assert!(diagram.issues.is_empty(), "{:?}", diagram.issues);
        assert!(diagram.preview.is_some(), "照内置形状画得出来");
        assert_eq!(diagram.missing_stencils, ["nope/box", "nope/lid"]);
        assert!(
            answer.contains(":::stencil-nope-box") && answer.contains(":::stencil-nope-lid"),
            "{answer}"
        );
        assert!(
            fixes
                .as_ref()
                .is_some_and(|f| f.iter().any(|f| f.starts_with("新式节点写法"))),
            "{fixes:?}"
        );
        assert_eq!(server.requests.lock().unwrap().len(), 1, "不回修");
        // 照常应用
        assert!(matches!(apply(&mut state, &id), AiReply::Applied { .. }));
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        let stencils: Vec<_> = page
            .elements
            .iter()
            .filter_map(|e| match e {
                Element::Shape(s) => Some(s.stencil.clone()),
                _ => None,
            })
            .collect();
        assert_eq!(stencils.len(), 3);
        assert!(stencils.iter().all(|s| s.is_none()), "没装载的不挂");
    }

    #[test]
    fn the_tagged_history_row_survives_thirty_more_exchanges() {
        let mut state = EngineState::in_memory();
        let server = record(vec![Step::sse(vec![(
            "flowchart TD\n  a[\"开始\"] --> b[\"审核\"]",
            Duration::ZERO,
        )])]);
        configure(&mut state, &server);
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        let doc = state.editor.as_ref().unwrap().doc.id.clone();
        let id = start(&mut state, AiTask::Diagram);
        assert!(matches!(settle(&mut state, &id), AiReply::Ready { .. }));
        assert!(matches!(apply(&mut state, &id), AiReply::Applied { .. }));
        // 用户删掉「审核」
        {
            let editor = state.editor.as_mut().unwrap();
            let b = editor.doc.pages[0]
                .elements
                .iter()
                .find(|e| text_of(e).trim() == "审核")
                .expect("有「审核」这个节点")
                .base()
                .id
                .clone();
            editor.selection = vec![b];
        }
        crate::commands::edit::handle_element_delete(
            &mut state,
            crate::engine::dto::DeleteRequest { zoom: 1.0 },
        )
        .unwrap();
        // 之后在别处问了 30 次（不走模型，直接记历史）：带 doc 的那一行被挤出 30 条也不淘汰
        for n in 0..30 {
            let exchange = AiExchange {
                task: AiTask::Help,
                prompt: format!("问{n}"),
                answer: "答".into(),
                doc: None,
                labels: None,
                snapshot: None,
            };
            state
                .db
                .record_ai_exchange(Some(&serde_json::to_string(&exchange).unwrap()))
                .unwrap();
        }
        let shown = history(&mut state);
        assert_eq!(shown.len(), 30, "历史面板照旧 30 条");
        assert!(
            shown.iter().all(|e| e.doc.is_none()),
            "应用过图的那一行已经不在 30 条里"
        );
        {
            let editor = state.editor.as_ref().unwrap();
            let page = active_page(editor).unwrap();
            let note = tombstone_note(&state, &doc, page).unwrap();
            assert!(note.contains("审核"), "墓碑还在：{note}");
        }
    }

    #[test]
    fn the_applied_diagram_is_recognized_by_the_selection_not_by_matching_code() {
        let mut state = EngineState::in_memory();
        let code = "flowchart TD\n  a[\"开始\"] --> b[\"审核\"]";
        let server = record(vec![
            Step::sse(vec![(code, Duration::ZERO)]),
            Step::sse(vec![(code, Duration::ZERO)]),
        ]);
        configure(&mut state, &server);
        handle_doc_new(&mut state, NewDocRequest::default()).unwrap();
        // 页上有两张同码的图：第二张是刚插进去的
        page_with_diagram(&mut state, code);
        let first = state.editor.as_ref().unwrap().selection[0].clone();
        let second = mermaid::handle_mermaid_insert(
            &mut state,
            mermaid::MermaidInsertRequest {
                replace: None,
                code: code.into(),
                zoom: 1.0,
                at: None,
            },
        )
        .unwrap()
        .selection
        .unwrap()
        .ids[0]
            .clone();
        assert_ne!(first, second);
        // Agent 选区落在第二张里、模型回的是同一段代码：原位重生成的是第二张（成员换新 id），
        // 历史记的也是它的所有者——按源码找会认到页上更早的第一张
        let id = start(&mut state, AiTask::Agent);
        assert!(matches!(settle(&mut state, &id), AiReply::Ready { .. }));
        let AiReply::Applied { scene } = apply(&mut state, &id) else {
            panic!("原位重生成应成功");
        };
        let second_now = {
            let selected = scene.selection.unwrap().ids;
            let page = &state.editor.as_ref().unwrap().doc.pages[0];
            let regenerated = owner_within(page, &selected);
            assert_ne!(regenerated, second, "重生成的图换了新 id");
            assert!(
                !page.elements.iter().any(|e| e.base().id == second),
                "第二张的旧成员被换掉"
            );
            assert!(
                page.elements.iter().any(|e| e.base().id == first),
                "第一张没动"
            );
            regenerated
        };
        let entries = history(&mut state);
        let snapshot = entries[0].snapshot.as_ref().expect("应用后带快照");
        assert_eq!(snapshot.owner, second_now, "快照指向选区里的那张");
        assert_ne!(snapshot.owner, first, "不是页上更早的那张");
        assert_eq!(snapshot.code, code);
        assert_eq!(
            entries[0].labels,
            Some(vec!["开始".to_string(), "审核".to_string()])
        );
        // 复制重生成后的那张图：副本的原文随图元重新编号。对副本跑 Agent，快照指向副本
        let copy_owner = {
            let editor = state.editor.as_mut().unwrap();
            let page = &mut editor.doc.pages[0];
            let members: Vec<Element> = page
                .elements
                .iter()
                .filter(|e| {
                    e.base()
                        .mermaid
                        .as_ref()
                        .is_some_and(|m| m.owner == second_now)
                })
                .cloned()
                .collect();
            assert_eq!(members.len(), 3);
            let copy = crate::engine::ops::clone_elements(page, &members, 230., 120.);
            page.elements.extend(copy.clone());
            let owner = owner_within(
                page,
                &copy.iter().map(|e| e.base().id.clone()).collect::<Vec<_>>(),
            );
            assert_ne!(owner, second_now, "副本的来源随图元重新编号");
            editor.selection = copy.iter().map(|e| e.base().id.clone()).collect();
            owner
        };
        let id = start(&mut state, AiTask::Agent);
        assert_eq!(
            state.ai.job.as_ref().unwrap().replace.as_deref(),
            Some(copy_owner.as_str()),
            "选区落在副本里"
        );
        assert!(matches!(settle(&mut state, &id), AiReply::Ready { .. }));
        let AiReply::Applied { scene } = apply(&mut state, &id) else {
            panic!("副本也应原位重生成");
        };
        let copy_now = {
            let selected = scene.selection.unwrap().ids;
            let page = &state.editor.as_ref().unwrap().doc.pages[0];
            let regenerated = owner_within(page, &selected);
            assert_ne!(regenerated, copy_owner);
            assert_ne!(regenerated, first);
            assert_ne!(regenerated, second_now, "原图的那张没被碰");
            assert!(page.elements.iter().any(|e| e.base().id == second_now));
            regenerated
        };
        let entries = history(&mut state);
        assert_eq!(entries[0].snapshot.as_ref().unwrap().owner, copy_now);
        // 套用历史版本（所有者已经不在页上 → 当新图插）：新快照指向刚插入的那张，不是同码的旧图
        let mut entry = entries[0].clone();
        entry.snapshot = Some(AiSnapshot {
            code: code.into(),
            owner: "gone".into(),
        });
        let AiReply::Applied { scene } =
            handle_local_ai(&mut state, AiRequest::ApplyVersion { entry, zoom: 1.0 }).unwrap()
        else {
            panic!("所有者不在时应插入新图");
        };
        let third = {
            let selected = scene.selection.unwrap().ids;
            let page = &state.editor.as_ref().unwrap().doc.pages[0];
            owner_within(page, &selected)
        };
        let entries = history(&mut state);
        assert_eq!(entries[0].snapshot.as_ref().unwrap().owner, third);
        assert_ne!(third, first);
        assert_ne!(third, second_now);
        assert_ne!(third, copy_now);
        // 页上同码的图不止一张：只按源码找的兜底分不清是哪张，就不认
        let page = &state.editor.as_ref().unwrap().doc.pages[0];
        assert!(diagram_with_code(page, code).is_none());
    }

    /// 页面上 id 在 `ids` 里、而且是代码图所有者（原文在它身上）的那个元素。
    fn owner_within(page: &Page, ids: &[String]) -> String {
        page.elements
            .iter()
            .find(|e| {
                e.base()
                    .mermaid
                    .as_ref()
                    .is_some_and(|m| m.owner == e.base().id && ids.contains(&m.owner))
            })
            .map(|e| e.base().id.clone())
            .expect("选区里有一张代码图的所有者")
    }
}
