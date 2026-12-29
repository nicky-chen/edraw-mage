use std::sync::{Arc, Mutex};

use crate::database::Database;
use crate::engine::dto::AppSettings;
use crate::engine::geom::handles::Handle;
use crate::engine::geom::{Bounds, Point};
use crate::engine::history::History;
use crate::engine::layers;
use crate::engine::model::{Document, Element, ElementBase};
use crate::engine::slideshow::Slideshow;
use crate::engine::snap::GuideLine;
use crate::engine::text::SystemFonts;

/// 打开文档的编辑会话：文档 + 撤销历史 + 选择集 + 剪贴板 + 进行中的手势。
#[derive(Debug)]
pub struct Editor {
    pub doc: Document,
    pub(crate) numbers: crate::engine::shape_numbers::ShapeNumbers,
    pub history: History,
    /// 选中的元素 id。加选保留末位主图形，场景输出时另按绘制顺序排列。
    pub selection: Vec<String>,
    /// 有未落库的修改（自动保存后清零）。
    pub dirty: bool,
    /// 应用内剪贴板：复制 / 剪切下来的元素快照，粘贴时整体偏移。
    pub clipboard: Vec<Element>,
    /// 自上次复制以来粘贴的次数：每粘一次偏移多一格，复制 / 剪切后归零。
    pub paste_count: usize,
    /// 进行中的手势（拖动 / 缩放 / 旋转 / 框选 / 连接线）。
    pub gesture: Option<Gesture>,
    pub(crate) gesture_token: String,
    pub(crate) graph: std::cell::RefCell<crate::engine::scene::SceneGraph>,
    pub(crate) scene_base: std::cell::RefCell<Option<crate::engine::render::SceneBase>>,
    pub(crate) render_plan: Option<crate::engine::render::GestureRenderPlan>,
    /// 手势开始前的选择集与脏标记：取消手势（拖动中按 Esc）时一并还原。
    pub gesture_before: Option<(Vec<String>, bool)>,
    /// 正在裁剪的图片（裁剪模式从第一次拖手柄开始、到 `image_crop` 收尾）：两次拖动之间没有
    /// 进行中的手势，但历史里的快照还开着——整段会话落成一步撤销。
    pub crop_session: Option<String>,
    /// 页面导航的后退 / 前进栈：跨页跳转用，不进撤销栈。
    pub nav: NavHistory,
    /// 只读查看模式（会话级）：改文档的命令一律空变更；选项、缩放平移、切页与放映照常。
    /// 换文档会重建编辑器，即恢复可写。
    pub read_only: bool,
    /// 仅在本视图隐藏的图层（会话级，`None` 是默认层）：不进文档与撤销、不落库。改它时同步到
    /// 每页的临时字段（`Page.view_hidden_layers`），只在编辑画布（渲染、拾取、吸附、全选、
    /// 内容范围）生效；放映与导出照文档的显隐。换文档会重建编辑器，隐藏集合清空。
    pub view_hidden_layers: Vec<Option<String>>,
    /// 钻取视图当前进入的组（会话级视图状态）：只渲染 / 拾取该组成员与组内连接线，不进撤销与落库；
    /// 换页、换文档或 `view_drill` 退出时清掉。
    pub drill: Option<String>,
    /// 吸附命中的参考线（手势帧里更新，手势结束清空）。
    pub guides: Vec<GuideLine>,
    /// 连接线手势当前的吸附目标元素的胶点（手势帧里更新，手势结束清空）。
    pub snap_glue: Vec<Point>,
    /// 当前文档的自定义放映方案（文档级设置）：随文档落库，不进撤销栈。打开文档时装进来，
    /// `slideshow_save` / `slideshow_remove` 改它并立刻落库。
    pub slideshows: Vec<Slideshow>,
}

impl Editor {
    pub fn new(mut doc: Document) -> Self {
        // 打开文档的入口只有这一个：进来先把每一页按层校正一遍（元素按层归位、当前层可用），
        // 从库里读回来的、别的途径进来的文档都保证满足图层约定（见 `engine::layers`）
        for page in &mut doc.pages {
            layers::normalize(page);
            crate::engine::tree::refresh_folds(page);
        }
        let mut numbers = crate::engine::shape_numbers::ShapeNumbers::default();
        numbers.update(&mut doc);
        let mut history = History::new();
        if crate::engine::flow_routing::initialize(&mut doc) {
            // 第一次编辑时连同旧模板的端口一起落库。只打开时不写回。
            history.revision = Some(crate::engine::history::Revision::Document);
        }
        Self {
            doc,
            numbers,
            history,
            selection: Vec::new(),
            dirty: false,
            clipboard: Vec::new(),
            paste_count: 0,
            gesture: None,
            gesture_token: String::new(),
            graph: Default::default(),
            scene_base: Default::default(),
            render_plan: None,
            gesture_before: None,
            crop_session: None,
            nav: NavHistory::default(),
            read_only: false,
            view_hidden_layers: Vec::new(),
            drill: None,
            guides: Vec::new(),
            snap_glue: Vec::new(),
            slideshows: Vec::new(),
        }
    }

    /// 带上文档保存过的自定义放映方案（新文档没有）。
    pub fn with_slideshows(mut self, plans: Vec<Slideshow>) -> Self {
        self.slideshows = plans;
        self
    }

    /// 撤销栈最多留多少步（「选项」里的撤销层数）：在设置改了之前打开的文档也按打开时的值走，
    /// 所以开文档时要带一次。
    pub fn with_history_limit(mut self, limit: usize) -> Self {
        self.history.set_limit(limit);
        self
    }
}

/// 跨页导航的后退 / 前进栈（页面 id）：切页（含点页面链接）把换之前的那一页压进 `back`，
/// `nav_back` / `nav_forward` 自己切页不压栈。会话级（换文档重建编辑器）、不进撤销栈、不落库。
#[derive(Debug, Default, Clone)]
pub struct NavHistory {
    pub back: Vec<String>,
    pub forward: Vec<String>,
}

/// 导航栈最多记这么多页：更早的丢掉。
pub const NAV_LIMIT: usize = 50;

impl NavHistory {
    /// 换到新页：换之前那一页进后退栈，前进栈作废。
    pub fn push(&mut self, from: &str) {
        if self.back.last().is_some_and(|last| last == from) {
            return;
        }
        self.back.push(from.to_string());
        if self.back.len() > NAV_LIMIT {
            self.back.remove(0);
        }
        self.forward.clear();
    }

    /// 栈里还有没被删掉的页吗（`nav_back` / `nav_forward` 会跳过已经删掉的页）。
    fn reachable(stack: &[String], pages: &[crate::engine::model::Page]) -> bool {
        stack
            .iter()
            .any(|id| pages.iter().any(|page| page.id == *id))
    }
    pub fn can_back(&self, doc: &crate::engine::model::Document) -> bool {
        Self::reachable(&self.back, &doc.pages)
    }
    pub fn can_forward(&self, doc: &crate::engine::model::Document) -> bool {
        Self::reachable(&self.forward, &doc.pages)
    }
}

/// 进行中的手势。手势开始时快照参与元素的原始状态，更新帧按原始值 + 当前指针重算
///（不是累加增量，指针乱序到达也不会漂移）。
#[derive(Debug, Clone)]
pub enum Gesture {
    /// 拖动选中元素（锚点 = 指针起点；吸附只算平移修正）。
    /// `bounds` 是参与元素的呈现包围盒（吸附按它算，连接线取路线包围盒）。
    Move {
        anchor: Point,
        originals: Vec<Element>,
        // 起手时的完整选择集只有连接线，才允许独立移动并脱开端点。
        wires_only: bool,
        // 与 originals 一一对应。起手时确定，逐帧不重建端点和组的索引。
        axes: Vec<[bool; 2]>,
        bounds: Bounds,
        limits: Option<crate::engine::ops::MovementLimits>,
        // 即时预览是一层整体位移，只能提前画全体共同可动的轴。
        preview_pointer: Option<Bounds>,
        containers: Option<std::sync::Arc<crate::engine::containers::DropPlan>>,
        /// 推挤移动：拖动时把被新外框压到的其他元素沿重叠较小的轴推开。
        spring: bool,
        /// 上一帧被推开的元素与它们的原始快照：下一帧先复原再按新位置重算。
        pushed: Vec<(String, Element)>,
    },
    /// 按手柄缩放：单个形状 / 文本沿自身的边伸缩（旋转过的也是），选了多个时整组按选区框缩放。
    /// `originals` 是跟着走的未锁定元素（形状、文本，以及有自由端点 / 拐点的连接线）；
    /// `frame` 是选区里全部元素的呈现几何——手柄就画在它们的外包上，缩放的基准和它是
    /// 同一个框才不会一上手就跳。
    /// `grab_offset` 是按下时指针相对「手柄对应的选区角 / 边中点」的偏移：手柄画在选区
    /// 外侧，缩放按「指针 − 偏移」贴回，按住手柄不动就不会改动尺寸。
    Resize {
        area: Option<Bounds>,
        handle: Handle,
        limits: crate::engine::geom::resize::ResizeLimits,
        originals: Vec<Element>,
        frame: Vec<ElementBase>,
        grab_offset: Point,
    },
    /// 绕选区中心旋转（Shift = 15° 步进）。
    Rotate {
        area: Option<Bounds>,
        center: Point,
        originals: Vec<Element>,
        start_angle: f64,
    },
    /// 框选（start = 固定角，current = 当前指针）。`nested` 是嵌套选择：框到组成员只选成员。
    Marquee {
        start: Point,
        current: Point,
        nested: bool,
        lasso: Option<Vec<Point>>,
        contains: bool,
    },
    /// 新拉一条连接线：手势开始时就把它插进页面（`id`），起点固定，终点跟指针。
    /// `plain` 是线条工具画的直线：终点不钉到图形上。
    Connect {
        id: String,
        plain: bool,
        /// 自由曲线收尾时要不要做高斯平滑（起手时按 `AppSettings.freehand_smoothing` 记下）。
        smooth: bool,
        /// 收尾时先试手绘识别（铅笔工具开着「手绘识别」时随起手请求带来）。
        recognize: bool,
    },
    /// 拖已有连接线的一端（`start_side` 为真是起点端），另一端不动。
    Endpoint { id: String, start_side: bool },
    /// 拖连接线的拐点：`index` 指向拐点数组（新增的拐点在手势开始时已插入）。
    /// `grab_offset` 是按下时指针相对拐点的偏移：拐点按「指针 − 偏移」走，在线条旁边起拖
    /// （拾取容差内）拐点从线上的投影点起跟手，不先跳到指针上。
    Bend {
        id: String,
        index: usize,
        grab_offset: Point,
    },
    RouteEdit {
        id: String,
        drag: crate::engine::routing::edit::RouteDrag,
    },
    /// 在局部坐标中绘制、移动或缩放图形文字框。
    TextBlock {
        id: String,
        original: Option<Bounds>,
        anchor: Point,
        frame: Bounds,
        create: bool,
        handle: Option<Handle>,
    },
    /// 拖动图形上第 `index` 个自定义连接点（连接点工具）：`id` 是图形。`grab_offset` 同拐点，
    /// 连接点按「指针 − 偏移」走，按在标记的边上起拖不跳。
    Port {
        id: String,
        index: usize,
        grab_offset: Point,
    },
    /// 拖图片的裁剪手柄：`from` 是这一拖开始时的裁剪区（没裁剪时是整张图），`anchor` 是按下点
    /// 在图片里的比例坐标（按「指针 − 按下点」的位移推边，贴着手柄起拖不跳）。只改 `crop`。
    Crop {
        id: String,
        handle: Handle,
        from: crate::engine::model::CropRect,
        anchor: Point,
    },
}

/// 编辑器后端的全部可变状态。命令处理函数只拿得到它、不碰 `AppHandle`，
/// 这样桌面 IPC 与浏览器联调桥才能共用同一份处理函数。
pub struct EngineState {
    pub editor: Option<Editor>,
    /// 最后一个标签关闭后暂存剪贴板，打开文档时移交给新编辑器。
    parked_clipboard: Vec<Element>,
    pub db: Database,
    /// 文本排版的系统字体度量。构造便宜（不扫盘），首个度量请求才建索引。
    pub fonts: SystemFonts,
    /// 导入进来的符号包落到这个目录，下次启动时装载（桌面端是应用数据目录下的 `stencils/`）；
    /// `None` 表示没配目录，导入的包只在本次运行里有效。
    pub stencils_dir: Option<std::path::PathBuf>,
    /// 应用级设置（「选项」对话框）的缓存：打开库时读一次，`app_settings_set` 写库后刷新。
    /// 新建文字 / 图形 / 连接线 / 页面的默认值、撤销层数、场景下发的 `text_defaults` 都从这里取。
    pub settings: AppSettings,
    pub ai: crate::commands::ai::LocalAi,
}

impl EngineState {
    /// 仅在切换成功时移交剪贴板。每个新编辑器的历史和粘贴偏移各自从零开始。
    pub fn switch_editor(&mut self, mut next: Option<Editor>) {
        if let Some(current) = self.editor.as_mut() {
            self.parked_clipboard = std::mem::take(&mut current.clipboard);
        }
        if let Some(editor) = next.as_mut() {
            editor.clipboard = std::mem::take(&mut self.parked_clipboard);
        }
        self.editor = next;
    }

    pub fn new(db: Database) -> Self {
        match db.library_packs() {
            Ok(packs) => {
                for json in packs {
                    use crate::engine::stencil;
                    match stencil::StencilPack::parse(&json) {
                        Ok(pack) if pack.source.id.starts_with(stencil::LOCAL_PREFIX) => {
                            if let Err(error) = stencil::register(pack) {
                                log::warn!("装载本地库失败 {error}");
                            }
                        }
                        _ => log::warn!("忽略无效本地符号库"),
                    }
                }
            }
            Err(error) => log::warn!("读取本地符号库失败 {error}"),
        }
        // 设置读一次就缓存在状态里。读不出来（库坏了）先按默认值走并在日志里报出来，不让应用
        // 起不来：坏掉的键在读取里已经各自退回默认值，能走到这里的只剩表本身读不了的硬错误。
        let settings = db.load_app_settings().unwrap_or_else(|err| {
            log::warn!("读取应用设置失败，暂按默认值: {err}");
            AppSettings::default()
        });
        Self {
            editor: None,
            parked_clipboard: Vec::new(),
            db,
            fonts: SystemFonts::new(),
            stencils_dir: None,
            settings,
            ai: Default::default(),
        }
    }

    /// 指定导入的符号包落在哪个目录。
    pub fn with_stencils_dir(mut self, dir: impl Into<std::path::PathBuf>) -> Self {
        self.stencils_dir = Some(dir.into());
        self
    }

    /// 内存库版：单测用，联调桥没指定 `--db` 时也用它，每次启动都是干净现场。
    pub fn in_memory() -> Self {
        Self::new(Database::open_in_memory().expect("SQLite 内存库不应打开失败"))
    }
}

/// 引擎状态在 Tauri IPC 与桌面端自带的 WebUI HTTP 服务之间共享：两边拿到的是同一个 `Arc`。
pub type SharedState = Arc<Mutex<EngineState>>;
