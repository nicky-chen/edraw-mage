import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks, active } = vi.hoisted(() => {
  /** 选区框：只带一个东南角手柄，够画布画出选中态。 */
  const selectionOf = (id: string) => ({
    ids: [id],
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
  });
  const style = {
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
  };
  const page = (index: number) => ({
    id: `p${index + 1}`,
    name: `页面-${index + 1}`,
    index,
    width: 842,
    height: 595,
    background: null,
    auto_expand: true,
  });
  /** 两页：第一页一个带文字的图形 e1，第二页一个文本框 e3（文字里都有「节点」）。 */
  const sceneOf = (overrides: Record<string, unknown> = {}) => {
    // `doc` 是「在默认值上改几个字段」，其余字段整体替换
    const { doc = {}, ...rest } = overrides;
    const active = (doc as { active_page?: number }).active_page ?? 0;
    const item = (id: string, kind: string, raw: string, x: number) => ({
      id,
      kind,
      x,
      y: 100,
      width: 120,
      height: 80,
      rotation: 0,
      flip_h: false,
      flip_v: false,
      path: kind === "text" ? null : "M0 0 H120 V80 H0 Z",
      marker_path: null,
      fill: kind === "text" ? null : "#ffffff",
      stroke: "#191919",
      stroke_width: 1,
      stroke_dasharray: null,
      dash: "solid",
      shadow: null,
      detail_path: null,
      shape: kind === "text" ? null : "rectangle",
      connector_kind: null,
      begin_arrow: null,
      end_arrow: null,
      text: [],
      raw_text: raw,
      ends: [],
    });
    return {
      doc: {
        id: "d1",
        title: "未命名文档",
        page_count: 2,
        active_page: active,
        can_undo: true,
        can_redo: false,
        dirty: false,
        ...(doc as object),
      },
      page: page(active),
      items:
        active === 0
          ? [item("e1", "shape", "开始节点", 100)]
          : [item("e3", "text", "另一页节点", 100)],
      selection: null,
      marquee: null,
      guides: [],
      pages: [page(0), page(1)],
      glue_points: [],
      waypoints: [],
      text_defaults: style,
      content_bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
      ...rest,
    };
  };
  const symbol = (id: string, width: number, height: number, path: string) => ({
    id,
    name: "",
    width,
    height,
    path,
    details: "",
    filled: true,
  });
  const symbolGroups = [
    {
      category: "basic",
      name: "",
      symbols: [symbol("rectangle", 120, 80, "M0 0 H120 V80 H0 Z")],
    },
  ];
  // 替身记住当前活动页：切页之后，其它命令回的场景停在切过去的那一页
  const active = { page: 0 };
  const scene = () => Promise.resolve(sceneOf({ doc: { active_page: active.page } }));
  return {
    sceneOf,
    symbolGroups,
    active,
    mocks: {
      newDocument: vi.fn(scene),
      // 新建之后会话会刷新文档列表（标签条的数据）：这里只需要它有得调
      docList: vi.fn(() => Promise.resolve([])),
      getScene: vi.fn(scene),
      restoreDocument: vi.fn(() => Promise.resolve(null)),
      insertShape: vi.fn(scene),
      setSelection: vi.fn(scene),
      pickAt: vi.fn(() =>
        Promise.resolve(
          sceneOf({ doc: { active_page: active.page }, selection: selectionOf("e1") }),
        ),
      ),
      marqueeSelect: vi.fn(scene),
      deleteSelection: vi.fn(scene),
      beginGesture: vi.fn(scene),
      updateGesture: vi.fn(scene),
      endGesture: vi.fn(scene),
      cancelGesture: vi.fn(scene),
      undoScene: vi.fn(scene),
      redoScene: vi.fn(scene),
      insertText: vi.fn(() =>
        Promise.resolve(
          sceneOf({
            items: [
              {
                id: "t1",
                kind: "text",
                x: 341,
                y: 277,
                width: 160,
                height: 40,
                rotation: 0,
                flip_h: false,
                flip_v: false,
                path: null,
                marker_path: null,
                fill: null,
                stroke: "#191919",
                stroke_width: 1,
                stroke_dasharray: null,
                dash: "solid",
                shadow: null,
                detail_path: null,
                shape: null,
                connector_kind: null,
                begin_arrow: null,
                end_arrow: null,
                text: [],
                raw_text: "",
                ends: [],
              },
            ],
            selection: selectionOf("t1"),
          }),
        ),
      ),
      connectorInsert: vi.fn(scene),
      connectedShapeInsert: vi.fn(scene),
      selectAllElements: vi.fn(scene),
      arrangeElements: vi.fn(scene),
      clipboardAction: vi.fn(scene),
      setElementStyle: vi.fn(scene),
      setTextStyleOf: vi.fn(scene),
      commitElementText: vi.fn(scene),
      // 切页：切到第几页，之后的场景就停在第几页
      pageAction: vi.fn((req: { action: { kind: string; index?: number } }) => {
        if (req.action.kind === "switch") active.page = req.action.index ?? 0;
        return Promise.resolve(sceneOf({ doc: { active_page: active.page } }));
      }),
      hoverGuides: vi.fn(() => Promise.resolve([])),
      gluePointsOf: vi.fn(() => Promise.resolve([])),
      pagesRender: vi.fn(() =>
        Promise.resolve([
          {
            index: 0,
            id: "p1",
            name: "页面-1",
            width: 842,
            height: 595,
            background: null,
            items: [],
          },
          {
            index: 1,
            id: "p2",
            name: "页面-2",
            width: 842,
            height: 595,
            background: null,
            items: [],
          },
        ]),
      ),
      copyStyle: vi.fn(scene),
      applyTheme: vi.fn(scene),
      themeCatalog: vi.fn(() => Promise.resolve([])),
      symbolCatalog: vi.fn(() => Promise.resolve(symbolGroups)),
      stencilImport: vi.fn(() => Promise.reject(new Error("没有配置导入替身"))),
      fontFamilies: vi.fn(() => Promise.resolve([])),
      textFind: vi.fn(() =>
        Promise.resolve([{ page_index: 1, element_id: "e3", start: 3, len: 2 }]),
      ),
      // Mermaid 绘图对话框用（这些用例不打开它，给个空实现即可）
      mermaidParse: vi.fn(() => Promise.resolve({ issues: [], preview: null })),
      mermaidInsert: vi.fn(scene),
      textReplace: vi.fn(() => Promise.resolve(sceneOf({ doc: { active_page: active.page } }))),
      docStats: vi.fn(() => Promise.resolve([])),
    },
  };
});

vi.mock("@/lib/ipc", () => ({
  appSettingsGet: vi.fn(() => Promise.resolve({})),
  getAppInfo: vi.fn(() => Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" })),
  IpcError: class IpcError extends Error {
    code: string;
    constructor(code: string, message: string) {
      super(message);
      this.code = code;
    }
  },
  // 快速样式目录：编辑器打开时取一次；空目录就够（这里不测样式）
  quickStyleCatalog: vi.fn(() => Promise.resolve({ shape: [], connector: [], text: [] })),
  ...mocks,
}));

import { useEffect } from "react";

import { EditorView } from "@/editor/EditorView";
import { useEditorSession } from "@/editor/useEditorSession";
import { changeLanguage } from "@/i18n";

/**
 * 最小的外壳：建好会话、打开一个文档，然后把编辑器视图挂上。
 * `onNewDoc` / `onCloseDoc` 是外壳可以给编辑器的两个回调（不给就用会话自己的行为）。
 */
function Shell({
  onNewDoc,
  onCloseDoc,
  onBack,
}: {
  onNewDoc?: () => void;
  onCloseDoc?: () => void;
  onBack?: () => void;
}) {
  const session = useEditorSession();
  const createDoc = session.createDoc;
  useEffect(() => {
    void createDoc();
  }, [createDoc]);
  return (
    <EditorView
      session={session}
      onBack={onBack ?? (() => undefined)}
      onOpenSettings={() => undefined}
      onNewDoc={onNewDoc}
      onCloseDoc={onCloseDoc}
    />
  );
}

/** jsdom 没有布局：把画布的尺寸报成 1000×700，并等撤销按钮可用（场景到位）。 */
async function openEditor(props: Parameters<typeof Shell>[0] = {}) {
  const width = vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(1000);
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(700);
  const view = render(<Shell {...props} />);
  await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeEnabled());
  return {
    ...view,
    restore: () => {
      width.mockRestore();
      height.mockRestore();
    },
  };
}

const fileMenu = async () => {
  fireEvent.click(screen.getByRole("button", { name: "文件" }));
  return screen.findByRole("menu", { name: "文件" });
};

beforeEach(async () => {
  await changeLanguage("zh");
  active.page = 0;
  window.localStorage.setItem("language", "zh");
  window.localStorage.removeItem("editor.view");
  window.localStorage.removeItem("editor.ribbonCollapsed");
  for (const fn of Object.values(mocks)) fn.mockClear();
});

describe("编辑器 · 查找和替换", () => {
  it("Cmd / Ctrl + F 打开对话框；跳到命中时切页、选中元素；Esc 只关对话框，不清空选中", async () => {
    const view = await openEditor();
    try {
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      const dialog = await screen.findByRole("dialog", { name: "查找和替换" });
      const findInput = within(dialog).getByRole("searchbox", { name: "查找" });
      fireEvent.change(findInput, { target: { value: "节点" } });
      await waitFor(() =>
        expect(within(dialog).getByRole("status")).toHaveTextContent("第 1 / 1 个"),
      );
      expect(mocks.textFind).toHaveBeenCalledWith({
        query: "节点",
        case_sensitive: false,
        whole_word: false,
      });
      // 命中在第二页：跳过去要切页（已有的 page 命令），再选中那个元素
      fireEvent.click(within(dialog).getByRole("button", { name: "下一个" }));
      await waitFor(() =>
        expect(mocks.pageAction).toHaveBeenCalledWith({
          action: { kind: "switch", index: 1 },
          zoom: expect.any(Number),
        }),
      );
      expect(mocks.setSelection).toHaveBeenCalledWith({ ids: ["e3"], zoom: expect.any(Number) });
      // Esc 关掉对话框；编辑器自己的「Esc 取消选择」不跟着触发
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
      expect(mocks.setSelection).toHaveBeenCalledTimes(1);
      expect(mocks.deleteSelection).not.toHaveBeenCalled();
    } finally {
      view.restore();
    }
  });

  it("替换走引擎的一次可撤销替换（带当前命中），回来后重取场景", async () => {
    const view = await openEditor();
    try {
      fireEvent.keyDown(window, { key: "f", metaKey: true });
      const dialog = await screen.findByRole("dialog", { name: "查找和替换" });
      fireEvent.change(within(dialog).getByRole("searchbox", { name: "查找" }), {
        target: { value: "节点" },
      });
      await waitFor(() =>
        expect(within(dialog).getByRole("status")).toHaveTextContent("第 1 / 1 个"),
      );
      fireEvent.change(within(dialog).getByRole("textbox", { name: "替换为" }), {
        target: { value: "步骤" },
      });
      const getSceneBefore = mocks.getScene.mock.calls.length;
      fireEvent.click(within(dialog).getByRole("button", { name: "替换" }));
      await waitFor(() => expect(mocks.textReplace).toHaveBeenCalledTimes(1));
      expect(mocks.textReplace).toHaveBeenCalledWith({
        query: "节点",
        replacement: "步骤",
        case_sensitive: false,
        whole_word: false,
        scope: "current",
        element_id: "e3",
        start: 3,
        zoom: expect.any(Number),
      });
      // 场景以引擎为准：替换后重取一次
      await waitFor(() => expect(mocks.getScene.mock.calls.length).toBeGreaterThan(getSceneBefore));
    } finally {
      view.restore();
    }
  });

  it("对话框开着时编辑器的快捷键不响应（Delete 不删东西）", async () => {
    const view = await openEditor();
    try {
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      await screen.findByRole("dialog", { name: "查找和替换" });
      fireEvent.keyDown(window, { key: "Delete" });
      expect(mocks.deleteSelection).not.toHaveBeenCalled();
      // 输入框里的 Cmd + F 不重复打开
      const input = screen.getByRole("searchbox", { name: "查找" });
      fireEvent.keyDown(input, { key: "f", ctrlKey: true });
      expect(screen.getAllByRole("dialog")).toHaveLength(1);
    } finally {
      view.restore();
    }
  });
});

describe("编辑器 · 演示快捷键", () => {
  it("F5 从首页开始演示；Shift + F5 从当前页开始", async () => {
    const view = await openEditor();
    try {
      fireEvent.keyDown(window, { key: "F5" });
      const first = await screen.findByRole("dialog", { name: "幻灯片演示" });
      expect(await within(first).findByText("1 / 2")).toBeInTheDocument();
      expect(within(first).getByText("页面-1")).toBeInTheDocument();
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      // 先跳到第二页（借查找和替换的「下一个」），再从当前页开始：只剩第二页
      fireEvent.keyDown(window, { key: "f", ctrlKey: true });
      const find = await screen.findByRole("dialog", { name: "查找和替换" });
      fireEvent.change(within(find).getByRole("searchbox", { name: "查找" }), {
        target: { value: "节点" },
      });
      await waitFor(() =>
        expect(within(find).getByRole("status")).toHaveTextContent("第 1 / 1 个"),
      );
      fireEvent.click(within(find).getByRole("button", { name: "下一个" }));
      await waitFor(() => expect(mocks.pageAction).toHaveBeenCalled());
      fireEvent.keyDown(window, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());

      await act(async () => {});
      fireEvent.keyDown(window, { key: "F5", shiftKey: true });
      const current = await screen.findByRole("dialog", { name: "幻灯片演示" });
      expect(await within(current).findByText("1 / 1")).toBeInTheDocument();
      expect(within(current).getByText("页面-2")).toBeInTheDocument();
    } finally {
      view.restore();
    }
  });
});

describe("编辑器 · 字体符号", () => {
  /** 打开「字体符号」并点一个字符。 */
  async function pickSymbolChar(char: string) {
    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    fireEvent.click(screen.getByRole("button", { name: "字体符号" }));
    const menu = await screen.findByRole("menu", { name: "字体符号" });
    fireEvent.click(within(menu).getByRole("button", { name: char }));
  }

  it("没在编辑文字：创建带字符的文本框，不再异步补写", async () => {
    const view = await openEditor();
    try {
      await pickSymbolChar("✓");
      expect(mocks.insertText).toHaveBeenCalledTimes(1);
      expect(mocks.insertText).toHaveBeenCalledWith(
        expect.objectContaining({ content: "✓", zoom: expect.any(Number) }),
      );
      expect(mocks.commitElementText).not.toHaveBeenCalled();
    } finally {
      view.restore();
    }
  });

  it("正在编辑文字：字符写进正在编辑的那个元素（走已有的文字提交）", async () => {
    const view = await openEditor();
    try {
      // 双击图形进入文字编辑
      const item = document.querySelector('[data-element-id="e1"]');
      const viewport = document.querySelector("[data-canvas-viewport]");
      if (!item || !viewport) throw new Error("画布没有渲染出来");
      fireEvent.pointerDown(item, {
        button: 0,
        buttons: 1,
        clientX: 160,
        clientY: 140,
        pointerId: 7,
      });
      fireEvent.pointerUp(viewport, { button: 0, clientX: 160, clientY: 140, pointerId: 7 });
      fireEvent.doubleClick(viewport, { clientX: 160, clientY: 140 });
      const editor = await screen.findByRole("textbox", { name: "文字编辑" });
      editor.textContent = "未提交草稿";

      await pickSymbolChar("★");
      // jsdom 没有 execCommand：退一步把字符追加到原文末尾提交
      expect(mocks.insertText).not.toHaveBeenCalled();
      await waitFor(() =>
        expect(mocks.commitElementText).toHaveBeenCalledWith({
          id: "e1",
          content: "未提交草稿★",
          zoom: expect.any(Number),
        }),
      );
      await waitFor(() =>
        expect(screen.queryByRole("textbox", { name: "文字编辑" })).not.toBeInTheDocument(),
      );
    } finally {
      view.restore();
    }
  });
});

describe("编辑器 · 文件弹层里的新建与关闭", () => {
  it("外壳给了回调就走外壳的（多文档标签做好后由外壳加确认）", async () => {
    const onNewDoc = vi.fn();
    const onCloseDoc = vi.fn();
    const onBack = vi.fn();
    const view = await openEditor({ onNewDoc, onCloseDoc, onBack });
    try {
      mocks.newDocument.mockClear();
      const menu = await fileMenu();
      fireEvent.click(within(menu).getByRole("menuitem", { name: "新建" }));
      const submenu = await within(menu).findByRole("group", { name: "新建" });
      fireEvent.click(within(submenu).getByRole("menuitem", { name: "空白绘图" }));
      expect(onNewDoc).toHaveBeenCalledTimes(1);
      expect(mocks.newDocument).not.toHaveBeenCalled();

      const second = await fileMenu();
      fireEvent.click(within(second).getByRole("menuitem", { name: "关闭文档" }));
      expect(onCloseDoc).toHaveBeenCalledTimes(1);
      expect(onBack).not.toHaveBeenCalled();

      // 「从模板…」回首页：模板在首页
      const third = await fileMenu();
      fireEvent.mouseMove(within(third).getByRole("menuitem", { name: "新建" }));
      const sub3 = await within(third).findByRole("group", { name: "新建" });
      fireEvent.click(within(sub3).getByRole("menuitem", { name: "从模板…" }));
      expect(onBack).toHaveBeenCalledTimes(1);
    } finally {
      view.restore();
    }
  });

  it("外壳没给回调：新建走会话自己的新建（doc_new），关闭文档清掉会话并回到首页", async () => {
    const onBack = vi.fn();
    const view = await openEditor({ onBack });
    try {
      expect(mocks.newDocument).toHaveBeenCalledTimes(1);
      const menu = await fileMenu();
      fireEvent.click(within(menu).getByRole("menuitem", { name: "新建" }));
      const submenu = await within(menu).findByRole("group", { name: "新建" });
      fireEvent.click(within(submenu).getByRole("menuitem", { name: "空白绘图" }));
      expect(mocks.newDocument).toHaveBeenCalledTimes(2);

      const second = await fileMenu();
      fireEvent.click(within(second).getByRole("menuitem", { name: "关闭文档" }));
      expect(onBack).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(screen.getByRole("button", { name: "撤销" })).toBeDisabled());
    } finally {
      view.restore();
    }
  });
});
