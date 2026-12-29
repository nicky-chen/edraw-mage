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
        matches!(self, Self::Diagram | Self::Agent)
    }
}
#[derive(Serialize, Deserialize, TS)]
#[ts(export, export_to = "../../src/lib/types/bindings/AiExchange.ts")]
pub struct AiExchange {
    task: AiTask,
    prompt: String,
    answer: String,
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
    preview: Arc<std::sync::Mutex<String>>,
    result: Arc<OnceLock<Result<String, &'static str>>>,
    worker: tauri::async_runtime::JoinHandle<()>,
    recorded: bool,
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

/// 画布上下文：当前页上的节点（编成 N1、N2 …，带种类与文字）与它们之间的连线，给 Agent 当参考。
/// 空页面不给；藏着的层里的不算；多了截断。
fn page_context(page: &Page) -> Option<String> {
    let visible = |e: &&Element| !layers::is_hidden(page, e);
    let mut alias: std::collections::HashMap<&str, usize> = std::collections::HashMap::new();
    let mut nodes = Vec::new();
    for e in page.elements.iter().filter(visible) {
        if matches!(e, Element::Connector(_)) || nodes.len() >= CONTEXT_NODES {
            continue;
        }
        let kind = match e {
            Element::Shape(_) => "shape",
            Element::Text(_) => "text",
            Element::Image(_) => "image",
            Element::Connector(_) => unreachable!(),
        };
        alias.insert(e.base().id.as_str(), nodes.len() + 1);
        nodes.push(format!(
            "N{} {kind} \"{}\"",
            nodes.len() + 1,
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
        "Nodes [id kind \"label\"]: {}\nEdges: {}",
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
    // 否则把页面上现有的节点与连线列给它当参考
    let mut replace = None;
    if task == Agent {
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
                    message
                        .push_str("\n\nCurrent diagram source (Mermaid), the thing to change:\n");
                    message.push_str(&code);
                }
                None => {
                    if let Some(context) = page_context(&s.page) {
                        message.push_str("\n\nExisting page on the canvas, for reference:\n");
                        message.push_str(&context);
                    }
                }
            }
        }
    }
    if message.len() > 90000 {
        return Ok(fail("size"));
    }
    let input = client::Input {
        config,
        key: state.ai.key.clone(),
        task,
        prompt: message,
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
        result,
        preview,
        worker,
        recorded: false,
    });
    Ok(AiReply::Pending { id, partial: None })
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
            return Ok(AiReply::Pending { id, partial });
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
            }
            return Ok(AiReply::Pending { id, partial: None });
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
                })),
                fixes,
            });
        }
        if !recorded && task != AiTask::Probe {
            state
                .db
                .record_ai_exchange(Some(&serde_json::to_string(&AiExchange {
                    task,
                    prompt: prompt_of(state, &id),
                    answer: code.clone(),
                })?))?;
            if let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) {
                job.recorded = true;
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
        };
        state
            .db
            .record_ai_exchange(Some(&serde_json::to_string(&exchange)?))?;
        if let Some(job) = state.ai.job.as_mut().filter(|j| j.id == id) {
            job.recorded = true;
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
    if new_document {
        doc::handle_doc_new(
            state,
            NewDocRequest {
                template: None,
                title: Some(job.prompt.chars().take(50).collect()),
            },
        )?;
    }
    let scene = match task {
        // Agent 的选区在一张 Mermaid 图里：结果原位重生成（手工改过的地方留着）；其余插成新图
        Diagram | Agent => mermaid::handle_mermaid_insert(
            state,
            mermaid::MermaidInsertRequest {
                replace: if new_document { None } else { replace },
                code: answer,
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
    }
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

    /// 轮询到出结果为止（连不上的地址很快就失败）。
    fn settled(state: &mut EngineState, id: &str) -> AiReply {
        for _ in 0..200 {
            match handle_local_ai(state, AiRequest::Poll { id: id.into() }).unwrap() {
                AiReply::Pending { .. } => std::thread::sleep(std::time::Duration::from_millis(10)),
                reply => return reply,
            }
        }
        panic!("任务一直没收场");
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
        assert!(
            job.input
                .prompt
                .contains("flowchart TD\n  a[Start] --> b[Finish]"),
            "原文交给了模型：{}",
            job.input.prompt
        );
        assert!(job.input.prompt.contains("加一步审核"));
        assert_eq!(job.attempt, 0);
        // 空选区：没有原文可带，只列页面上的节点与连线；图示制作不带上下文
        state.editor.as_mut().unwrap().selection.clear();
        let _ = started(&mut state, AiTask::Agent);
        let job = state.ai.job.as_ref().unwrap();
        assert!(job.replace.is_none());
        assert!(job.input.prompt.contains("Existing page on the canvas"));
        assert!(job.input.prompt.contains("N1 shape \"Start\""));
        let _ = started(&mut state, AiTask::Diagram);
        assert!(!state
            .ai
            .job
            .as_ref()
            .unwrap()
            .input
            .prompt
            .contains("Existing page"));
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
            context.contains("Nodes [id kind \"label\"]: N1 shape \"\"; N2 shape \"\""),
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
}
