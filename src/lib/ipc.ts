import type { VerticalDraft } from "@/lib/types/bindings/VerticalDraft";
import type { ViewDrillRequest } from "@/lib/types/bindings/ViewDrillRequest";
import type { VectorTextRun } from "@/lib/types/bindings/VectorTextRun";
import type { StyleDefaultRequest } from "@/lib/types/bindings/StyleDefaultRequest";
import type { TemplateInsertRequest } from "@/lib/types/bindings/TemplateInsertRequest";
import type { ProjectRequest } from "@/lib/types/bindings/ProjectRequest";
import type { ProjectReply } from "@/lib/types/bindings/ProjectReply";
import type { LayoutPlan } from "@/lib/types/bindings/LayoutPlan";
import type { LayoutPreview } from "@/lib/types/bindings/LayoutPreview";
import type { AiReply } from "@/lib/types/bindings/AiReply";
import type { AiRequest } from "@/lib/types/bindings/AiRequest";
import type { UpdaterSnapshot } from "@/lib/types/bindings/UpdaterSnapshot";
// 与后端通信的唯一入口。
//
// 桌面端（Tauri 壳）走 IPC；普通浏览器里走联调桥——`pnpm dev:webui` 在同源提供页面与
// `POST /ipc/:command`。两条通道的入参、返回值、错误格式完全一致，业务代码不必区分。
// 导出与原生画布（`export_svg` / `export_pdf` / `native_canvas`）：回的是原始字节而不是 JSON
// （桌面端是 `tauri::ipc::Response`，联调桥是 `application/octet-stream` 的响应体）。
//
// 新增命令：Rust 侧写好命令与联调桥路由后，在这里加一个带类型的包装函数；
// 类型一律从 `@/lib/types/bindings` 导入（ts-rs 生成），不要手写。

import { invoke, isTauri } from "@tauri-apps/api/core";

import type { AppInfo } from "@/lib/types/bindings/AppInfo";
import type { PageStats } from "@/lib/types/bindings/PageStats";
import type { AppSettings } from "@/lib/types/bindings/AppSettings";
import type { ArrangeRequest } from "@/lib/types/bindings/ArrangeRequest";
import type { ClipboardImportRequest } from "@/lib/types/bindings/ClipboardImportRequest";
import type { AssetRequest } from "@/lib/types/bindings/AssetRequest";
import type { AssetUploadRequest } from "@/lib/types/bindings/AssetUploadRequest";
import type { UploadedAsset } from "@/lib/types/bindings/UploadedAsset";
import type { ClipboardRequest } from "@/lib/types/bindings/ClipboardRequest";
import type { SelectionKindRequest } from "@/lib/types/bindings/SelectionKindRequest";
import type { ConnectedInsertRequest } from "@/lib/types/bindings/ConnectedInsertRequest";
import type { ConnectorInsertRequest } from "@/lib/types/bindings/ConnectorInsertRequest";
import type { DeleteRequest } from "@/lib/types/bindings/DeleteRequest";
import type { DocCloseRequest } from "@/lib/types/bindings/DocCloseRequest";
import type { DocCloseResult } from "@/lib/types/bindings/DocCloseResult";
import type { DocOpenRequest } from "@/lib/types/bindings/DocOpenRequest";
import type { DocOpenResult } from "@/lib/types/bindings/DocOpenResult";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import type { DocSetTagsRequest } from "@/lib/types/bindings/DocSetTagsRequest";
import type { DocThumbnailRequest } from "@/lib/types/bindings/DocThumbnailRequest";
import type { ScratchAddRequest } from "@/lib/types/bindings/ScratchAddRequest";
import type { ScratchItem } from "@/lib/types/bindings/ScratchItem";
import type { ScratchPutRequest } from "@/lib/types/bindings/ScratchPutRequest";
import type { ScratchRemoveRequest } from "@/lib/types/bindings/ScratchRemoveRequest";
import type { ElementIdRequest } from "@/lib/types/bindings/ElementIdRequest";
import type { ElementLinkSetRequest } from "@/lib/types/bindings/ElementLinkSetRequest";
import type { ElementNoteSetRequest } from "@/lib/types/bindings/ElementNoteSetRequest";
import type { ElementTooltipSetRequest } from "@/lib/types/bindings/ElementTooltipSetRequest";
import type { GestureBeginRequest } from "@/lib/types/bindings/GestureBeginRequest";
import type { SceneInteraction } from "@/lib/types/bindings/SceneInteraction";
import type { GestureFrame } from "@/lib/types/bindings/GestureFrame";
import type { GestureFrameRequest } from "@/lib/types/bindings/GestureFrameRequest";
import type { GesturePoint } from "@/lib/types/bindings/GesturePoint";
import type { HistoryJumpRequest } from "@/lib/types/bindings/HistoryJumpRequest";
import type { ImageAsset } from "@/lib/types/bindings/ImageAsset";
import type { ImageReadFileRequest } from "@/lib/types/bindings/ImageReadFileRequest";
import type { ImageBatchRequest } from "@/lib/types/bindings/ImageBatchRequest";
import type { ImageCropRequest } from "@/lib/types/bindings/ImageCropRequest";
import type { ImageReplaceRequest } from "@/lib/types/bindings/ImageReplaceRequest";
import type { InsertShapeRequest } from "@/lib/types/bindings/InsertShapeRequest";
import type { InsertImageRequest } from "@/lib/types/bindings/InsertImageRequest";
import type { LayerAddRequest } from "@/lib/types/bindings/LayerAddRequest";
import type { LayerIdRequest } from "@/lib/types/bindings/LayerIdRequest";
import type { LayerMoveElementsRequest } from "@/lib/types/bindings/LayerMoveElementsRequest";
import type { LayerRenameRequest } from "@/lib/types/bindings/LayerRenameRequest";
import type { LayerReorderRequest } from "@/lib/types/bindings/LayerReorderRequest";
import type { LayerSetRequest } from "@/lib/types/bindings/LayerSetRequest";
import type { LinkOpenRequest } from "@/lib/types/bindings/LinkOpenRequest";
import type { MarqueeRequest } from "@/lib/types/bindings/MarqueeRequest";
import type { MermaidInsertRequest } from "@/lib/types/bindings/MermaidInsertRequest";
import type { MermaidParseRequest } from "@/lib/types/bindings/MermaidParseRequest";
import type { MermaidParseResult } from "@/lib/types/bindings/MermaidParseResult";
import type { NewDocRequest } from "@/lib/types/bindings/NewDocRequest";
import type { NewFromTemplateRequest } from "@/lib/types/bindings/NewFromTemplateRequest";
import type { OutlineInsertRequest } from "@/lib/types/bindings/OutlineInsertRequest";
import type { OutlineParseResult } from "@/lib/types/bindings/OutlineParseResult";
import type { OutlineTextRequest } from "@/lib/types/bindings/OutlineTextRequest";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { PageRequest } from "@/lib/types/bindings/PageRequest";
import type { ReadOnlyRequest } from "@/lib/types/bindings/ReadOnlyRequest";
import type { BucketFillRequest } from "@/lib/types/bindings/BucketFillRequest";
import type { EraserHitsRequest } from "@/lib/types/bindings/EraserHitsRequest";
import type { PickRequest } from "@/lib/types/bindings/PickRequest";
import type { SavedThemeRequest } from "@/lib/types/bindings/SavedThemeRequest";
import type { SavedTheme } from "@/lib/types/bindings/SavedTheme";
import type { SavedStyleRequest } from "@/lib/types/bindings/SavedStyleRequest";
import type { QuickStyleCatalog } from "@/lib/types/bindings/QuickStyleCatalog";
import type { QrCodeDto } from "@/lib/types/bindings/QrCodeDto";
import type { QrCodeRequest } from "@/lib/types/bindings/QrCodeRequest";
import type { QuickStyleRequest } from "@/lib/types/bindings/QuickStyleRequest";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import type { Point } from "@/lib/types/bindings/Point";
import type { PortsEditRequest } from "@/lib/types/bindings/PortsEditRequest";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { SceneRequest } from "@/lib/types/bindings/SceneRequest";
import type { SlideshowRemoveRequest } from "@/lib/types/bindings/SlideshowRemoveRequest";
import type { SlideshowSaveRequest } from "@/lib/types/bindings/SlideshowSaveRequest";
import type { SlideshowSummary } from "@/lib/types/bindings/SlideshowSummary";
import type { TextFindRequest } from "@/lib/types/bindings/TextFindRequest";
import type { TextHit } from "@/lib/types/bindings/TextHit";
import type { TextReplaceRequest } from "@/lib/types/bindings/TextReplaceRequest";
import type { SelectionNeighborRequest } from "@/lib/types/bindings/SelectionNeighborRequest";
import type { SelectionSetRequest } from "@/lib/types/bindings/SelectionSetRequest";
import type { StyleCopyRequest } from "@/lib/types/bindings/StyleCopyRequest";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";
import type { StencilImportReport } from "@/lib/types/bindings/StencilImportReport";
import type { StencilImportRequest } from "@/lib/types/bindings/StencilImportRequest";
import type { SymbolRemoveRequest } from "@/lib/types/bindings/SymbolRemoveRequest";
import type { SymbolSaveReport } from "@/lib/types/bindings/SymbolSaveReport";
import type { SymbolSaveRequest } from "@/lib/types/bindings/SymbolSaveRequest";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { TableInsertRequest } from "@/lib/types/bindings/TableInsertRequest";
import type { TemplateCatalog } from "@/lib/types/bindings/TemplateCatalog";
import type { TemplateCatalogRequest } from "@/lib/types/bindings/TemplateCatalogRequest";
import type { ThemeRequest } from "@/lib/types/bindings/ThemeRequest";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import type { TextCommitRequest } from "@/lib/types/bindings/TextCommitRequest";
import type { TextInsertRequest } from "@/lib/types/bindings/TextInsertRequest";
import type { TextStyleRequest } from "@/lib/types/bindings/TextStyleRequest";
import type { CanvasRequest } from "@/lib/types/bindings/CanvasRequest";
import type { ExportDxfRequest } from "@/lib/types/bindings/ExportDxfRequest";
import type { ExportPdfRequest } from "@/lib/types/bindings/ExportPdfRequest";
import type { ExportSvgRequest } from "@/lib/types/bindings/ExportSvgRequest";
import type { FileSaveRequest } from "@/lib/types/bindings/FileSaveRequest";
import type { FileSaveResult } from "@/lib/types/bindings/FileSaveResult";
import type { TileSummary } from "@/lib/types/bindings/TileSummary";

/** 后端错误。`code` 对应 Rust `AppError::code()`，`message` 可直接展示。 */
export class IpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "IpcError";
    this.code = code;
  }
}

/** 两条通道的错误形态归一：后端的 `{ code, message }` 原样保留，其余一律算 unknown。 */
function toIpcError(raw: unknown): IpcError {
  if (raw instanceof IpcError) return raw;
  if (typeof raw === "object" && raw !== null && "code" in raw && "message" in raw) {
    const { code, message } = raw as { code: unknown; message: unknown };
    if (typeof code === "string" && typeof message === "string") {
      return new IpcError(code, message);
    }
  }
  // Error 取 message（`String(err)` 会带上 "TypeError: " 这类前缀，不该展示给用户）。
  const message = raw instanceof Error ? raw.message : String(raw);
  return new IpcError("unknown", message);
}

/** 联调桥通道：同源 `POST /ipc/:command`，请求体就是 Tauri `invoke` 的参数对象。 */
async function callBridge<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/ipc/${encodeURIComponent(command)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args ?? {}),
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toIpcError(payload ?? new Error(`HTTP ${response.status}`));
  }
  // 读取被中断和合法的 JSON null 必须区分，前者交给调用方的失败与重试流程。
  return response.json();
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return isTauri() ? await invoke<T>(command, args) : await callBridge<T>(command, args);
  } catch (error) {
    throw toIpcError(error);
  }
}

/** 客户端版本与平台。 */
export function getAppInfo(): Promise<AppInfo> {
  return call<AppInfo>("app_info");
}

/** 新建文档（暂只支持空白模板），返回初始场景。 */
export function newDocument(
  req: NewDocRequest = { template: null, title: null },
): Promise<SceneDto> {
  return call<SceneDto>("doc_new", { req });
}

/** 从内置模板新建文档（首页的模板卡片），返回初始场景。 */
export function newDocFromTemplate(req: NewFromTemplateRequest): Promise<SceneDto> {
  return call<SceneDto>("doc_new_from_template", { req });
}

/** 拉取当前场景（打开文档、切页、缩放变化后取选中框手柄的最新位置）。 */
export function getScene(zoom: number): Promise<SceneDto> {
  return call<SceneDto>("scene_get", { req: { zoom } satisfies SceneRequest });
}

/** 在页面坐标插入一个基础图形（插入后自动选中）。 */
export function insertShape(req: InsertShapeRequest): Promise<SceneDto> {
  return call<SceneDto>("element_insert", { req });
}

/**
 * 插入一张表：在给定矩形里铺 `rows × cols` 个矩形单元格，全部同一个组、插入后整组选中，
 * 整张表是一步撤销。
 */
export function tableInsert(req: TableInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("table_insert", { req });
}

/** 直接设置选择集（ids 必须都存在）。 */
export function setSelection(req: SelectionSetRequest): Promise<SceneDto> {
  return call<SceneDto>("selection_set", { req });
}

/** 解析大纲文本（不动文档、不需要打开文档）：问题（行号 + 原因）、主题数与预览。 */
export function outlineParse(req: OutlineTextRequest): Promise<OutlineParseResult> {
  return call<OutlineParseResult>("outline_parse", { req });
}

/** 大纲成图：按文本更新一张代码生成的思维导图（`replace` 给来源元素），或在页面空白处插一张新的；一步撤销。 */
export function outlineInsert(req: OutlineInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("outline_insert", { req });
}

/** 方向键选邻近：朝 `direction`（0 = 上，1 = 右，2 = 下，3 = 左）挑最近的可选元素；那个方向没有就什么都不动。 */
export function selectionNeighbor(req: SelectionNeighborRequest): Promise<SceneDto> {
  return call<SceneDto>("selection_neighbor", { req });
}

/** 指针拾取：命中点下的最上层元素；`additive` 为 Shift 加选。 */
export function pickAt(req: PickRequest): Promise<SceneDto> {
  return call<SceneDto>("selection_pick", { req });
}

/** 框选：给定矩形按「碰触」或「完全包含」批量选择。 */
export function marqueeSelect(req: MarqueeRequest): Promise<SceneDto> {
  return call<SceneDto>("selection_marquee", { req });
}

/**
 * 按类型选择：选中当前页上指定种类的未锁定元素（成组的按整组选）。
 * `kinds` 是 `"shape" | "connector" | "text"`，与渲染项的 `kind` 同一组取值。
 */
export function selectByKind(req: SelectionKindRequest): Promise<SceneDto> {
  return call<SceneDto>("selection_by_kind", { req });
}

/** 导出应用内剪贴板的内容（元素数组的 JSON）。系统剪贴板的读写在前端，引擎只经这里把内容交出去。 */
export function clipboardExport(): Promise<string> {
  return call<string>("clipboard_export");
}

/**
 * 把系统剪贴板上的内容交给引擎的剪贴板并粘贴一次：`json` 是 `clipboardExport` 导出的图形数据，
 * `text` 是纯文本（按行拆成文本框，落在 `within` 里）；两者给一个即可。
 */
export function clipboardImport(req: ClipboardImportRequest): Promise<SceneDto> {
  return call<SceneDto>("clipboard_import", { req });
}

/** 删除当前选择集。 */
export function deleteSelection(req: DeleteRequest): Promise<SceneDto> {
  return call<SceneDto>("element_delete", { req });
}

/**
 * 手势开始（移动 / 缩放 / 旋转 / 框选 / 拉线 / 端点 / 拐点）。
 * `copy: true` = 拖出副本：按住 Ctrl / Cmd 在元素上拖动，引擎原地复制所选，被拖的是副本。
 */
export function beginGesture(req: GestureBeginRequest): Promise<SceneDto> {
  return call<SceneDto>("gesture_begin", { req });
}

/**
 * 手势进行中（前端保证同一时刻最多一个在途请求，最新指针位置胜出）。
 * 帧里的修饰状态：`shift` 锁轴 / 等比 / 步进 / 加选，`alt` 中心缩放或临时关吸附，
 * `snap: false` 关吸附——省略的字段按「没按修饰键、照常吸附」处理。
 */
export function updateGesture(req: GesturePoint): Promise<SceneDto> {
  return call<SceneDto>("gesture_update", { req });
}

/** 返回相对起手快照的替换项，代号失效时返回 null。 */
export function updateGestureFrame(req: GestureFrameRequest): Promise<GestureFrame | null> {
  return call<GestureFrame | null>("gesture_frame", { req });
}

/** 复用上一次静止大图，null 表示没有执行请求，可回退整页命令。 */
export function sceneInteraction(req: SceneInteraction): Promise<GestureFrame | null> {
  return call<GestureFrame | null>("scene_interaction", { req });
}

/** 手势结束：按这一帧（含修饰键）落位并生成一条撤销记录。 */
export function endGesture(req: GesturePoint): Promise<SceneDto> {
  return call<SceneDto>("gesture_end", { req });
}

/** 手势取消（拖动中按 Esc）：文档回到手势开始时的样子，不入撤销栈。 */
export function cancelGesture(zoom: number): Promise<SceneDto> {
  return call<SceneDto>("gesture_cancel", { req: { zoom } satisfies SceneRequest });
}

/** 撤销一步。 */
export function undoScene(zoom: number): Promise<SceneDto> {
  return call<SceneDto>("undo", { req: { zoom } satisfies SceneRequest });
}

/** 重做一步。 */
export function redoScene(zoom: number): Promise<SceneDto> {
  return call<SceneDto>("redo", { req: { zoom } satisfies SceneRequest });
}

/**
 * 一次撤销多步（撤销下拉里点某一行）：退掉的步骤原样进重做栈，之后能一步步重做回去，也能再一次跳回来。
 * 比可撤销的步数多就到头为止；没有可撤销的时不报错、文档不动。
 */
export function undoToScene(req: HistoryJumpRequest): Promise<SceneDto> {
  return call<SceneDto>("undo_to", { req });
}

/** 一次重做多步（重做下拉里点某一行）；与 `undoToScene` 对称。 */
export function redoToScene(req: HistoryJumpRequest): Promise<SceneDto> {
  return call<SceneDto>("redo_to", { req });
}

/** 插入文本框（空内容，插入后自动选中；双击开始输入）。`style` 给了就带上这份预置的样式。 */
export function insertText(req: TextInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("text_insert", { req });
}

/** 按两端坐标插入连接线；端点落在元素上时后端钉到最近的胶点。 */
export function connectorInsert(req: ConnectorInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("connector_insert", { req });
}

/** 「+」快速添加：在来源图形的某个胶点外侧插入相连的新图形。 */
export function connectedShapeInsert(req: ConnectedInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("connected_shape_insert", { req });
}

/** 全选当前页的未锁定元素（成组的按整组选）。 */
export function selectAllElements(zoom: number): Promise<SceneDto> {
  return call<SceneDto>("selection_all", { req: { zoom } satisfies SceneRequest });
}

/** 排列类操作（微调 / 层级 / 翻转 / 旋转 / 锁定 / 组合 / 对齐分布），作用于当前选择集。 */
export function arrangeElements(req: ArrangeRequest): Promise<SceneDto> {
  return call<SceneDto>("arrange", { req });
}

export function savedThemes(req: SavedThemeRequest): Promise<SavedTheme[]> {
  return call<SavedTheme[]>("saved_themes", { req });
}

export function savedStyles(req: SavedStyleRequest): Promise<QuickStyleCatalog> {
  return call<QuickStyleCatalog>("saved_styles", { req });
}

/** 某个主题的快速样式（图形 / 连接线 / 文本框三类）；没给主题时是默认主题。 */
export function quickStyleCatalog(
  req: QuickStyleRequest = { theme: null },
): Promise<QuickStyleCatalog> {
  return call<QuickStyleCatalog>("quick_style_catalog", { req });
}

/** 复制 / 剪切 / 粘贴 / 再制。给了 `at`（「粘贴到此处」）就把剪贴板内容的包围盒中心放到那个点上。 */ export function clipboardAction(
  req: ClipboardRequest,
): Promise<SceneDto> {
  return call<SceneDto>("clipboard", { req });
}

/** 对当前选择集改样式（只改给出的字段）。 */
export function setElementStyle(req: StyleRequest): Promise<SceneDto> {
  return call<SceneDto>("element_style_set", { req });
}

/** 对当前选择集里带文字的元素改文字样式。 */
export function setTextStyleOf(req: TextStyleRequest): Promise<SceneDto> {
  return call<SceneDto>("text_style_set", { req });
}

/** 提交某个元素的文字内容（双击编辑后）。 */
export function commitElementText(req: TextCommitRequest): Promise<SceneDto> {
  return call<SceneDto>("text_commit", { req });
}

/** 页面操作：加页 / 切换 / 重命名 / 删除 / 复制 / 移动。 */
export function pageAction(req: PageRequest): Promise<SceneDto> {
  return call<SceneDto>("page", { req });
}

/** 页面导航：后退 / 前进一页（跨页跳转的后退栈；已删掉的页跳过）。 */
export function navBack(req: SceneRequest): Promise<SceneDto> {
  return call<SceneDto>("nav_back", { req });
}
export function navForward(req: SceneRequest): Promise<SceneDto> {
  return call<SceneDto>("nav_forward", { req });
}

/** 只读查看模式开关（会话级）：开着时改文档的命令一律空变更。 */
export function setReadOnly(req: ReadOnlyRequest): Promise<SceneDto> {
  return call<SceneDto>("set_read_only", { req });
}

/** 组钻取：进入某个组（`group` 为空退出）。会话级视图状态，不改文档。 */
export function viewDrill(req: ViewDrillRequest): Promise<SceneDto> {
  return call<SceneDto>("view_drill", { req });
}

/** 格式刷：把 `source` 的样式套到 `targets`。 */
export function copyStyle(req: StyleCopyRequest): Promise<SceneDto> {
  return call<SceneDto>("style_copy", { req });
}

/** 使用与套用主题一致的引擎结果预览当前页，不改变文档。 */
export function previewTheme(req: ThemeRequest): Promise<PagePreview> {
  return call<PagePreview>("theme_preview", { req });
}

/** 给当前页套用内置主题（按 id）。 */
export function applyTheme(req: ThemeRequest): Promise<SceneDto> {
  return call<SceneDto>("theme_apply", { req });
}

/** 两个目录会直接参与首屏遍历，异常响应不能替换上次成功加载的列表。 */
async function catalogList<T>(command: "theme_catalog" | "symbol_catalog"): Promise<T[]> {
  const rows = await call<T[]>(command);
  if (!Array.isArray(rows)) throw new IpcError("unknown", command);
  return rows;
}

/** 内置主题目录（标识 + 配色）。 */
export function themeCatalog(): Promise<ThemeSummary[]> {
  return catalogList<ThemeSummary>("theme_catalog");
}

/** 内置模板目录（分类 → 子分类 → 模板，带缩略图 SVG 片段）。`zoom` 是缩略图的显示比例，引擎按它定线与文字的粗细。 */
export function insertTemplate(req: TemplateInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("template_insert", { req });
}

export function templateCatalog(req: TemplateCatalogRequest): Promise<TemplateCatalog> {
  return call<TemplateCatalog>("template_catalog", { req });
}

/** 系统里可用的字体族名。 */
export function fontFamilies(): Promise<string[]> {
  return call<string[]>("font_families");
}

/** 应用设置（「选项」对话框）：当前生效的一份；库里没有的项按默认值。 */
export function appSettingsGet(): Promise<AppSettings> {
  return call<AppSettings>("app_settings_get");
}

export function styleDefaultSet(req: StyleDefaultRequest): Promise<AppSettings> {
  return call<AppSettings>("style_default_set", { req });
}

/** 整体写回应用设置并立即生效，返回最终生效的一份（越界的值会被夹到合法范围）。 */
export function appSettingsSet(settings: AppSettings): Promise<AppSettings> {
  return call<AppSettings>("app_settings_set", { settings });
}

/** 全部页面的渲染结果（幻灯片演示 / 页面预览）：只读，不切页。 */
export function pagesRender(printing = false): Promise<PagePreview[]> {
  return call<PagePreview[]>("pages_render", printing ? { printing } : undefined);
}

/** 悬停图形与相邻图形之间已对齐的短线，每项包含两个文档坐标端点。 */
export function hoverGuides(req: ElementIdRequest): Promise<[Point, Point][]> {
  return call<[Point, Point][]>("hover_guides", { req });
}

/** 某个元素的胶点（文档坐标）：「极速连接」时悬浮到图形上直接拉线用。 */
export function gluePointsOf(req: ElementIdRequest): Promise<Point[]> {
  return call<Point[]>("glue_points_get", { req });
}

export function libraryEdit(
  req: import("./types/bindings/LibraryEdit").LibraryEdit,
): Promise<string> {
  return call<string>("library_edit", { req });
}

/** 符号目录（按分类分组，带缩略图路径）：内置符号在前，已装载的符号包各一组排在后面。 */
export function symbolCatalog(): Promise<SymbolGroup[]> {
  return catalogList<SymbolGroup>("symbol_catalog");
}

/** 导入一个符号包（文件的 JSON 文本）：引擎校验、存进符号包目录、登进符号库；同标识的包替换。 */
export function stencilImport(req: StencilImportRequest): Promise<StencilImportReport> {
  return call<StencilImportReport>("stencil_import", { req });
}

/** 把画布上选中的一个图形存成「我的库」里的符号（同名替换）；只认恰好一个图形，其余拒收。 */
export function symbolSave(req: SymbolSaveRequest): Promise<SymbolSaveReport> {
  return call<SymbolSaveReport>("symbol_save", { req });
}

/** 从「我的库」里删掉一个符号（`my_library/<符号>`）；画布上引用它的图形不删。 */
export function symbolRemove(req: SymbolRemoveRequest): Promise<void> {
  return call<void>("symbol_remove", { req });
}

let startupDocument: Promise<SceneDto | null> | undefined;
let startupList: Promise<DocumentMeta[]> | undefined;

/** 读取偏好后，趁语言和界面模块还在加载时启动引擎恢复。由首次会话接管结果和错误。 */
export function preloadDocument() {
  if (startupDocument) return;
  // 两个请求共用引擎锁。先读取轻量的标签列表，避免它排在整页解码之后。
  startupList = call<DocumentMeta[]>("doc_list");
  const restore = () => call<SceneDto | null>("doc_restore", { compact: true, flat: true });
  startupDocument = startupList.then(restore, restore);
  // 模块可能在请求失败后才加载完成，保留原 Promise 让会话照常处理错误。
  void startupDocument.catch(() => {});
}

/** 只消费一次预读，后续恢复重新向引擎取当前文档。 */
export async function restoreDocument(): Promise<SceneDto | null> {
  const pending = startupDocument;
  startupDocument = undefined;
  const scene = await (pending ??
    call<SceneDto | null>("doc_restore", { compact: true, flat: true }));
  return scene ? expandScene(scene) : null;
}

// 只展开 Rust 提供的字段，渲染项的嵌套样式与其他场景快照一样只读。
function expandScene(scene: SceneDto): SceneDto {
  if (!scene.instances) return scene;
  const { instances, items, ...header } = scene;
  const expanded = instances.map((row) => {
    const [slot, id, x, y] = row;
    const bounds =
      row.length === 10 ? { min_x: row[4], min_y: row[5], max_x: row[6], max_y: row[7] } : row[4];
    const number = row.length === 10 ? row[8] : row[5];
    const line = row.length === 10 ? row[9] : row[6];
    const template = items[slot];
    const item = { ...template, id, x, y };
    if (bounds) item.paint_bounds = bounds;
    if (number != null) item.shape_number = number;
    if (line) {
      const [content, x, y, width] = line;
      item.raw_text = content;
      item.text = [{ ...template.text[0], content, x, y, width }];
    }
    return item;
  });
  return { ...header, items: expanded };
}

/**
 * 全部文档的元信息：开着的那几个按打开先后排在前面（标签条），其余跟在后面（「打开」对话框）。
 * @public 文档标签的 IPC 包装先随基线提供，界面接入前还没有调用方（knip 认 @public）。
 */
export function docList(): Promise<DocumentMeta[]> {
  const pending = startupList;
  startupList = undefined;
  return pending ?? call<DocumentMeta[]>("doc_list");
}

/**
 * 切到（或重新打开）一个文档：返回切过去之后的场景与最新的文档列表。
 * @public 同上：界面接入后由标签条 / 「打开」对话框调用。
 */
export async function docOpen(req: DocOpenRequest): Promise<DocOpenResult> {
  const result = await call<DocOpenResult>("doc_open", { req, compact: true, flat: true });
  return { ...result, scene: expandScene(result.scene) };
}

/**
 * 收起一个文档的标签：返回最新的文档列表，以及关的是当前文档时接棒的那一份的场景
 * （关完一个都不剩、或关的不是当前文档时为 null）。
 * @public 同上：界面接入后由标签条调用。
 */
export function docClose(req: DocCloseRequest): Promise<DocCloseResult> {
  return call<DocCloseResult>("doc_close", { req });
}

/** 给一份文档设置标签（文档级元数据，不进撤销栈）；返回最新的文档列表。 */
export function docSetTags(req: DocSetTagsRequest): Promise<DocumentMeta[]> {
  return call<DocumentMeta[]>("doc_set_tags", { req });
}

/** 一份文档首页的只读缩略图（直接读库，不切文档、不动现场）。 */
export function docThumbnail(req: DocThumbnailRequest): Promise<PagePreview> {
  return call<PagePreview>("doc_thumbnail", { req });
}

/** 便签簿列表：存下来的图形片段（元素数与存入时间），新的在前。 */
export function scratchList(): Promise<ScratchItem[]> {
  return call<ScratchItem[]>("scratch_list");
}

/** 把当前选中的图形存进便签簿，返回最新的列表。 */
export function scratchAdd(req: ScratchAddRequest): Promise<ScratchItem[]> {
  return call<ScratchItem[]>("scratch_add", { req });
}

/** 删掉一条便签，返回最新的列表。 */
export function scratchRemove(req: ScratchRemoveRequest): Promise<ScratchItem[]> {
  return call<ScratchItem[]>("scratch_remove", { req });
}

/** 把一条便签贴进当前页（给了 x / y 就落到那个点），一步粘贴撤销。 */
export function scratchPut(req: ScratchPutRequest): Promise<SceneDto> {
  return call<SceneDto>("scratch_put", { req });
}

/** 查找文字：全部页面里带文字的元素（原文在引擎里，排版后的行不能拿它搜）；按页序、元素顺序排。 */
export function textFind(req: TextFindRequest): Promise<TextHit[]> {
  return call<TextHit[]>("text_find", { req });
}

/** 替换文字：一次替换是一步撤销（跨页也是）。返回替换后的场景。 */
export function textReplace(req: TextReplaceRequest): Promise<SceneDto> {
  return call<SceneDto>("text_replace", { req });
}

/** 形状统计：每一页的图形 / 连接线 / 文本框 / 图片个数（只读，不动文档）。 */
export function docStats(): Promise<PageStats[]> {
  return call<PageStats[]>("doc_stats");
}

export function renderVerticalText(req: VerticalDraft): Promise<PickedImage | null> {
  return call<PickedImage | null>("vertical_text_render", { req });
}
export function renderVectorText(req: VectorTextRun[]): Promise<PickedImage | null> {
  return call<PickedImage | null>("vector_text_render", { req });
}

/** 插入图片：内容是 data URL，图片中心落在 (x, y)（页面坐标），插入后自动选中。 */
export function insertImage(req: InsertImageRequest): Promise<SceneDto> {
  return call<SceneDto>("image_insert", { req });
}

/** 替换图片：换掉元素的内容，位置、尺寸、旋转、边框与阴影都不动。 */
export function replaceImages(req: ImageBatchRequest): Promise<SceneDto> {
  return call<SceneDto>("image_replace_batch", { req });
}

export function replaceImage(req: ImageReplaceRequest): Promise<SceneDto> {
  return call<SceneDto>("image_replace", { req });
}

/** 裁剪会话的收尾：`apply` 为真把整段裁剪落成一步撤销，为假整段还原（Esc）。 */
export function imageCrop(req: ImageCropRequest): Promise<SceneDto> {
  return call<SceneDto>("image_crop", { req });
}

/** 只把图片存进资源表（不落元素）：页面背景图这类「引用一张图」的功能先用它拿资源 id。 */
export function assetUpload(req: AssetUploadRequest): Promise<UploadedAsset> {
  return call<UploadedAsset>("asset_upload", { req });
}

/** 按 id 取一个图片资源（字节是 data URL）：画布第一次见到一个图片引用时取，之后按 id 复用。 */
export function assetGet(req: AssetRequest): Promise<ImageAsset> {
  return call<ImageAsset>("asset_get", { req });
}

/** macOS 桌面端的交互式选区。取消时无图片。 */
export function captureScreen(hide: boolean): Promise<PickedImage | null> {
  return call<PickedImage | null>("screen_capture", { hide });
}

/** 桌面端：弹出系统文件对话框选一张图片；用户取消返回 null。浏览器里没有这个命令（页面用自己的文件选择框）。 */
export function pickImageFile(): Promise<PickedImage | null> {
  return call<PickedImage | null>("image_pick_file");
}

/** 桌面端：按路径读一个图片文件（把文件拖进窗口时系统只给得出路径）。浏览器里没有这个命令。 */
export function imageReadFile(req: ImageReadFileRequest): Promise<PickedImage> {
  return call<PickedImage>("image_read_file", { req });
}

/** 加一个图层（放在最上面并设为当前层）：一步撤销，返回新场景。 */
export function layerAdd(req: LayerAddRequest): Promise<SceneDto> {
  return call<SceneDto>("layer_add", { req });
}

/** 删除图层并同时处理内容，默认层不可删除。 */
export function layerRemove(req: LayerIdRequest): Promise<SceneDto> {
  return call<SceneDto>("layer_remove", { req });
}

/** 图层改名（默认层没有名字可改，引擎会报错）。 */
export function layerRename(req: LayerRenameRequest): Promise<SceneDto> {
  return call<SceneDto>("layer_rename", { req });
}

/** 把图层上移 / 下移 / 挪到某个位置：图层顺序就是显示层级（后面的盖住前面的）。 */
export function layerReorder(req: LayerReorderRequest): Promise<SceneDto> {
  return call<SceneDto>("layer_reorder", { req });
}

/** 改某一层的可见 / 锁定，或把它设为当前层；为 null 的项不改。 */
export function layerSet(req: LayerSetRequest): Promise<SceneDto> {
  return call<SceneDto>("layer_set", { req });
}

/** 把元素移到某一层（落在新层的最上面）；不给 `ids` 就是当前选择集。 */
export function layerMoveElements(req: LayerMoveElementsRequest): Promise<SceneDto> {
  return call<SceneDto>("layer_move_elements", { req });
}

/** 连接点工具：给图形加 / 移动 / 删除自定义连接点、重置连接点。每种各是一步撤销。 */
export function portsEdit(req: PortsEditRequest): Promise<SceneDto> {
  return call<SceneDto>("ports_edit", { req });
}

// ---------------------------------------------------------------------------
// 导出与另存为
// ---------------------------------------------------------------------------

/** 把后端回的字节归一成 `Uint8Array`：`invoke` 回 ArrayBuffer 或字节数组，联调桥回响应体字节。 */
function toBytes(raw: unknown): Uint8Array {
  if (raw instanceof Uint8Array) return raw;
  if (raw instanceof ArrayBuffer) return new Uint8Array(raw);
  if (ArrayBuffer.isView(raw)) {
    return new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength);
  }
  if (Array.isArray(raw) && raw.every((value) => typeof value === "number")) {
    return Uint8Array.from(raw);
  }
  throw new IpcError("unknown", "后端返回的不是字节数据");
}

/**
 * 联调桥通道的原始字节命令：成功时整个响应体就是文件内容，出错时仍是 JSON 的 `{ code, message }`。
 */
async function callBinaryBridge(
  command: string,
  args?: Record<string, unknown>,
): Promise<Uint8Array> {
  const response = await fetch(`/ipc/${encodeURIComponent(command)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args ?? {}),
  });
  if (!response.ok) {
    const payload: unknown = await response.json().catch(() => null);
    throw toIpcError(payload ?? new Error(`HTTP ${response.status}`));
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** 返回原始字节的命令（导出文件、画布像素）：桌面端回 `tauri::ipc::Response`，联调桥回 octet-stream 响应体。 */
async function callBinary(command: string, args?: Record<string, unknown>): Promise<Uint8Array> {
  try {
    return isTauri()
      ? toBytes(await invoke<unknown>(command, args))
      : await callBinaryBridge(command, args);
  } catch (error) {
    throw toIpcError(error);
  }
}

/**
 * 把一页写成可独立打开的 SVG 文件（UTF-8 字节）。`transparent` 去掉页面底色（透明背景的图片照它
 * 栅格化）；`page` 指定第几页（从 0 起），不给是当前页。只读，不动文档。
 */
export function exportSvg(req: ExportSvgRequest = { transparent: false }): Promise<Uint8Array> {
  return callBinary("export_svg", { req });
}

/** 指定页或当前页底图及由引擎生成的独立流向帧。 */
export function exportFlowSvg(req?: ExportSvgRequest): Promise<Uint8Array> {
  return callBinary("export_flow_svg", req ? { req } : undefined);
}

/** 当前页的可编辑 CAD 线稿。 */
export function exportDxf(req?: ExportDxfRequest): Promise<Uint8Array> {
  return callBinary("export_dxf", req ? { req } : undefined);
}

/** 把所选页面写成矢量 PDF（每页对应 PDF 的一页）。只读，不动文档。 */
export function exportPdf(req?: ExportPdfRequest): Promise<Uint8Array> {
  return callBinary("export_pdf", req ? { req } : undefined);
}

/**
 * 保存文件。桌面端弹系统「另存为」再写盘；多页导出的后续文件使用 `path`，重名时再问一次。
 * 浏览器联调桥没有对话框：给了 `path` 才写盘，否则回「未保存」，界面改走下载。
 */
export function fileSave(req: FileSaveRequest): Promise<FileSaveResult> {
  return call<FileSaveResult>("file_save", { req });
}

/** 当前文档保存过的自定义放映方案（名字 + 此刻要播放的页面下标，按播放顺序）；只读。 */
export function slideshowList(): Promise<SlideshowSummary[]> {
  return call<SlideshowSummary[]>("slideshow_list");
}

/**
 * 保存一套自定义放映方案：`id` 没给是新建，给了就改那一套（重命名、改顺序都走这里）。
 * 方案是文档级设置，不进撤销栈。返回保存后的场景（`slideshows` 是最新的方案列表）；
 * 名字是空白、一页都没选、页面下标越界时后端拒收。
 */
export function slideshowSave(req: SlideshowSaveRequest): Promise<SceneDto> {
  return call<SceneDto>("slideshow_save", { req });
}

/** 删除一套自定义放映方案；返回删除后的场景。 */
export function slideshowRemove(req: SlideshowRemoveRequest): Promise<SceneDto> {
  return call<SceneDto>("slideshow_remove", { req });
}

/** 图案 / 纹理的样式目录（十六种样式的平铺单元，给界面画样式网格的预览；只读）。 */
export function fillTileCatalog(): Promise<TileSummary[]> {
  return call<TileSummary[]>("fill_tile_catalog");
}

/** 解析 Mermaid 代码（不动文档）：返回带行号的问题与预览；代码有问题也不报错，问题在结果里。 */
export function mermaidParse(req: MermaidParseRequest): Promise<MermaidParseResult> {
  return call<MermaidParseResult>("mermaid_parse", { req });
}

/** 插入 Mermaid 绘图：一步撤销放进当前页，新元素处于选中态。代码有问题时抛出（消息可直接展示）。 */
export function mermaidInsert(req: MermaidInsertRequest): Promise<SceneDto> {
  return call<SceneDto>("mermaid_insert", { req });
}

/** 二维码：把一段文字编成模块矩阵（行优先、`true` 是深色）。不动文档；空文本 / 超长报 invalid_input。 */
export function qrcodeEncode(req: QrCodeRequest): Promise<QrCodeDto> {
  return call<QrCodeDto>("qrcode_encode", { req });
}

/** 给选中的元素设超链接（不给 `ids` 就是当前选择集；`link` 为 null 是去掉链接）。一步撤销。 */
export function elementLinkSet(req: ElementLinkSetRequest): Promise<SceneDto> {
  return call<SceneDto>("element_link_set", { req });
}

/** 给一个元素设注释（`note` 为 null 或空串是删除注释）。一步撤销。 */
export function elementNoteSet(req: ElementNoteSetRequest): Promise<SceneDto> {
  return call<SceneDto>("element_note_set", { req });
}

export function elementTooltipSet(req: ElementTooltipSetRequest): Promise<SceneDto> {
  return call<SceneDto>("element_tooltip_set", { req });
}

export function docComments(req: import("./types/bindings/CommentsRequest").CommentsRequest) {
  return call<import("./types/bindings/DocComment").DocComment[]>("doc_comments", { req });
}

export function elementAttachmentsSet(
  req: import("./types/bindings/AttachmentsRequest").AttachmentsRequest,
): Promise<SceneDto> {
  return call<SceneDto>("element_attachments_set", { req });
}

/** 交给系统的默认浏览器打开一个链接（只认 http / https / mailto）。 */
export function linkOpen(req: LinkOpenRequest): Promise<void> {
  return call<void>("link_open", { req });
}

/** 应用内更新的状态快照。桌面端由更新器作答；浏览器联调桥回「不可用」的快照。 */
export function updaterGetState(): Promise<UpdaterSnapshot> {
  return call<UpdaterSnapshot>("updater_get_state");
}

/** 检查更新：有新版本就在后台下载，状态与进度经 `updater://*` 事件推送（见 lib/updater.ts）。 */
export function updaterCheck(): Promise<void> {
  return call<void>("updater_check");
}

/** 安装已就绪的更新并重启。立刻返回：安装最后会重启进程，失败靠 `updater://install-failed` 通知。 */
export function updaterInstall(): Promise<void> {
  return call<void>("updater_install");
}

export function localAi(req: AiRequest) {
  return call<AiReply>("local_ai", { req });
}

export function smartPreview(
  req: Extract<
    ArrangeRequest["action"],
    { kind: "smart_shape" | "smart_insert" | "timeline" | "data_map" | "floor" | "precision" }
  >,
) {
  return call<PagePreview | null>("smart_preview", { req });
}
import type { StructureProbe } from "./types/bindings/StructureProbe";
import type { StructurePreview } from "./types/bindings/StructurePreview";
export function structurePreview(req: StructureProbe) {
  return call<StructurePreview | null>("structure_preview", { req });
}
export function layoutPreview(req: LayoutPlan) {
  return call<LayoutPreview>("layout_preview", { req });
}

export function project(req: ProjectRequest) {
  return call<ProjectReply>("project", { req });
}

import type { PathEditRequest } from "./types/bindings/PathEditRequest";
import type { PathPreview } from "./types/bindings/PathPreview";

export function pathEdit(req: PathEditRequest): Promise<PathPreview> {
  return call<PathPreview>("path_edit", { req });
}

import type { SymbolSheetRequest } from "./types/bindings/SymbolSheetRequest";
import type { SymbolSheet } from "./types/bindings/SymbolSheet";

export function symbolSheet(req: SymbolSheetRequest): Promise<SymbolSheet> {
  return call<SymbolSheet>("symbol_sheet", { req });
}

export function shapeDataSet(
  req: import("./types/bindings/ShapeDataRequest").ShapeDataRequest,
): Promise<SceneDto> {
  return call<SceneDto>("shape_data_set", { req });
}

export function nativeCanvas(req: CanvasRequest): Promise<Uint8Array> {
  return callBinary("native_canvas", { req });
}

/** 命中查询只返回最上层可选元素，不改变选择或撤销历史。 */
export function sceneHit(req: PickRequest): Promise<string | null> {
  return call<string | null>("scene_hit", { req });
}

/** 橡皮擦的预览：一笔（文档坐标折线）划过哪些元素——只读，不改选择、不入历史、不落库。 */
export function eraserHits(req: EraserHitsRequest): Promise<string[]> {
  return call<string[]>("eraser_hits", { req });
}

/** 油漆桶：点在封闭面里就落一块同形的多边形图形（当前填充色、无描边），一步撤销；没面就静默。 */
export function bucketFill(req: BucketFillRequest): Promise<SceneDto> {
  return call<SceneDto>("bucket_fill", { req });
}

export function viewPreferences(req: import("./types/bindings/ViewPreferences").ViewPreferences) {
  return call<[string, string][]>("view_preferences", { req });
}
