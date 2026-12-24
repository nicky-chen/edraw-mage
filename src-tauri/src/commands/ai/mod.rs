//! 本地任务一次只保留一个候选结果。生成线程只持有输入和独立的结果槽。
mod client;
use crate::{
    commands::{active_page, arrange, doc, image, mermaid, style},
    engine::{
        dto::{AppSettings, ClipboardImportRequest, NewDocRequest, SceneDto, TextCommitRequest},
        layers,
        model::{new_id, Element, Page},
        protection::ProtectionAspect,
    },
    error::{AppError, AppResult},
    store::{EngineState, SharedState},
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};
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
        result,
        preview,
        worker,
        recorded: false,
    });
    Ok(AiReply::Pending { id, partial: None })
}
fn poll(state: &mut EngineState, id: String) -> AppResult<AiReply> {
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
    if !job.recorded && job.task != AiTask::Probe {
        let exchange = AiExchange {
            task: job.task,
            prompt: job.prompt.clone(),
            answer: if job.task.picture() {
                String::new()
            } else {
                answer.clone()
            },
        };
        state
            .db
            .record_ai_exchange(Some(&serde_json::to_string(&exchange)?))?;
        job.recorded = true;
    }
    let original = job.original.clone();
    let diagram = if job.task.diagram() {
        if state.settings != job.settings {
            return Ok(fail("conflict"));
        }
        let parsed = mermaid::handle_mermaid_parse(
            state,
            mermaid::MermaidParseRequest {
                code: answer.clone(),
            },
        )?;
        if parsed.issues.is_empty()
            && parsed
                .preview
                .as_ref()
                .is_some_and(|page| !page.items.is_empty() && page.items.len() <= 500)
        {
            Some(Box::new(parsed))
        } else {
            state.ai.job = None;
            return Ok(AiReply::Ready {
                id,
                answer,
                original,
                diagram: Some(Box::new(mermaid::MermaidParseResult {
                    issues: parsed.issues,
                    preview: None,
                })),
            });
        }
    } else {
        None
    };
    Ok(AiReply::Ready {
        id,
        answer,
        original,
        diagram,
    })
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
        Diagram | Agent => mermaid::handle_mermaid_insert(
            state,
            mermaid::MermaidInsertRequest {
                replace: None,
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
