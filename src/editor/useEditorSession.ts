import { useCallback, useEffect, useRef, useState } from "react";

import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { ClipboardAction } from "@/lib/types/bindings/ClipboardAction";
import type { ConnectorInsertRequest } from "@/lib/types/bindings/ConnectorInsertRequest";
import type { GestureKind } from "@/lib/types/bindings/GestureKind";
import type { GesturePoint } from "@/lib/types/bindings/GesturePoint";
import type { NewDocRequest } from "@/lib/types/bindings/NewDocRequest";
import type { NewFromTemplateRequest } from "@/lib/types/bindings/NewFromTemplateRequest";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { ThemeSummary } from "@/lib/types/bindings/ThemeSummary";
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
  insertShape,
  insertText,
  marqueeSelect,
  newDocument,
  newDocFromTemplate,
  pageAction,
  pickAt,
  redoScene,
  restoreDocument,
  selectAllElements,
  setElementStyle,
  setSelection,
  setTextStyleOf,
  stencilImport,
  symbolCatalog,
  themeCatalog,
  undoScene,
  updateGesture,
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
  };
}

/** 一个已打开文档的前端会话：场景状态 + 全部编辑命令的入口。
 *  每个命令返回新场景并替换状态；错误进 `error`（后端消息已本地化，可直接展示）。 */
export function useEditorSession() {
  const [scene, setScene] = useState<SceneDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [themes, setThemes] = useState<ThemeSummary[]>([]);
  const [symbols, setSymbols] = useState<SymbolGroup[]>([]);
  const [fonts, setFonts] = useState<string[]>([]);
  const fontsLoaded = useRef(false);

  // 主题与符号目录是静态数据：会话建立时各取一次。取不到只是画廊 / 符号库空着，不打扰编辑。
  useEffect(() => {
    let alive = true;
    themeCatalog()
      .then((catalog: ThemeSummary[]) => {
        if (alive) setThemes(catalog);
      })
      .catch(() => undefined);
    symbolCatalog()
      .then((catalog: SymbolGroup[]) => {
        if (alive) setSymbols(catalog);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  // 手势期间的在途控制：单在途请求 + 最新坐标胜出
  const busy = useRef(false);
  const queued = useRef<{
    x: number;
    y: number;
    zoom: number;
    mods: GestureModifiers;
  } | null>(null);

  /** 执行命令并替换场景；失败进 `error` 并返回 null。 */
  const apply = useCallback(async (action: () => Promise<SceneDto>) => {
    try {
      const next = await action();
      setScene(next);
      setError(null);
      return next;
    } catch (err) {
      setError(err instanceof IpcError ? err.message : String(err));
      return null;
    }
  }, []);

  const createDoc = useCallback((req?: NewDocRequest) => apply(() => newDocument(req)), [apply]);
  /**
   * 从内置模板新建文档（首页的模板卡片）：成功返回初始场景并替换场景、清掉错误，与 `doc_new` 走同一份场景状态；
   * 失败原样抛出（消息可直接展示），由首页就地提示——这时候还没进编辑器，错误横幅看不见。
   */
  const createFromTemplate = useCallback(async (req: NewFromTemplateRequest) => {
    const next = await newDocFromTemplate(req);
    setScene(next);
    setError(null);
    return next;
  }, []);
  const loadScene = useCallback((zoom: number) => apply(() => getScene(zoom)), [apply]);
  /** 插入图形。`within` 是当前可视区（页面坐标）：引擎找空位时不出它的范围；null 表示不限。 */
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
    ) => apply(() => insertShape({ x, y, width, height, shape, zoom, within, stencil })),
    [apply],
  );
  const select = useCallback(
    (ids: string[], zoom: number) => apply(() => setSelection({ ids, zoom })),
    [apply],
  );
  /** 指针拾取：返回新场景（没点中任何元素时 selection 为空）。 */
  const pick = useCallback(
    (x: number, y: number, zoom: number, additive: boolean) =>
      apply(() => pickAt({ x, y, zoom, additive })),
    [apply],
  );
  const marquee = useCallback(
    (x: number, y: number, width: number, height: number, contains: boolean, zoom: number) =>
      apply(() => marqueeSelect({ x, y, width, height, contains, zoom })),
    [apply],
  );
  const remove = useCallback((zoom: number) => apply(() => deleteSelection({ zoom })), [apply]);
  const undo = useCallback((zoom: number) => apply(() => undoScene(zoom)), [apply]);
  const redo = useCallback((zoom: number) => apply(() => redoScene(zoom)), [apply]);
  const selectAll = useCallback((zoom: number) => apply(() => selectAllElements(zoom)), [apply]);
  /** 取消选择（空选择集）。 */
  const selectNone = useCallback((zoom: number) => select([], zoom), [select]);
  const arrange = useCallback(
    (action: ArrangeAction, zoom: number) => apply(() => arrangeElements({ action, zoom })),
    [apply],
  );
  const clipboard = useCallback(
    (action: ClipboardAction, zoom: number) => apply(() => clipboardAction({ action, zoom })),
    [apply],
  );
  const setStyle = useCallback(
    (req: Omit<StyleRequest, "zoom">, zoom: number) =>
      apply(() => setElementStyle({ ...req, zoom })),
    [apply],
  );
  const setTextStyle = useCallback(
    (patch: TextStylePatch, zoom: number) => apply(() => setTextStyleOf({ style: patch, zoom })),
    [apply],
  );
  /** 提交文字内容；返回提交后的场景（双击编辑收尾时要用它把光标状态收回去）。 */
  const commitText = useCallback(
    (id: string, content: string, zoom: number) =>
      apply(() => commitElementText({ id, content, zoom })),
    [apply],
  );
  const insertTextBox = useCallback(
    (x: number, y: number, width: number, height: number, zoom: number) =>
      apply(() => insertText({ x, y, width, height, zoom })),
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
  const importStencilPack = useCallback(async (json: string) => {
    const report = await stencilImport({ json });
    setSymbols(await symbolCatalog());
    return report;
  }, []);
  /** 悬浮「+」快速添加：在来源图形的某个胶点外侧放一个相连的新图形。 */
  const quickAdd = useCallback(
    (source: string, port: number, shape: ShapeKind, zoom: number) =>
      apply(() => connectedShapeInsert({ source, port, shape, zoom })),
    [apply],
  );
  const page = useCallback(
    (action: PageAction, zoom: number) => apply(() => pageAction({ action, zoom })),
    [apply],
  );
  /** 启动时读回上次自动保存的文档；有草稿才替换场景。 */
  const restore = useCallback(async () => {
    try {
      const scene = await restoreDocument();
      if (scene) setScene(scene);
      return scene;
    } catch (err) {
      setError(err instanceof IpcError ? err.message : String(err));
      return null;
    }
  }, []);

  const copyStyle = useCallback(
    (source: string, targets: string[], zoom: number) =>
      apply(() => copyStyleRequest({ source, targets, zoom })),
    [apply],
  );
  const applyTheme = useCallback(
    (theme: string, zoom: number) => apply(() => applyThemeRequest({ theme, zoom })),
    [apply],
  );
  /** 取系统字体族（扫字体目录有点慢）：第一次打开字体列表时才取，之后复用。 */
  const loadFonts = useCallback(() => {
    if (fontsLoaded.current) return;
    fontFamilies()
      .then((families: string[]) => {
        fontsLoaded.current = true;
        setFonts(families);
      })
      .catch((err: unknown) => setError(err instanceof IpcError ? err.message : String(err)));
  }, []);

  /** 最近一次已应用到场景的手势帧：文档坐标 + 这一帧是否不受约束；不在手势中为 null。
   *  画布的拖动预览靠它算「指针领先已应用位置多少」；`free` 说明那一帧的位置是「跟着指针走」的，
   *  锁轴 / 吸附过的帧不是自由拖动的起点，不能接着按领先量往上推。 */
  const appliedPoint = useRef<{ x: number; y: number; free: boolean } | null>(null);
  /** 手势代号：每开始 / 结束 / 取消一次加一。迟到的手势帧（结束之后才回来）按它认出来丢掉，
   *  不然会把「已不在手势中」的状态改回去，拖动预览的位移就留在元素上了。 */
  const gestureEpoch = useRef(0);

  /** 开手势。`copy`：按住 Ctrl / Cmd 在元素上拖动——引擎原地复制所选，被拖的是副本。返回开拖后的场景。 */
  const begin = useCallback(
    async (kind: GestureKind, x: number, y: number, zoom: number, copy = false) => {
      gestureEpoch.current += 1;
      // 开始时的场景就对应按下点（还没有位移，谈不上约束）
      appliedPoint.current = { x, y, free: true };
      return apply(() =>
        beginGesture(copy ? { kind, x, y, zoom, copy: true } : { kind, x, y, zoom }),
      );
    },
    [apply],
  );

  /** 手势帧：合并高频移动为「单在途请求、最新坐标胜出」。 */
  const move = useCallback((x: number, y: number, zoom: number, mods: GestureModifiers) => {
    queued.current = { x, y, zoom, mods };
    if (busy.current) return;
    busy.current = true;
    const epoch = gestureEpoch.current;
    const pump = async () => {
      while (queued.current) {
        const point = queued.current;
        queued.current = null;
        try {
          const next = await updateGesture(gestureFrame(point.x, point.y, point.zoom, point.mods));
          // 等这一帧的时候手势已经结束 / 取消：它是迟到的，场景和状态都以收尾那次为准
          if (gestureEpoch.current !== epoch) break;
          appliedPoint.current = { x: point.x, y: point.y, free: unconstrained(point.mods) };
          setScene(next);
        } catch (err) {
          setError(err instanceof IpcError ? err.message : String(err));
          queued.current = null;
          break;
        }
      }
      busy.current = false;
    };
    void pump();
  }, []);

  /** 手势收尾：带着松开那一刻的修饰键把最终位置落下去，生成一条撤销记录。 */
  const done = useCallback(
    async (x: number, y: number, zoom: number, mods: GestureModifiers) => {
      gestureEpoch.current += 1;
      appliedPoint.current = null;
      // 排队的帧不用再发：收尾这一下带着最终位置
      queued.current = null;
      await apply(() => endGesture(gestureFrame(x, y, zoom, mods)));
    },
    [apply],
  );

  /** 取消进行中的手势（拖动中按 Esc）：文档回到手势开始时的样子，不入撤销栈。 */
  const cancel = useCallback(
    async (zoom: number) => {
      gestureEpoch.current += 1;
      appliedPoint.current = null;
      queued.current = null;
      await apply(() => cancelGesture(zoom));
    },
    [apply],
  );

  /** 是否正在手势中（已开始、还没结束或取消）。 */
  const inGesture = useCallback(() => appliedPoint.current !== null, []);

  const close = useCallback(() => {
    setScene(null);
    setError(null);
    queued.current = null;
    gestureEpoch.current += 1;
    appliedPoint.current = null;
  }, []);

  /** 收起错误横幅（下一次命令失败会重新报错）。 */
  const clearError = useCallback(() => setError(null), []);

  /** 当前手势已应用到场景的那一帧；不在手势中为 null。 */
  const appliedGesturePoint = useCallback(() => appliedPoint.current, []);

  return {
    scene,
    error,
    createDoc,
    createFromTemplate,
    loadScene,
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
    arrange,
    clipboard,
    setStyle,
    setTextStyle,
    commitText,
    insertTextBox,
    insertConnector,
    quickAdd,
    glueOf,
    importStencilPack,
    page,
    copyStyle,
    themes,
    symbols,
    applyTheme,
    fonts,
    loadFonts,
    restore,
  };
}

export type EditorSession = ReturnType<typeof useEditorSession>;
