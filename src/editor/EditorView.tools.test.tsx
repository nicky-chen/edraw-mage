import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { mocks, sceneWithRect, selectionOfRect } = vi.hoisted(() => {
  /** 文档摘要替身：默认已可撤销、不可重做。 */
  const docSummary = (overrides: Record<string, unknown> = {}) => ({
    id: "d1",
    title: "未命名文档",
    page_count: 1,
    active_page: 0,
    can_undo: true,
    can_redo: false,
    dirty: false,
    ...overrides,
  });
  /** 场景替身：一页 A4 横向 + 一个 120×80 的矩形；`overrides` 覆盖顶层字段。 */
  const sceneWithRect = (overrides: Record<string, unknown> = {}) => ({
    doc: docSummary(),
    page: {
      id: "p1",
      name: "页面-1",
      index: 0,
      width: 842,
      height: 595,
      background: null,
      auto_expand: false,
    },
    items: [
      {
        id: "e1",
        kind: "shape",
        x: 100,
        y: 100,
        width: 120,
        height: 80,
        rotation: 0,
        flip_h: false,
        flip_v: false,
        path: "M0 0 H120 V80 H0 Z",
        marker_path: null,
        fill: "#ffffff",
        stroke: "#191919",
        stroke_width: 1,
        stroke_dasharray: null,
        dash: "solid",
        shadow: null,
        detail_path: null,
        shape: "rectangle",
        connector_kind: null,
        begin_arrow: null,
        end_arrow: null,
        text: [],
        ends: [],
      },
    ],
    selection: null,
    marquee: null,
    guides: [],
    pages: [{ id: "p1", name: "页面-1", index: 0, width: 842, height: 595, background: null }],
    text_defaults: {
      font_family: "Microsoft YaHei",
      font_size: 10,
      color: "#191919",
      bold: false,
      italic: false,
      underline: false,
      align: "center",
      v_align: "middle",
      line_height: 1,
      list: "none",
      script: "none",
      highlight: null,
    },
    glue_points: [],
    waypoints: [],
    content_bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
    ...overrides,
  });
  /** 选择集替身：选中 e1。 */
  const selectionOfRect = {
    ids: ["e1"],
    geometry: {
      bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
      corners: [
        { x: 100, y: 100 },
        { x: 220, y: 100 },
        { x: 220, y: 180 },
        { x: 100, y: 180 },
      ],
      rotation: 0,
      center: { x: 160, y: 140 },
      handles: [{ handle: "se", x: 220, y: 180 }],
      rotate_handle: { x: 160, y: 95 },
    },
    resizable: true,
  };
  const sceneCommand = () => vi.fn(() => Promise.resolve(sceneWithRect()));
  return {
    sceneWithRect,
    selectionOfRect,
    mocks: {
      getScene: sceneCommand(),
      newDocument: sceneCommand(),
      insertShape: sceneCommand(),
      setSelection: sceneCommand(),
      pickAt: sceneCommand(),
      marqueeSelect: sceneCommand(),
      deleteSelection: sceneCommand(),
      beginGesture: sceneCommand(),
      updateGesture: sceneCommand(),
      endGesture: sceneCommand(),
      cancelGesture: sceneCommand(),
      undoScene: sceneCommand(),
      redoScene: sceneCommand(),
      restoreDocument: vi.fn(() => Promise.resolve(null)),
      insertText: sceneCommand(),
      connectorInsert: sceneCommand(),
      connectedShapeInsert: sceneCommand(),
      selectAllElements: sceneCommand(),
      selectByKind: sceneCommand(),
      arrangeElements: sceneCommand(),
      clipboardAction: sceneCommand(),
      clipboardExport: vi.fn(() => Promise.resolve("[]")),
      clipboardImport: sceneCommand(),
      setElementStyle: sceneCommand(),
      setTextStyleOf: sceneCommand(),
      commitElementText: sceneCommand(),
      pageAction: sceneCommand(),
      hoverGuides: vi.fn(() => Promise.resolve([])),
      gluePointsOf: vi.fn(() => Promise.resolve<{ x: number; y: number }[]>([])),
      copyStyle: sceneCommand(),
      applyTheme: sceneCommand(),
      themeCatalog: vi.fn(() => Promise.resolve([])),
      fontFamilies: vi.fn(() => Promise.resolve([])),
      symbolCatalog: vi.fn(() => Promise.resolve([])),
      stencilImport: vi.fn(),
      pagesRender: vi.fn(() => Promise.resolve([])),
      // 编辑器挂载时会取一次文档列表（多文档标签）
      docList: vi.fn(() => Promise.resolve([])),
    },
  };
});

// 完整的命令替身（含按类型选择、剪贴板导出 / 导入这几条新命令）：编辑器视图直接走它们
vi.mock("@/lib/ipc", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/ipc")>()),
  ...mocks,
}));

import { wrapInEnvelope } from "@/lib/systemClipboard";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { changeLanguage } from "@/i18n";

import { EditorView } from "./EditorView";
import { useEditorSession } from "./useEditorSession";

/** 引擎剪贴板里导出的图形数据。 */
const EXPORTED = JSON.stringify([{ id: "e1", kind: "shape", text: null }]);

/** 返回场景的命令（用例之间一起重置、一起换成给定的场景）。 */
const SCENE_COMMANDS = [
  "getScene",
  "newDocument",
  "insertShape",
  "setSelection",
  "pickAt",
  "marqueeSelect",
  "deleteSelection",
  "beginGesture",
  "updateGesture",
  "endGesture",
  "cancelGesture",
  "undoScene",
  "redoScene",
  "insertText",
  "connectorInsert",
  "connectedShapeInsert",
  "selectAllElements",
  "selectByKind",
  "arrangeElements",
  "clipboardAction",
  "clipboardImport",
  "setElementStyle",
  "setTextStyleOf",
  "commitElementText",
  "pageAction",
  "copyStyle",
  "applyTheme",
] as const;

/** 文字样式补丁里各字段都是「不改」。 */
const emptyTextPatch = {
  font_family: null,
  font_size: null,
  color: null,
  bold: null,
  italic: null,
  underline: null,
  align: null,
  v_align: null,
  line_height: null,
  list: null,
  script: null,
  highlight: null,
};

/** 假的异步剪贴板：`readText` 读到给定的文字（默认读不到），读写可以指定失败。 */
function installClipboard(options: { text?: string; readError?: Error; writeError?: Error } = {}) {
  const attempt = (error: Error | undefined, value: unknown) =>
    error ? vi.fn().mockRejectedValue(error) : vi.fn().mockResolvedValue(value);
  const api = {
    write: attempt(undefined, undefined),
    writeText: attempt(options.writeError, undefined),
    readText: attempt(options.readError, options.text ?? null),
    read: vi.fn().mockResolvedValue([]),
  };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: api });
  return api;
}

/** 新建文档、渲染编辑器视图。 */
function Harness() {
  const session = useEditorSession();
  const createDoc = session.createDoc;
  useEffect(() => {
    void createDoc();
  }, [createDoc]);
  return <EditorView session={session} onBack={() => undefined} onOpenSettings={() => undefined} />;
}

/** 场景命令替身给出的场景。 */
type ScenePromise = ReturnType<typeof mocks.getScene>;

/** 让新建与其后的每条返回场景的命令都按 `build` 给场景。 */
function useScene(build: (overrides: Record<string, unknown>) => Promise<unknown>) {
  const impl = () => build({}) as ScenePromise;
  mocks.newDocument.mockImplementation(impl);
  for (const name of SCENE_COMMANDS) {
    mocks[name].mockImplementation(impl);
  }
}

/** 点分体按钮的箭头打开下拉。 */
async function openMenu(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `${name}更多选项` }));
  return screen.findByRole("menu", { name });
}

/** 从下拉里选一项（按文字找，复选 / 单选项都算），选完即收起。 */
async function pick(menuName: string, label: string) {
  const menu = await openMenu(menuName);
  fireEvent.click(within(menu).getByText(label));
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
}

describe("编辑器视图 · 按类型选择、剪贴板互通与文本开关的接线", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    for (const fn of Object.values(mocks)) fn.mockReset();
    mocks.restoreDocument.mockImplementation(() => Promise.resolve(null));
    mocks.themeCatalog.mockImplementation(() => Promise.resolve([]));
    mocks.fontFamilies.mockImplementation(() => Promise.resolve([]));
    mocks.symbolCatalog.mockImplementation(() => Promise.resolve([]));
    mocks.gluePointsOf.mockImplementation(() => Promise.resolve([]));
    mocks.pagesRender.mockImplementation(() => Promise.resolve([]));
    mocks.clipboardExport.mockImplementation(() => Promise.resolve("[]"));
  });
  afterEach(() => {
    Reflect.deleteProperty(navigator, "clipboard");
  });

  /** 打开编辑器（默认选中 e1），等场景到位。 */
  async function openEditor(selectRect = true, canPaste = false) {
    useScene(() => {
      const scene = sceneWithRect(selectRect ? { selection: selectionOfRect } : {});
      return Promise.resolve({ ...scene, doc: { ...scene.doc, can_paste: canPaste } });
    });
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
  }

  it("命令返回场景只应用一次，切页、换文档和取消手势后忽略迟到的成功与失败", async () => {
    const { result } = renderHook(useEditorSession);
    const page = (id: string) => sceneWithRect({ page: { id } }) as unknown as SceneDto;
    const first = page("p1");
    const second = page("p2");
    act(() => result.current.adoptScene(first));
    await act(async () => {
      expect(await result.current.runSceneCommand(async () => second, 1)).toBe("applied");
    });
    expect(result.current.scene).toBe(second);
    for (const kind of ["page", "document", "cancel"]) {
      for (const failed of [false, true]) {
        let finish!: () => void;
        const pending = result.current.runSceneCommand(() => new Promise((resolve, reject) => {
          finish = () => failed ? reject(new Error("late")) : resolve(first);
        }), 1);
        await act(async () => {
          if (kind === "page") {
            await result.current.runSceneCommand(async () => second, 1);
          } else if (kind === "document") {
            result.current.adoptScene(null);
          } else {
            mocks.cancelGesture.mockResolvedValueOnce(second as unknown as Awaited<ScenePromise>);
            await result.current.cancel(1);
          }
          finish();
          expect(await pending).toBe("discarded");
        });
        expect(result.current.scene).toBe(kind === "document" ? null : second);
        act(() => result.current.adoptScene(second));
      }
    }
    expect(mocks.getScene).not.toHaveBeenCalled();
    expect(result.current.error).toBeNull();
  });

  it("格式刷与撤销的迟到回包不会覆盖后来的选择或重做", async () => {
    const { result } = renderHook(useEditorSession);
    const page = (id: string) => sceneWithRect({ selection: { ...selectionOfRect, ids: [id] } });
    const old = page("old");
    const current = page("current");
    const scene = (value: ReturnType<typeof page>) => value as unknown as SceneDto;
    act(() => result.current.adoptScene(scene(old)));
    for (const cmd of ["copyStyle", "undoScene"] as const) {
      let finish!: () => void;
      mocks[cmd].mockImplementationOnce(() => new Promise((resolve) => {
        finish = () => resolve(old);
      }));
      const pending = cmd === "copyStyle"
        ? result.current.copyStyle("source", ["old"], 1)
        : result.current.undo(1);
      mocks.redoScene.mockResolvedValueOnce(current);
      await act(async () => {
        await result.current.redo(1);
        finish();
        await pending;
      });
      expect(result.current.scene).toBe(current);
      expect(result.current.restoredSelection).toBe(true);
      // 即使重新选了同一图形，主动点选也不带历史标记。
      mocks.pickAt.mockResolvedValueOnce(page("current"));
      await act(async () => { await result.current.pick(10, 10, 1, false); });
      expect(result.current.restoredSelection).toBe(false);
    }
  });

  it("按类型选择：默认未选，可组合图片与连接线",async()=>{
    await openEditor();
    await pick("选择","更多选择");
    const dialog=within(screen.getByRole("dialog",{name:"按类型选择"}));
    for (const name of ["形状","图片","文本框","连接线"]) {
      expect(dialog.getByRole("checkbox",{name})).not.toBeChecked();
    }
    fireEvent.click(dialog.getByRole("checkbox",{name:"连接线"}));
    fireEvent.click(dialog.getByRole("checkbox",{name:"图片"}));
    fireEvent.click(dialog.getByRole("button",{name:"确定"}));
    await waitFor(()=>expect(mocks.selectByKind).toHaveBeenCalledWith({kinds:["image","connector"],zoom:1}));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.getScene).not.toHaveBeenCalled();
  });

  it("更多选择单独管理标尺参考线，精确定位不改变图形选区", async () => {
    await openEditor();
    await pick("选择", "更多选择");
    fireEvent.click(screen.getByRole("button", { name: "管理参考线" }));
    const dialog = within(screen.getByRole("dialog", { name: "管理参考线" }));
    fireEvent.click(dialog.getByRole("radio", { name: "垂直参考线" }));
    const input = dialog.getByRole("spinbutton", { name: "位置" });
    const confirm = dialog.getByRole("button", { name: "确定" });
    fireEvent.change(input, { target: { value: "-1" } });
    expect(confirm).toBeDisabled();
    fireEvent.change(input, { target: { value: "25.4" } });
    fireEvent.click(confirm);
    await waitFor(() => expect(mocks.pageAction).toHaveBeenCalledWith({
      action: { kind: "edit_guide", page_id: "p1", axis: "x", from: null, to: expect.closeTo(72, 5) },
      zoom: 1,
    }));
    expect(mocks.selectByKind).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("嵌套选择也适用于按类型选择", async () => {
    await openEditor();
    fireEvent.click(screen.getByRole("tab", { name: "视图" }));
    fireEvent.click(screen.getByRole("button", { name: "更多视图选项" }));
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "嵌套选择" }));
    fireEvent.click(screen.getByRole("tab", { name: "开始" }));
    await pick("选择", "更多选择");
    const dialog = within(screen.getByRole("dialog", { name: "按类型选择" }));
    fireEvent.click(dialog.getByRole("checkbox", { name: "连接线" }));
    fireEvent.click(dialog.getByRole("button", { name: "确定" }));
    await waitFor(() =>
      expect(mocks.selectByKind).toHaveBeenCalledWith({ kinds: ["connector"], zoom: 1, nested: true }),
    );
  });

  it("层与形状模式互斥，切换保留勾选，空条件不清除选择",async()=>{
    await openEditor();
    await pick("选择","更多选择");
    const dialog=within(screen.getByRole("dialog",{name:"按类型选择"}));
    const shape=dialog.getByRole("checkbox",{name:"形状"});
    fireEvent.click(shape);
    fireEvent.click(dialog.getByRole("radio",{name:"层"}));
    expect(shape).toBeDisabled();
    expect(shape).toBeChecked();
    fireEvent.click(dialog.getByRole("button",{name:"确定"}));
    expect(mocks.selectByKind).not.toHaveBeenCalled();
  });

  it("按类型选择：取消与 Esc 只关对话框——不发命令，也不清掉选中", async () => {
    await openEditor();

    await pick("选择", "更多选择");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.selectByKind).not.toHaveBeenCalled();
    expect(mocks.setSelection).not.toHaveBeenCalledWith({ ids: [], zoom: 1 });

    await pick("选择", "更多选择");
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "按类型选择" })).getByRole("button", {
        name: "取消",
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.selectByKind).not.toHaveBeenCalled();
  });

  it("按类型选择：命令失败时对话框照常关掉、不弹错误", async () => {
    await openEditor(false);
    mocks.selectByKind.mockImplementation(() => Promise.reject(new Error("boom")));

    await pick("选择", "更多选择");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("checkbox",{name:"形状"}));
    fireEvent.click(
      within(screen.getByRole("dialog", { name: "按类型选择" })).getByRole("button", {
        name: "确定",
      }),
    );
    await act(async () => {});

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(mocks.getScene).toHaveBeenCalledTimes(1);
  });

  it("复制 / 剪切：应用内剪贴板成功后，把导出的图形数据写进系统剪贴板", async () => {
    const clipboard = installClipboard();
    mocks.clipboardExport.mockImplementation(() => Promise.resolve(EXPORTED));
    await openEditor();

    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledWith(wrapInEnvelope(EXPORTED)));
    expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "copy", zoom: 1 });

    fireEvent.click(screen.getByRole("button", { name: "剪切" }));
    await waitFor(() => expect(clipboard.writeText).toHaveBeenCalledTimes(2));
    expect(mocks.clipboardAction).toHaveBeenLastCalledWith({ action: "cut", zoom: 1 });
  });

  it("复制：系统剪贴板写不进去、或引擎导出失败——复制照常成功，不弹错误", async () => {
    installClipboard({ writeError: new Error("没有权限") });
    mocks.clipboardExport.mockImplementation(() => Promise.resolve(EXPORTED));
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await act(async () => {});
    expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "copy", zoom: 1 });

    mocks.clipboardExport.mockImplementation(() => Promise.reject(new Error("boom")));
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    await act(async () => {});
    expect(mocks.clipboardAction).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("粘贴：系统剪贴板里是我们的图形数据 → 交给 clipboard_import，不再走应用内剪贴板", async () => {
    installClipboard({ text: wrapInEnvelope(EXPORTED) });
    await openEditor();

    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    await waitFor(() =>
      expect(mocks.clipboardImport).toHaveBeenCalledWith({
        target: ["d1", "p1"],
        json: EXPORTED,
        text: null,
        within: null,
        zoom: 1,
      }),
    );
    await act(async () => {});
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
  });

  it("粘贴：系统剪贴板里是别的应用的文字 → 粘成文本框（换行统一后交给引擎按行拆）", async () => {
    installClipboard({ text: "第一行\r\n第二行" });
    await openEditor();

    fireEvent.keyDown(window, { key: "v", metaKey: true });
    await waitFor(() =>
      expect(mocks.clipboardImport).toHaveBeenCalledWith({
        target: ["d1", "p1"],
        json: null,
        text: "第一行\n第二行",
        // jsdom 没有布局、画布量不出尺寸：不限落下的范围
        within: null,
        zoom: 1,
      }),
    );
    await act(async () => {});
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
  });

  it("粘贴：系统剪贴板读不到，或引擎不收导进来的内容 → 退回应用内剪贴板", async () => {
    installClipboard({ readError: new Error("没有权限") });
    await openEditor();
    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    await waitFor(() =>
      expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "paste", zoom: 1, target: ["d1", "p1"] }),
    );
    expect(mocks.clipboardImport).not.toHaveBeenCalled();

    installClipboard({ text: wrapInEnvelope(EXPORTED) });
    mocks.clipboardImport.mockImplementation(() => Promise.reject(new Error("引擎不收")));
    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    await waitFor(() => expect(mocks.clipboardAction).toHaveBeenCalledTimes(2));
    expect(mocks.clipboardImport).toHaveBeenCalledTimes(1);
  });

  it("粘贴：文本框粘不下去（引擎不收）也退回应用内剪贴板", async () => {
    installClipboard({ text: "外部文字" });
    await openEditor();
    mocks.clipboardImport.mockImplementation(() => Promise.reject(new Error("引擎不收")));

    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    await waitFor(() =>
      expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "paste", zoom: 1, target: ["d1", "p1"] }),
    );
  });

  it("旧内核没有系统 API，内部也没有图形时禁用粘贴按钮和箭头", async () => {
    await openEditor();
    for (const name of ["粘贴", "粘贴更多选项"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
    }
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
  });

  it("粘贴：根本没有异步剪贴板 API（联调 / 旧内核）→ 直接走应用内剪贴板", async () => {
    await openEditor(true, true);

    fireEvent.click(screen.getByRole("button", { name: "粘贴" }));
    await waitFor(() =>
      expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "paste", zoom: 1, target: ["d1", "p1"] }),
    );
    expect(mocks.clipboardImport).not.toHaveBeenCalled();
  });

  it("选择性粘贴：系统剪贴板里是文字 → 只列出「文本框」，确定后把文字交给 clipboard_import", async () => {
    installClipboard({ text: "外部文字" });
    await openEditor();

    await pick("粘贴", "选择性粘贴…");
    const dialog = await screen.findByRole("dialog", { name: "选择性粘贴" });
    await waitFor(() =>
      expect(within(dialog).getByRole("option", { name: "无格式文本" })).toHaveAttribute("aria-selected", "true"),
    );
    expect(
      within(dialog).queryByRole("option", { name: "图形（保留样式）" }),
    ).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() =>
      expect(mocks.clipboardImport).toHaveBeenCalledWith({
        target: ["d1", "p1"],
        json: null,
        text: "外部文字",
        within: null,
        zoom: 1,
      }),
    );
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
  });

  it("选择性粘贴：应用内剪贴板里有图形 → 列出「形状」，确定后与「粘贴」走同一条路", async () => {
    mocks.clipboardExport.mockImplementation(() => Promise.resolve(EXPORTED));
    await openEditor(true, true);

    await pick("粘贴", "选择性粘贴…");
    const dialog = await screen.findByRole("dialog", { name: "选择性粘贴" });
    const shapeOption = await within(dialog).findByRole("option", { name: "图形（保留样式）" });
    expect(shapeOption).toHaveAttribute("aria-selected", "true");
    expect(within(dialog).getAllByRole("option")).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));

    await waitFor(() =>
      expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "paste", zoom: 1, target: ["d1", "p1"] }),
    );
    expect(mocks.clipboardImport).not.toHaveBeenCalled();
  });

  it("选择性粘贴：两种来源同时可用，选图形不再读入外部文字", async () => {
    const api = installClipboard({ text: "外部文字" });
    mocks.clipboardExport.mockResolvedValue(EXPORTED);
    await openEditor();
    await pick("粘贴", "选择性粘贴…");
    const list = await screen.findByRole("listbox", { name: "粘贴为：" });
    const shape = await within(list).findByRole("option", {name:"图形（保留样式）"});
    expect(list).toHaveFocus();
    expect(shape).toHaveAttribute("aria-selected","false");
    fireEvent.keyDown(list, {key:"ArrowDown"});
    expect(shape).toHaveAttribute("aria-selected","true");
    fireEvent.keyDown(list, {key:"Enter"});
    await waitFor(() => expect(mocks.clipboardAction).toHaveBeenCalledWith({ action: "paste", zoom: 1, target: ["d1", "p1"] }));
    expect(api.readText).toHaveBeenCalledTimes(1);
    expect(mocks.clipboardImport).not.toHaveBeenCalled();
  });

  it("选择性粘贴：双击图形粘贴打开时的图形快照", async () => {
    const api = installClipboard({text:wrapInEnvelope(EXPORTED)});
    await openEditor();
    await pick("粘贴", "选择性粘贴…");
    const option = await screen.findByRole("option", {name:"图形（保留样式）"});
    api.readText.mockResolvedValue("其他内容");
    fireEvent.doubleClick(option);
    await waitFor(()=>expect(mocks.clipboardImport).toHaveBeenCalledWith({
        target: ["d1", "p1"],
      json:EXPORTED,text:null,within:null,zoom:1,
    }));
    expect(api.readText).toHaveBeenCalledTimes(1);
  });

  it("选择性粘贴：取消后忽略迟到的读取结果", async () => {
    let resolve!: (value:string) => void;
    const reading = new Promise<string>(done => { resolve=done; });
    installClipboard({text:"文字"});
    mocks.clipboardExport.mockImplementation(()=>reading);
    await openEditor();
    await pick("粘贴", "选择性粘贴…");
    const dialog = await screen.findByRole("dialog", {name:"选择性粘贴"});
    fireEvent.click(within(dialog).getByRole("button",{name:"取消"}));
    await act(async()=>{resolve(EXPORTED); await reading;});
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(mocks.clipboardImport).not.toHaveBeenCalled();
  });

  it("选择性粘贴：两边都是空的 → 说明没有可粘贴的内容、不能确定；取消不粘", async () => {
    installClipboard({ text: "" });
    await openEditor();

    await pick("粘贴", "选择性粘贴…");
    const dialog = await screen.findByRole("dialog", { name: "选择性粘贴" });
    await waitFor(() =>
      expect(within(dialog).getByText("剪贴板里没有可粘贴的内容。")).toBeInTheDocument(),
    );
    expect(within(dialog).queryByRole("option")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "确定" })).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.clipboardAction).not.toHaveBeenCalled();
    expect(mocks.clipboardImport).not.toHaveBeenCalled();
  });

  it("选择性粘贴：系统剪贴板与引擎导出都失败 → 当作空剪贴板，不弹错误", async () => {
    installClipboard({ readError: new Error("没有权限") });
    mocks.clipboardExport.mockImplementation(() => Promise.reject(new Error("boom")));
    await openEditor();

    await pick("粘贴", "选择性粘贴…");
    const dialog = await screen.findByRole("dialog", { name: "选择性粘贴" });
    await waitFor(() =>
      expect(within(dialog).getByText("剪贴板里没有可粘贴的内容。")).toBeInTheDocument(),
    );
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("文本▾：选中图形时开关经 text_style_set 下发，只带改动的那一项", async () => {
    await openEditor();

    await pick("文本", "自动换行");
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: emptyTextPatch,
      wrap: false,
      zoom: 1,
    });

    await pick("文本", "根据文字调整文本框大小");
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: emptyTextPatch,
      auto_fit: "resize_shape",
      zoom: 1,
    });

    await pick("文本", "不自动调整文本框大小");
    expect(mocks.setTextStyleOf).toHaveBeenLastCalledWith({
      style: emptyTextPatch,
      auto_fit: "none",
      zoom: 1,
    });
  });

  it("文本▾：空选区修改绘图默认值，点了不发样式命令", async () => {
    await openEditor(false);

    const menu = await openMenu("文本");
    for (const [role, name] of [
      ["menuitemradio", "不自动调整文本框大小"],
      ["menuitemradio", "根据文字调整文本框大小"],
      ["menuitemcheckbox", "自动换行"],
    ] as const) {
      const entry = within(menu).getByRole(role, { name });
      expect(entry).not.toHaveAttribute("aria-disabled");
    }
    fireEvent.click(within(menu).getByRole("menuitemcheckbox"));
    const updated=await openMenu("文本");
    expect(within(updated).getByRole("menuitemcheckbox")).toHaveAttribute("aria-checked","false");
    expect(mocks.setTextStyleOf).not.toHaveBeenCalled();
  });

  it("场景里带文字块属性时，「文本」下拉反映选中元素的现状", async () => {
    const [rect] = sceneWithRect().items;
    useScene(() =>
      Promise.resolve(
        sceneWithRect({
          items: [{ ...rect, text_wrap: false, auto_fit: "resize_shape" }],
          selection: selectionOfRect,
        }) as unknown as SceneDto,
      ),
    );
    render(<Harness />);
    await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());

    const menu = await openMenu("文本");
    expect(within(menu).getByRole("menuitemradio", { name: "不自动调整文本框大小" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(within(menu).getByRole("menuitemradio", { name: "根据文字调整文本框大小" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(menu).getByRole("menuitemcheckbox", { name: "自动换行" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});
