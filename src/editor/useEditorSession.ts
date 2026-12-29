import { gestureScene } from "@/rendering/gestureScene";
import type { BranchAction } from "@/lib/types/bindings/BranchAction";
import type { TemplateInsertRequest } from "@/lib/types/bindings/TemplateInsertRequest";
import type { TextInsertRequest } from "@/lib/types/bindings/TextInsertRequest";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import type { ArrangeRequest } from "@/lib/types/bindings/ArrangeRequest";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { ClipboardAction } from "@/lib/types/bindings/ClipboardAction";
import type { ConnectorInsertRequest } from "@/lib/types/bindings/ConnectorInsertRequest";
import type { InteractionAction } from "@/lib/types/bindings/InteractionAction";
import type { GestureKind } from "@/lib/types/bindings/GestureKind";
import type { GesturePoint } from "@/lib/types/bindings/GesturePoint";
import type { HistoryTop } from "@/lib/types/bindings/HistoryTop";
import type { NewDocRequest } from "@/lib/types/bindings/NewDocRequest";
import type { NewFromTemplateRequest } from "@/lib/types/bindings/NewFromTemplateRequest";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { PortsAction } from "@/lib/types/bindings/PortsAction";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SlideshowRemoveRequest } from "@/lib/types/bindings/SlideshowRemoveRequest";
import type { SlideshowSaveRequest } from "@/lib/types/bindings/SlideshowSaveRequest";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";
import type { TableInsertRequest } from "@/lib/types/bindings/TableInsertRequest";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { ThemeExtras } from "@/lib/types/bindings/ThemeExtras";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
import type { ClipboardRequest } from "@/lib/types/bindings/ClipboardRequest";
import type { DocCloseResult } from "@/lib/types/bindings/DocCloseResult";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import {
  applyTheme as applyThemeRequest,
  arrangeElements,
  beginGesture,
  cancelGesture,
  clipboardAction,
  commitElementText,
  connectedShapeInsert,
  connectorInsert,
  copyStyle as copyStyleRequest,
  deleteSelection,
  endGesture,
  fontFamilies,
  getScene,
  gluePointsOf,
  insertTemplate,
  insertShape,
  insertText,
  marqueeSelect,
  newDocument,
  newDocFromTemplate,
  pageAction,
  pickAt,
  portsEdit,
  redoScene,
  redoToScene,
  restoreDocument,
  selectAllElements,
  setElementStyle,
  outlineInsert,
  selectionNeighbor,
  setSelection,
  setTextStyleOf,
  slideshowRemove,
  slideshowSave,
  stencilImport,
  symbolCatalog,
  tableInsert,
  themeCatalog,
  undoScene,
  undoToScene,
  updateGesture,
  updateGestureFrame,
  sceneInteraction,
  docClose,
  docList,
  docOpen,
} from "@/lib/ipc";

import { IpcError } from "@/lib/ipc";

/**
 * 手势帧随指针带给引擎的修饰状态。
 * - `shift`：移动锁主轴；拖手柄等比；旋转按步进；框选加选。
 * - `alt`：拖手柄以中心为锚缩放；移动 / 端点 / 拐点临时关闭吸附。
 * - `snap`：吸附开关（视图选项卡）开着为 true；关着时帧里带 `snap: false`。
 */
export interface GestureModifiers {
  shift: boolean;
  alt: boolean;
  snap: boolean;
  hideRulerGuides?: boolean;
}

/**
 * 这一帧的移动是否不受约束（没锁轴，也不会吸附）。只有不受约束的帧，元素的位置才恰好跟着指针走，
 * 画布才敢按「指针领先已应用位置多少」抢先打拖动预览；锁轴 / 吸附的落点只有引擎算得出。
 */
export const unconstrained = (mods: GestureModifiers) => !mods.shift && (mods.alt || !mods.snap);

/** 手势帧的请求体：修饰键为默认值时省略字段（引擎把缺省当作「没按」「照常吸附」）。 */
function gestureFrame(x: number, y: number, zoom: number, mods: GestureModifiers): GesturePoint {
  return {
    x,
    y,
    zoom,
    shift: mods.shift,
    ...(mods.alt ? { alt: true } : {}),
    ...(mods.snap ? {} : { snap: false }),
    ...(mods.hideRulerGuides ? { hide_ruler_guides: true } : {}),
  };
}

/** 一个已打开文档的前端会话：场景状态 + 全部编辑命令的入口。
 *  每个命令返回新场景并替换状态；错误进 `error`（后端消息已本地化，可直接展示）。
 *  多文档：`docs` 是库里的文档列表（开着的在前，就是标签条的顺序），切文档 / 关文档在这里换场景和列表，
 *  外壳只管「当前在哪一份、停在首页还是编辑器」。 */
export function useEditorSession() {
  const [scene, setScene] = useState<SceneDto | null>(null);
  // 引擎只有一个编辑器。连续点标签时串行切换，跳过尚未发出的中间目标。
  const opening = useRef<{ id: string; request?: ReturnType<typeof docOpen> } | null>(null);
  const openingId = useCallback(() => opening.current?.id, []);
  const documentEpoch = useRef(0);
  const docsSeq = useRef(0);
  const beginDocument = useCallback(() => {
    opening.current = null;
    documentEpoch.current += 1;
    docsSeq.current += 1;
  }, []);
  const [error, setError] = useState<string | null>(null);
  const [themes, setThemes] = useState<ThemeSummary[]>([]);
  const [symbols, setSymbols] = useState<SymbolGroup[]>([]);
  const [fonts, setFonts] = useState<string[]>([]);
  const fontsRequested = useRef(false);
  const [fontsLoading, setFontsLoading] = useState(false);
  const { t } = useTranslation();
  /** 文档列表（标签条与「打开」对话框的数据）：开着的在前、按打开先后，收起的在后。 */
  const [docs, setDocs] = useState<DocumentMeta[]>([]);
  /** 当前场景的文档 id：给异步回调判断「关的是不是当前文档」用（在 effect 里跟着场景走）。 */
  const sceneIdRef = useRef<string | null>(null);
  useEffect(() => {
    sceneIdRef.current = scene?.doc.id ?? null;
  }, [scene]);

  const [catalogState, setCatalogState] = useState<"loading" | "ready" | "failed">("loading");
  const catalogSeq = useRef(0);
  const loadSymbols = useCallback(async () => {
    const seq = ++catalogSeq.current;
    try {
      const next = await symbolCatalog();
      if (catalogSeq.current !== seq) return;
      setSymbols(next);
      setCatalogState("ready");
    } catch (error) {
      if (catalogSeq.current !== seq) return;
      setCatalogState("failed");
      throw error;
    }
  }, []);
  const refreshSymbols = useCallback(() => {
    setCatalogState("loading");
    return loadSymbols();
  }, [loadSymbols]);
  useEffect(() => {
    let alive = true;
    themeCatalog()
      .then((catalog: ThemeSummary[]) => {
        if (alive) setThemes(catalog);
      })
      .catch(() => undefined);
    // 开发模式可能在同一轮重挂。跳过已经卸载或已由主动刷新接管的首次目录请求。
    const initial = catalogSeq.current;
    queueMicrotask(() => {
      if (alive && initial === catalogSeq.current) void loadSymbols().catch(() => undefined);
    });
    return () => {
      alive = false;
      catalogSeq.current += 1;
    };
  }, [loadSymbols]);
  // 手势期间的在途控制：单在途请求 + 最新坐标胜出
  const busy = useRef(false);
  const gestureEpoch = useRef(0);
  const gestureBase = useRef<SceneDto | null>(null);
  const queued = useRef<{
    x: number;
    y: number;
    zoom: number;
    mods: GestureModifiers;
  } | null>(null);

  // 缩放、格式刷、历史操作与完整场景刷新只接收最后一次请求的结果。
  // 历史恢复只标记命令返回的选区，之后主动重选相同的 id 仍是新操作。
  const [restoredIds, setRestoredIds] = useState<string[]>();
  const requestSeq = useRef(0);
  /** 执行命令并替换场景；失败进 `error` 并返回 null。 */
  const apply = useCallback(
    async (action: () => Promise<SceneDto>, epoch?: number, mode?: "latest" | "history") => {
      const seq = ++requestSeq.current;
      const docEpoch = documentEpoch.current;
      const stale = () =>
        docEpoch !== documentEpoch.current ||
        (mode !== undefined && seq !== requestSeq.current) ||
        (epoch !== undefined && epoch !== gestureEpoch.current);
      try {
        const next = await action();
        if (stale()) return null;
        setRestoredIds(mode === "history" ? next.selection?.ids : undefined);
        setScene(next);
        setError(null);
        return next;
      } catch (err) {
        if (stale()) return null;
        setError(err instanceof IpcError ? err.message : String(err));
        return null;
      }
    },
    [],
  );

  /**
   * 新建文档的第一步：发 `doc_new` 并替换场景。默认标题按界面语言取（引擎只存建文档时给它的那一份）。
   * 多文档下对外的是后面的 `createDoc`（还要收掉悬着的手势、刷新文档列表）。
   */
  const createDocRequest = useCallback(
    (req?: NewDocRequest) =>
      apply(() => newDocument(req ?? { template: null, title: t("doc.untitled") })),
    [apply, t],
  );
  /**
   * 从内置模板新建文档（首页的模板卡片）：成功返回初始场景并替换场景、清掉错误，与 `doc_new` 走同一份场景状态；
   * 失败原样抛出（消息可直接展示），由首页就地提示——这时候还没进编辑器，错误横幅看不见。
   */
  const createFromTemplate = useCallback(
    async (req: NewFromTemplateRequest) => {
      const next = await newDocFromTemplate(req);
      beginDocument();
      setScene(next);
      setError(null);
      return next;
    },
    [beginDocument],
  );
  const idleScene = useRef<SceneDto | null>(null);
  useLayoutEffect(() => {
    idleScene.current = scene?.scene_key && !scene.gesture_token ? scene : null;
  }, [scene]);

  const interact = useCallback(
    async (action: InteractionAction, fallback: () => Promise<SceneDto>) => {
      const base = idleScene.current;
      if (!base?.scene_key) return fallback();
      const epoch = gestureEpoch.current;
      const frame = await sceneInteraction({
        key: base.scene_key,
        doc_id: base.doc.id,
        page_id: base.page.id,
        action,
      });
      if (epoch !== gestureEpoch.current) return base;
      if (!frame) return fallback();
      const next = gestureScene({ ...base, gesture_token: frame.token }, frame);
      if (!next) return getScene(action.request.zoom);
      next.gesture_token = frame.token || undefined;
      return next;
    },
    [],
  );

  // 只有缩放能复用旧图元。其他调用方重取场景可能是为同步会话外发生的修改。
  const loadScene = useCallback(
    (zoom: number, zoomOnly = false) =>
      zoomOnly
        ? apply(
            () => interact({ kind: "zoom", request: { zoom } }, () => getScene(zoom)),
            gestureEpoch.current,
            "latest",
          )
        : apply(() => getScene(zoom)),
    [apply, interact],
  );
  /** 完整场景只接收一次。失败后重新同步，过期的粘贴不得再尝试应用内剪贴板。 */
  const runSceneCommand = useCallback(
    async (command: () => Promise<SceneDto>, zoom: number) => {
      const epoch = gestureEpoch.current;
      let failed = false;
      const result = await apply(
        async () => {
          const seq = requestSeq.current;
          try {
            return await command();
          } catch (error) {
            if (epoch !== gestureEpoch.current || seq !== requestSeq.current) throw error;
            failed = true;
            return getScene(zoom);
          }
        },
        epoch,
        "latest",
      );
      return failed && result ? "failed" : result ? "applied" : "discarded";
    },
    [apply],
  );

  /** 插入图形。`within` 是当前可视区（页面坐标）：引擎找空位时不出它的范围；null 表示不限。
   *  `onto`：松开处压在连接线上就把图形接进线里（图库拖放的落线插入）。 */
  const insert = useCallback(
    (
      x: number,
      y: number,
      width: number,
      height: number,
      shape: ShapeKind,
      zoom: number,
      within: Bounds | null = null,
      stencil: string | null = null,
      onto?: boolean,
    ) =>
      apply(() =>
        insertShape({
          x,
          y,
          width,
          height,
          shape,
          zoom,
          within,
          stencil,
          ...(onto ? { onto: true } : {}),
        }),
      ),
    [apply],
  );
  // 数字框失焦与画布拾取可来自同一次按下。等排列落地后才切换选区，
  // 避免引擎改写新对象或迟到的场景盖掉新选区。平时拾取不额外等待。
  const arranging = useRef<Promise<SceneDto | null> | null>(null);
  const afterArrangement = useCallback(
    (action: () => Promise<SceneDto>) => {
      const pending = arranging.current;
      const epoch = gestureEpoch.current;
      if (!pending) return apply(action, epoch);
      return pending.then(() => (epoch === gestureEpoch.current ? apply(action, epoch) : null));
    },
    [apply],
  );
  const select = useCallback(
    (ids: string[], zoom: number, nested = false) =>
      afterArrangement(() => setSelection({ ids, zoom, ...(nested ? { nested } : {}) })),
    [afterArrangement],
  );
  /** 指针拾取：返回新场景（没点中任何元素时 selection 为空）。 */
  const pick = useCallback(
    (
      x: number,
      y: number,
      zoom: number,
      additive: boolean,
      nested = false,
      cycleAfter?: string,
    ) => {
      const request = {
        x,
        y,
        zoom,
        additive,
        ...(nested ? { nested: true } : {}),
        ...(cycleAfter ? { cycle_after: cycleAfter } : {}),
      };
      return afterArrangement(() => interact({ kind: "pick", request }, () => pickAt(request)));
    },
    [afterArrangement, interact],
  );
  const marquee = useCallback(
    (x: number, y: number, width: number, height: number, contains: boolean, zoom: number) =>
      apply(() => marqueeSelect({ x, y, width, height, contains, zoom })),
    [apply],
  );
  const remove = useCallback((zoom: number) => apply(() => deleteSelection({ zoom })), [apply]);
  const applyHistory = useCallback(
    (action: () => Promise<SceneDto>) => apply(action, gestureEpoch.current, "history"),
    [apply],
  );
  const undo = useCallback(
    (zoom: number) =>
      applyHistory(() => interact({ kind: "undo", request: { zoom } }, () => undoScene(zoom))),
    [applyHistory, interact],
  );
  const redo = useCallback(
    (zoom: number) =>
      applyHistory(() => interact({ kind: "redo", request: { zoom } }, () => redoScene(zoom))),
    [applyHistory, interact],
  );
  /** 一次撤销 `steps` 步（撤销下拉里点某一行）：与 `undo` 走同一条场景状态与错误提示。 */
  const undoTo = useCallback(
    (steps: number, zoom: number) => applyHistory(() => undoToScene({ steps, zoom })),
    [applyHistory],
  );
  /** 撤销提示条的「撤销」：只在引擎的栈顶还是提示条说的那一步时才撤。慢命令（粘大表格、Mermaid
   *  转图、AI、自动布局）在「引擎已提交、场景还没回包」期间栈顶可能已经是新的一步——对不上时引擎
   *  不动文档、只回最新场景，提示条随之收起或换成新的那一步。 */
  const undoHinted = useCallback(
    (top: HistoryTop, zoom: number) =>
      applyHistory(() => undoToScene({ steps: 1, zoom, expect_top: top })),
    [applyHistory],
  );
  /** 一次重做 `steps` 步（重做下拉里点某一行）。 */
  const redoTo = useCallback(
    (steps: number, zoom: number) => applyHistory(() => redoToScene({ steps, zoom })),
    [applyHistory],
  );
  const selectAll = useCallback((zoom: number) => apply(() => selectAllElements(zoom)), [apply]);
  // 清选请求返回到 React 提交新画面之间，旧多选框仍可能收到一次右键。
  const clearing = useRef<{ seq: number; result: Promise<SceneDto | null> } | null>(null);
  useLayoutEffect(() => {
    if (!scene?.selection) clearing.current = null;
  }, [scene]);
  const selectNone = useCallback(
    (zoom: number) => {
      const result = apply(() => setSelection({ ids: [], zoom }), gestureEpoch.current);
      clearing.current = { seq: requestSeq.current, result };
      void result.then((next) => {
        if (!next && clearing.current?.result === result) clearing.current = null;
      });
      return result;
    },
    [apply],
  );
  const pendingClear = useCallback(() => {
    const pending = clearing.current;
    return pending?.seq === requestSeq.current ? pending.result : null;
  }, []);
  const arrange = useCallback(
    (action: ArrangeAction, zoom: number, target?: ArrangeRequest["transform_target"]) => {
      const result = apply(
        () => arrangeElements({ action, zoom, ...(target ? { transform_target: target } : {}) }),
        gestureEpoch.current,
      );
      arranging.current = result;
      void result.then(() => {
        if (arranging.current === result) arranging.current = null;
      });
      return result;
    },
    [apply],
  );
  const clipboard = useCallback(
    (action: ClipboardAction, zoom: number, target?: ClipboardRequest["target"]) =>
      apply(
        () => clipboardAction({ action, zoom, ...(target ? { target } : {}) }),
        gestureEpoch.current,
      ),
    [apply],
  );
  const setStyle = useCallback(
    (req: Omit<StyleRequest, "zoom">, zoom: number) =>
      apply(() => setElementStyle({ ...req, zoom })),
    [apply],
  );
  const setTextStyle = useCallback(
    (patch: TextStylePatch, zoom: number, editingId?: string) =>
      apply(() => setTextStyleOf({ style: patch, zoom, editing_id: editingId })),
    [apply],
  );
  /** 提交文字内容；返回提交后的场景（双击编辑收尾时要用它把光标状态收回去）。 */
  const commitText = useCallback(
    (id: string, content: string, zoom: number) =>
      apply(() => commitElementText({ id, content, zoom })),
    [apply],
  );
  const insertTextBox = useCallback(
    (
      x: number,
      y: number,
      width: number,
      height: number,
      zoom: number,
      defaults?: Pick<TextInsertRequest, "wrap" | "auto_fit" | "style" | "content">,
    ) => apply(() => insertText({ x, y, width, height, zoom, ...defaults })),
    [apply],
  );
  /** 插入表格：落点、尺寸与主题由调用方（编辑器）算好，这里只补上缩放并发命令。 */
  const insertTable = useCallback(
    (req: Omit<TableInsertRequest, "zoom">, zoom: number) =>
      apply(() => tableInsert({ ...req, zoom })),
    [apply],
  );
  const insertConnector = useCallback(
    (req: ConnectorInsertRequest) => apply(() => connectorInsert(req)),
    [apply],
  );
  /** 某个元素的胶点（「极速连接」：悬浮到图形上就能拉线）。失败时当作没有胶点。 */
  const glueOf = useCallback((id: string) => gluePointsOf({ id }).catch(() => []), []);
  /**
   * 导入符号包（文件的 JSON 文本）。成功后重取符号目录，符号库面板与「形状」菜单随即有它；
   * 失败原样抛出（消息可直接展示），由调用方处理。
   */
  const importStencilPack = useCallback(
    async (json: string) => {
      const report = await stencilImport({ json });
      await refreshSymbols();
      return report;
    },
    [refreshSymbols],
  );
  /** 悬浮「+」快速添加：在来源图形的某个胶点外侧放一个相连的新图形。外侧的落点上已经有能连的
   *  图形时直接连过去，按住 Alt（forceNew）才一定新建。 */
  const quickAdd = useCallback(
    (
      source: string,
      port: number,
      shape: ShapeKind,
      zoom: number,
      branch?: BranchAction,
      forceNew?: boolean,
    ) =>
      apply(() =>
        connectedShapeInsert({
          source,
          port,
          shape,
          zoom,
          ...(branch ? { branch } : {}),
          ...(forceNew ? { force_new: true } : {}),
        }),
      ),
    [apply],
  );
  /** 方向键选邻近（Cmd / Ctrl + 方向键）：朝那个方向挑最近的可选元素，成组的按整组选。 */
  const neighbor = useCallback(
    (direction: number, zoom: number) =>
      afterArrangement(() => selectionNeighbor({ direction, zoom })),
    [afterArrangement],
  );
  /** 大纲成图：按文本更新一张代码生成的思维导图（`replace` 给它的来源元素），或在页面空白处插一张新的。 */
  const insertOutline = useCallback(
    (text: string, root: string | undefined, replace: string | undefined, zoom: number) =>
      apply(() =>
        outlineInsert({ text, ...(root ? { root } : {}), ...(replace ? { replace } : {}), zoom }),
      ),
    [apply],
  );
  /** 双击悬空的线头：在线头上顺着线的方向接一个新图形（尺寸与样式照线另一头的图形），线头钉到它上面。
   *  `end` 为真是终点、否则是起点。线头已经钉在图形上时什么都不发生。 */
  const attachEnd = useCallback(
    (line: string, end: boolean, shape: ShapeKind, zoom: number) =>
      apply(() =>
        connectedShapeInsert({ source: line, port: end ? 1 : 0, shape, zoom, free_end: true }),
      ),
    [apply],
  );
  const page = useCallback(
    (action: PageAction, zoom: number) => apply(() => pageAction({ action, zoom })),
    [apply],
  );
  /** 连接点工具的修改（加 / 移动 / 删除 / 重置），每种各是一步撤销。 */
  const editPorts = useCallback(
    (action: PortsAction, zoom: number) => apply(() => portsEdit({ action, zoom })),
    [apply],
  );
  /** 启动时读回上次自动保存的文档；有草稿才替换场景。 */
  const restore = useCallback(async () => {
    const epoch = documentEpoch.current;
    try {
      const scene = await restoreDocument();
      if (epoch !== documentEpoch.current) return null;
      if (scene) setScene(scene);
      return scene;
    } catch (err) {
      if (epoch !== documentEpoch.current) return null;
      setError(err instanceof IpcError ? err.message : String(err));
      return null;
    }
  }, []);

  const copyStyle = useCallback(
    (source: string, targets: string[], zoom: number) =>
      apply(() => copyStyleRequest({ source, targets, zoom }), gestureEpoch.current, "latest"),
    [apply],
  );
  const applyTheme = useCallback(
    (theme: string, zoom: number, scheme?: number, extras?: ThemeExtras) =>
      apply(() => applyThemeRequest({ theme, zoom, scheme, extras })),
    [apply],
  );
  /** 取系统字体族（扫字体目录有点慢）：第一次打开字体列表时才取，之后复用。 */
  const loadFonts = useCallback(() => {
    if (fontsRequested.current) return;
    fontsRequested.current = true;
    setFontsLoading(true);
    fontFamilies()
      .then(setFonts)
      .catch((err: unknown) => {
        fontsRequested.current = false;
        setError(err instanceof IpcError ? err.message : String(err));
      })
      .finally(() => setFontsLoading(false));
  }, []);

  /**
   * 保存一套自定义放映方案（文档级设置，不进撤销栈）。成功返回保存后的方案列表并替换场景；
   * 失败原样抛出（消息可直接展示）——对话框要就地提示原因，不走错误横幅。
   */
  const saveSlideshow = useCallback(async (req: SlideshowSaveRequest) => {
    const next = await slideshowSave(req);
    setScene(next);
    setError(null);
    return next.slideshows ?? [];
  }, []);
  /** 删除一套自定义放映方案并替换场景；失败同样原样抛出。 */
  const removeSlideshow = useCallback(async (req: SlideshowRemoveRequest) => {
    const next = await slideshowRemove(req);
    setScene(next);
    setError(null);
    return next.slideshows ?? [];
  }, []);

  /** 最近一次已应用到场景的手势帧：文档坐标 + 这一帧是否不受约束；不在手势中为 null。
   *  画布的拖动预览靠它算「指针领先已应用位置多少」；`free` 说明那一帧的位置是「跟着指针走」的，
   *  锁轴 / 吸附过的帧不是自由拖动的起点，不能接着按领先量往上推。 */
  const appliedPoint = useRef<{ x: number; y: number; free: boolean } | null>(null);
  /** 收掉悬着的手势：之后才回来的手势帧一律作废，不会把刚换上的场景盖掉。 */
  const dropGesture = useCallback(() => {
    queued.current = null;
    gestureBase.current = null;
    gestureEpoch.current += 1;
    appliedPoint.current = null;
  }, []);

  /** 开手势。`copy`：按住 Ctrl / Cmd 在元素上拖动——引擎原地复制所选，被拖的是副本；
   *  `recognize`：铅笔 / 自由曲线收尾时先试手绘识别（`GestureBeginRequest.recognize`）。返回开拖后的场景。 */
  const begin = useCallback(
    async (
      kind: GestureKind,
      x: number,
      y: number,
      zoom: number,
      copy = false,
      recognize = false,
      spring = false,
    ) => {
      dropGesture();
      const epoch = gestureEpoch.current;
      // 开始时的场景就对应按下点（还没有位移，谈不上约束）
      appliedPoint.current = { x, y, free: true };
      const request = {
        kind,
        x,
        y,
        zoom,
        ...(copy ? { copy: true } : {}),
        ...(recognize ? { recognize: true } : {}),
        ...(spring ? { spring: true } : {}),
      };
      const base = await apply(
        () => interact({ kind: "begin", request }, () => beginGesture(request)),
        epoch,
      );
      if (epoch !== gestureEpoch.current) return null;
      gestureBase.current = base;
      if (!base) appliedPoint.current = null;
      return base;
    },
    [apply, dropGesture, interact],
  );

  /** 手势帧：合并高频移动为「单在途请求、最新坐标胜出」。 */
  const move = useCallback((x: number, y: number, zoom: number, mods: GestureModifiers) => {
    queued.current = { x, y, zoom, mods };
    if (busy.current) return;
    busy.current = true;
    const pump = async () => {
      while (queued.current) {
        // 每轮重新读代号，前一手势迟到时继续处理新手势排队的指针。
        const epoch = gestureEpoch.current;
        const base = gestureBase.current;
        const point = queued.current;
        queued.current = null;
        try {
          if (!base) continue;
          const req = gestureFrame(point.x, point.y, point.zoom, point.mods);
          const next = base.gesture_token
            ? gestureScene(
                base,
                await updateGestureFrame({ token: base.gesture_token, point: req }),
              )
            : await updateGesture(req);
          // 等这一帧的时候手势已经结束 / 取消：它是迟到的，场景和状态都以收尾那次为准
          if (gestureEpoch.current !== epoch || !next) continue;
          appliedPoint.current = { x: point.x, y: point.y, free: unconstrained(point.mods) };
          setScene((current) => (current?.gesture_token === base.gesture_token ? next : current));
        } catch (err) {
          if (gestureEpoch.current !== epoch) continue;
          setError(err instanceof IpcError ? err.message : String(err));
          queued.current = null;
          break;
        }
      }
      busy.current = false;
    };
    void pump();
  }, []);

  /** 普通大图手势沿用起手数组，结构变更走全量收尾。两条路径共用引擎历史和自动保存。 */
  const finishGesture = useCallback(
    (action: Extract<InteractionAction, { kind: "end" | "cancel" }>) => {
      const base = gestureBase.current;
      dropGesture();
      return apply(async () => {
        if (!base?.scene_key || !base.gesture_token) {
          return action.kind === "end"
            ? endGesture(action.request)
            : cancelGesture(action.request.zoom);
        }
        const frame = await sceneInteraction({
          key: base.gesture_token,
          doc_id: base.doc.id,
          page_id: base.page.id,
          action,
        });
        // 手势可能已被别的命令收起，不再重复落位。
        return gestureScene(base, frame) ?? getScene(action.request.zoom);
      }, gestureEpoch.current);
    },
    [apply, dropGesture],
  );

  const done = useCallback(
    async (x: number, y: number, zoom: number, mods: GestureModifiers) => {
      await finishGesture({ kind: "end", request: gestureFrame(x, y, zoom, mods) });
    },
    [finishGesture],
  );

  const cancel = useCallback(
    (zoom: number) => finishGesture({ kind: "cancel", request: { zoom } }),
    [finishGesture],
  );

  /** 是否正在手势中（已开始、还没结束或取消）。 */
  const inGesture = useCallback(() => appliedPoint.current !== null, []);

  const close = useCallback(() => {
    beginDocument();
    setScene(null);
    setError(null);
    dropGesture();
  }, [beginDocument, dropGesture]);

  /** 收起错误横幅（下一次命令失败会重新报错）。 */
  const clearError = useCallback(() => setError(null), []);

  /** 当前手势已应用到场景的那一帧；不在手势中为 null。 */
  const appliedGesturePoint = useCallback(() => appliedPoint.current, []);

  // ---- 多文档：标签条的数据、切文档 / 关文档 -------------------------------------------------
  /** 取回文档列表（标签条与「打开」对话框的数据）：失败进 `error`，列表保持上一份。 */
  const refreshDocs = useCallback(async () => {
    const seq = ++docsSeq.current;
    try {
      const list = await docList();
      if (seq === docsSeq.current) setDocs(list);
    } catch (err) {
      if (seq === docsSeq.current) setError(err instanceof IpcError ? err.message : String(err));
    }
  }, []);

  /**
   * 把外面拿到的场景装进会话（切文档、关文档的接棒场景都走这里）：悬着的手势一并收掉。
   * 给了列表就一并换上。
   */
  const adoptScene = useCallback(
    (next: SceneDto | null, nextDocs?: DocumentMeta[]) => {
      beginDocument();
      dropGesture();
      setScene(next);
      setError(null);
      if (nextDocs) setDocs(nextDocs);
    },
    [beginDocument, dropGesture],
  );

  /**
   * 切到（或重新打开）一份文档：失败保留最后成功切入的场景，未切换时返回 null。
   * `zoom` 是这份文档要用的缩放（手柄位置按它算）。
   */
  const openDoc = useCallback(
    async (id: string, zoom: number) => {
      const intent = { id, request: opening.current?.request };
      opening.current = intent;
      // 等待前一次切换落定。若这次失败，界面也应显示引擎最后成功打开的文档。
      const previous = intent.request ? await intent.request.catch(() => null) : null;
      if (opening.current !== intent) return null;
      try {
        intent.request = docOpen({ id, zoom });
        const { scene: next, docs: list } = await intent.request;
        if (opening.current !== intent) return null;
        adoptScene(next, list);
        return next;
      } catch (err) {
        if (opening.current !== intent) return null;
        if (previous) adoptScene(previous.scene, previous.docs);
        else opening.current = null;
        setError(err instanceof IpcError ? err.message : String(err));
        return previous?.scene ?? null;
      }
    },
    [adoptScene],
  );

  /**
   * 收起一份文档的标签，成功返回引擎给的结果（最新的文档列表 + 关完之后当前文档的场景），失败返回 null。
   * `scene`：关的是当前文档时是接棒的那一份（场景一并换上），关完一个都不剩就清空场景（外壳回首页），
   * 关的不是当前文档时为 null、场景不动。
   */
  const closeDoc = useCallback(
    async (id: string, zoom: number, successor?: string): Promise<DocCloseResult | null> => {
      try {
        const result = await docClose({
          id,
          zoom,
          ...(successor ? { successor_id: successor } : {}),
        });
        if (result.scene || sceneIdRef.current === id) adoptScene(result.scene, result.docs);
        else {
          docsSeq.current += 1;
          setDocs(result.docs);
        }
        return result;
      } catch (err) {
        setError(err instanceof IpcError ? err.message : String(err));
        return null;
      }
    },
    [adoptScene],
  );

  /**
   * 新建文档（默认空白）：新文档占住编辑器——上一份的场景先让位，它还开着、留在标签条上。
   * 成功返回初始场景并刷新文档列表；失败进 `error`、返回 null。
   */
  const createDoc = useCallback(
    (req?: NewDocRequest) => {
      // 新文档一来就占住编辑器：不留上一份的场景，免得新文档的场景到之前画的是它
      beginDocument();
      dropGesture();
      setScene(null);
      return createDocRequest(req).then(async (next) => {
        if (next) await refreshDocs();
        return next;
      });
    },
    [beginDocument, createDocRequest, dropGesture, refreshDocs],
  );

  /** 对外的「从模板新建」：上面的实现不动它，这里加一步——建完顺手刷新文档列表，新文档随即出现在标签条上。 */
  const createFromTemplateWithDocs = useCallback(
    async (req: NewFromTemplateRequest) => {
      const next = await createFromTemplate(req);
      await refreshDocs();
      return next;
    },
    [createFromTemplate, refreshDocs],
  );

  return {
    scene,
    restoredSelection: !!restoredIds && restoredIds === scene?.selection?.ids,
    error,
    createDoc,
    createFromTemplate: createFromTemplateWithDocs,
    loadScene,
    runSceneCommand,
    insert,
    select,
    pick,
    marquee,
    remove,
    undo,
    redo,
    begin,
    move,
    appliedGesturePoint,
    inGesture,
    done,
    cancel,
    close,
    clearError,
    selectAll,
    selectNone,
    pendingClear,
    arrange,
    clipboard,
    setStyle,
    setTextStyle,
    commitText,
    insertTextBox,
    attachEnd,
    placeTemplate: (req: TemplateInsertRequest) => apply(() => insertTemplate(req)),
    insertTable,
    insertConnector,
    quickAdd,
    insertOutline,
    neighbor,
    glueOf,
    importStencilPack,
    refreshSymbols,
    catalogState,
    page,
    editPorts,
    copyStyle,
    themes,
    symbols,
    applyTheme,
    fonts,
    fontsLoading,
    loadFonts,
    restore,
    docs,
    openingId,
    openDoc,
    closeDoc,
    refreshDocs,
    adoptScene,
    undoTo,
    redoTo,
    undoHinted,
    saveSlideshow,
    removeSlideshow,
  };
}

export type EditorSession = ReturnType<typeof useEditorSession>;
