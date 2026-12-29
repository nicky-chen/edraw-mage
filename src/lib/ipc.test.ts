import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, isTauri: isTauriMock }));

import {
  appSettingsGet,
  appSettingsSet,
  applyTheme,
  previewTheme,
  arrangeElements,
  assetGet,
  clipboardAction,
  clipboardExport,
  clipboardImport,
  commitElementText,
  connectedShapeInsert,
  connectorInsert,
  copyStyle,
  docList,
  docOpen,
  docStats,
  exportDxf,
  exportFlowSvg,
  exportPdf,
  exportSvg,
  fileSave,
  fontFamilies,
  getAppInfo,
  getScene,
  gluePointsOf,
  hoverGuides,
  imageReadFile,
  insertImage,
  insertText,
  IpcError,
  mermaidInsert,
  mermaidParse,
  newDocument,
  newDocFromTemplate,
  pageAction,
  pagesRender,
  qrcodeEncode,
  quickStyleCatalog,
  redoToScene,
  pickImageFile,
  replaceImage,
  preloadDocument,
  restoreDocument,
  selectAllElements,
  selectByKind,
  setElementStyle,
  slideshowList,
  slideshowRemove,
  slideshowSave,
  setTextStyleOf,
  stencilImport,
  symbolCatalog,
  symbolRemove,
  libraryEdit,
  symbolSave,
  textFind,
  textReplace,
  templateCatalog,
  themeCatalog,
  undoToScene,
} from "@/lib/ipc";
import type { AppSettings } from "@/lib/types/bindings/AppSettings";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";

/** 一份应用设置替身（每项都动了，便于断言原样往返）。 */
const settings: AppSettings = {
  text: {
    font_family: "PingFang SC",
    font_size: 14,
    color: "#017fff",
    bold: true,
    italic: false,
    underline: false,
  },
  shape: { fill_color: "#d9ecff", stroke_color: "#0b5ed7" },
  connector: { kind: "curved", end_arrow: "open", width: 2, dash: "dash" },
  page: { size: "Letter", orientation: "portrait" },
  history_limit: 120,
  freehand_smoothing: false,
  mcp_enabled: false,
};

/** 替身 fetch：只实现 ipc.ts 用到的 ok / status / json。 */
function stubFetch(ok: boolean, status: number, payload: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok, status, json: async () => payload });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

function sentBody(fetchMock: ReturnType<typeof vi.fn>) {
  const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
  return JSON.parse(String(init.body)) as unknown;
}

describe("ipc · 联调桥通道（普通浏览器）", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(false);
    invokeMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("启动预读只消费一次，后续恢复重新读取当前状态", async () => {
    const first = stubFetch(true, 200, { items: [], doc: { id: "first" } });
    first.mockResolvedValueOnce({ ok: true, status: 200, json: async () => [{ id: "first" }] });
    preloadDocument();
    preloadDocument();
    expect(await docList()).toEqual([{ id: "first" }]);
    expect(first).toHaveBeenCalledTimes(2);
    expect(first.mock.calls.map((c) => c[0])).toEqual(["/ipc/doc_list", "/ipc/doc_restore"]);
    const next = stubFetch(true, 200, null);
    expect((await restoreDocument())?.doc.id).toBe("first");
    expect(next).not.toHaveBeenCalled();
    expect(await restoreDocument()).toBeNull();
    expect(next).toHaveBeenCalledTimes(1);
    expect(sentBody(next)).toEqual({ compact: true, flat: true });
    const list = stubFetch(true, 200, []);
    expect(await docList()).toEqual([]);
    expect(list).toHaveBeenCalledTimes(1);
  });

  it("预读失败交给会话报告，下一次恢复能重试", async () => {
    stubFetch(false, 400, { code: "invalid_input", message: "读取失败" });
    preloadDocument();
    await expect(docList()).rejects.toBeInstanceOf(IpcError);
    await expect(restoreDocument()).rejects.toBeInstanceOf(IpcError);
    stubFetch(true, 200, null);
    expect(await restoreDocument()).toBeNull();
  });

  it("打开和恢复按实例顺序还原样式、编号、文字与独立位置", async () => {
    const packed = {
      items: [
        { fill: "#215b77", text: [{ content: "", style: { bold: true } }] },
        { text: [{ content: "换" }, { content: "行" }], raw_text: "换\n行" },
      ],
      instances: [
        [0, "a", 80, 3, -1.25, 0, 82.375, 14, 0, ["甲", 2, 1, 12]],
        [1, "b", 40, 4, null, null, null],
        [0, "c", 30, 5, { min_x: 7 }, 101, ["乙", 4, 5, 19]],
      ],
    };
    stubFetch(true, 200, packed);
    const scene = await restoreDocument();
    expect(scene?.instances).toBeUndefined();
    expect(scene?.items.map((i) => [i.id, i.x, i.shape_number, i.raw_text])).toEqual([
      ["a", 80, 0, "甲"],
      ["b", 40, undefined, "换\n行"],
      ["c", 30, 101, "乙"],
    ]);
    expect(scene?.items[0].paint_bounds).toEqual({
      min_x: -1.25,
      min_y: 0,
      max_x: 82.375,
      max_y: 14,
    });
    expect(scene?.items[1].paint_bounds).toBeUndefined();
    expect(scene?.items[2]).toMatchObject({
      fill: "#215b77",
      paint_bounds: { min_x: 7 },
      text: [{ content: "乙", x: 4, y: 5, width: 19, style: { bold: true } }],
    });
    const fetchMock = stubFetch(true, 200, { scene: packed, docs: [] });
    const req = { id: "doc", zoom: 1 };
    expect((await docOpen(req)).scene).toEqual(scene);
    expect(sentBody(fetchMock)).toEqual({ req, compact: true, flat: true });
  });

  it("按 Tauri invoke 的参数约定 POST /ipc/:command", async () => {
    const fetchMock = stubFetch(true, 200, { doc: { title: "联调" }, items: [] });
    const scene = await newDocument({ template: "blank", title: "联调" });

    expect(scene.doc.title).toBe("联调");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe("/ipc/doc_new");
    expect(init.method).toBe("POST");
    expect(sentBody(fetchMock)).toEqual({ req: { template: "blank", title: "联调" } });
  });

  it("无入参的命令发送空对象", async () => {
    const fetchMock = stubFetch(true, 200, { version: "0.1.0", os: "macos", arch: "aarch64" });
    const info = await getAppInfo();

    expect(info.version).toBe("0.1.0");
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/app_info");
    expect(sentBody(fetchMock)).toEqual({});
  });

  it("应用设置：读取发空对象，整体写回挂在形参 settings 下", async () => {
    const fetchMock = stubFetch(true, 200, settings);

    await expect(appSettingsGet()).resolves.toEqual(settings);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/app_settings_get");
    expect(sentBody(fetchMock)).toEqual({});

    // 写回的是最终生效的那一份（越界的值由后端夹过）
    await expect(appSettingsSet(settings)).resolves.toEqual(settings);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/ipc/app_settings_set");
    const [, write] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(JSON.parse(String(write.body))).toEqual({ settings });
  });

  it("后端错误转成带 code 的 IpcError", async () => {
    stubFetch(false, 400, { code: "not_found", message: "未找到: 尚未打开文档" });

    await expect(getScene(1)).rejects.toMatchObject({
      name: "IpcError",
      code: "not_found",
      message: "未找到: 尚未打开文档",
    });
  });

  it("没有错误体的非 2xx 响应归为 unknown", async () => {
    stubFetch(false, 500, null);
    await expect(getScene(1)).rejects.toMatchObject({ code: "unknown", message: "HTTP 500" });
  });

  it("读取中断进入失败分支，合法的空文档仍返回 null", async () => {
    const fetch = stubFetch(true, 200, null);
    fetch.mockResolvedValueOnce({ ok: true, json: async () => JSON.parse("[") });
    await expect(restoreDocument()).rejects.toBeInstanceOf(IpcError);
    await expect(restoreDocument()).resolves.toBeNull();
  });

  it("目录拒绝空值和非列表，允许重试返回空列表", async () => {
    stubFetch(true, 200, null);
    await expect(symbolCatalog()).rejects.toBeInstanceOf(IpcError);
    stubFetch(true, 200, {});
    await expect(themeCatalog()).rejects.toBeInstanceOf(IpcError);
    stubFetch(true, 200, []);
    await expect(symbolCatalog()).resolves.toEqual([]);
  });

  it("联调桥没启动（fetch 直接失败）也是 IpcError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(getAppInfo()).rejects.toMatchObject({
      code: "unknown",
      message: "Failed to fetch",
    });
  });

  it("按类型选择 / 粘贴到此处：入参挂在 req 下，与 Rust 命令形参一致", async () => {
    const fetchMock = stubFetch(true, 200, { doc: { title: "类型" }, items: [] });
    const bodyOf = (call: number) =>
      JSON.parse(String((fetchMock.mock.calls[call] as [string, RequestInit])[1].body));
    await selectByKind({ kinds: ["connector"], zoom: 1.5 });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/selection_by_kind");
    expect(bodyOf(0)).toEqual({ req: { kinds: ["connector"], zoom: 1.5 } });

    await clipboardAction({ action: "paste", zoom: 1, at: { x: 30, y: 40 } });
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/ipc/clipboard");
    expect(bodyOf(1)).toEqual({ req: { action: "paste", zoom: 1, at: { x: 30, y: 40 } } });
    // 不给落点：请求里不带 at
    await clipboardAction({ action: "paste", zoom: 1 });
    expect(bodyOf(2)).toEqual({ req: { action: "paste", zoom: 1 } });
  });

  it("按类型选择 / 剪贴板导出导入走联调桥：命令名与入参名同 Rust 侧一一对应", async () => {
    const fetchMock = vi.fn();
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ doc: {}, items: [] }) });
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => "[]" });
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ doc: {}, items: [] }) });
    vi.stubGlobal("fetch", fetchMock);

    await selectByKind({ kinds: ["connector"], zoom: 1 });
    expect(await clipboardExport()).toBe("[]");
    await clipboardImport({ json: "[]", text: null, within: null, zoom: 1 });

    expect(fetchMock.mock.calls.map(([url, init]) => [url, JSON.parse(String(init.body))])).toEqual(
      [
        ["/ipc/selection_by_kind", { req: { kinds: ["connector"], zoom: 1 } }],
        ["/ipc/clipboard_export", {}],
        ["/ipc/clipboard_import", { req: { json: "[]", text: null, within: null, zoom: 1 } }],
      ],
    );
  });

  it("模板目录与从模板新建：联调桥通道原样返回目录 / 场景", async () => {
    const catalog = { categories: [{ id: "featured", subcategories: [] }] };
    const fetchMock = stubFetch(true, 200, catalog);
    await expect(templateCatalog({ zoom: 0.25 })).resolves.toEqual(catalog);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/template_catalog");
    expect(sentBody(fetchMock)).toEqual({ req: { zoom: 0.25 } });

    const scene = { doc: { title: "模板" }, items: [] };
    stubFetch(true, 200, scene);
    await expect(newDocFromTemplate({ template: "weekly", zoom: 1 })).resolves.toEqual(scene);
  });

  it("历史多步跳转：POST /ipc/undo_to 与 /ipc/redo_to，入参挂在形参 req 下", async () => {
    const scene = { doc: { title: "联调" }, items: [], history: { undo: [], redo: [], limit: 60 } };
    const fetchMock = stubFetch(true, 200, scene);

    await expect(undoToScene({ steps: 3, zoom: 1 })).resolves.toEqual(scene);
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/undo_to");
    expect(JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body))).toEqual({
      req: { steps: 3, zoom: 1 },
    });

    await expect(redoToScene({ steps: 1, zoom: 0.5 })).resolves.toEqual(scene);
    expect(fetchMock.mock.calls[1]?.[0]).toBe("/ipc/redo_to");
    expect(JSON.parse(String((fetchMock.mock.calls[1] as [string, RequestInit])[1].body))).toEqual({
      req: { steps: 1, zoom: 0.5 },
    });
  });
});

describe("ipc · 桌面通道（Tauri）", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("走 invoke，不碰 fetch", async () => {
    invokeMock.mockResolvedValue({ version: "0.1.0", os: "macos", arch: "aarch64" });
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const info = await getAppInfo();

    expect(info.version).toBe("0.1.0");
    expect(invokeMock).toHaveBeenCalledWith("app_info", undefined);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("入参挂在形参名下，与 Rust 命令签名一致", async () => {
    invokeMock.mockResolvedValue({ title: "桌面", page_count: 1 });
    await newDocument({ template: "blank", title: null });

    expect(invokeMock).toHaveBeenCalledWith("doc_new", {
      req: { template: "blank", title: null },
    });
  });

  it("按类型选择走 invoke，入参是 req", async () => {
    invokeMock.mockResolvedValue({ title: "桌面", items: [] });
    await selectByKind({ kinds: ["shape", "text"], zoom: 2 });

    expect(invokeMock).toHaveBeenCalledWith("selection_by_kind", {
      req: { kinds: ["shape", "text"], zoom: 2 },
    });
  });

  it("应用设置：命令名与入参名同 Rust 侧一致", async () => {
    invokeMock.mockResolvedValue(settings);

    await appSettingsGet();
    expect(invokeMock).toHaveBeenLastCalledWith("app_settings_get", undefined);

    await appSettingsSet(settings);
    expect(invokeMock).toHaveBeenLastCalledWith("app_settings_set", { settings });
  });

  it("invoke 抛出的错误对象同样归一成 IpcError", async () => {
    invokeMock.mockRejectedValue({ code: "invalid_input", message: "无效输入: x" });
    const error = await newDocument().catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IpcError);
    expect(error).toMatchObject({ code: "invalid_input", message: "无效输入: x" });
  });

  it("非结构化错误归为 unknown", async () => {
    invokeMock.mockRejectedValue("boom");
    await expect(getAppInfo()).rejects.toMatchObject({ code: "unknown", message: "boom" });
  });

  it("排列 / 剪贴板 / 样式 / 文字 / 页面 / 符号 / 草稿恢复：命令名与入参名同 Rust 侧一一对应", async () => {
    invokeMock.mockResolvedValue(null);
    const zoom = 1;
    const stroke = { color: "#191919", width: 2, dash: null, opacity: 0.5 };
    const emptyStyle = {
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
    const styleRequest: StyleRequest = {
      fill: { kind: "solid", color: "#ffffff", opacity: 1, gradient: null },
      stroke,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      text_color: "#191919",
      zoom,
    };

    await insertText({ x: 1, y: 2, width: 3, height: 4, zoom });
    await connectorInsert({
      start: { x: 1, y: 2 },
      end: { x: 3, y: 4 },
      connector: "straight",
      zoom,
    });
    await connectedShapeInsert({ source: "a", port: 1, shape: "ellipse", zoom });
    await selectAllElements(zoom);
    await arrangeElements({ action: { kind: "nudge", dx: 1, dy: 0 }, zoom });
    // 新增的排列动作：对齐的参照物、分布的基准、尺寸 / 位置 / 旋转 / 调整为一样
    await arrangeElements({ action: { kind: "align", alignment: "left", target: "page" }, zoom });
    await arrangeElements({
      action: { kind: "distribute", axis: "horizontal", basis: "center", target: "selection" },
      zoom,
    });
    await arrangeElements({ action: { kind: "set_size", width: 100 }, zoom });
    await arrangeElements({ action: { kind: "set_position", x: 10, y: 20 }, zoom });
    await arrangeElements({ action: { kind: "set_rotation", degrees: 90 }, zoom });
    await arrangeElements({ action: { kind: "make_same", what: "width" }, zoom });
    await quickStyleCatalog({ theme: "business" });
    await clipboardAction({ action: "copy", zoom });
    await setElementStyle(styleRequest);
    await setTextStyleOf({ style: { ...emptyStyle, bold: true }, zoom });
    await gluePointsOf({ id: "a" });
    await hoverGuides({ id: "a" });
    await commitElementText({ id: "a", content: "你好", zoom });
    await pageAction({ action: { kind: "switch", index: 1 }, zoom });
    await pageAction({ action: { kind: "resize", width: 1000, height: 700 }, zoom });
    await pageAction({ action: { kind: "background", color: "#fff8ef" }, zoom });
    await copyStyle({ source: "a", targets: ["b"], zoom });
    await previewTheme({ theme: "business", zoom, scheme: 1 });
    await applyTheme({ theme: "business", zoom });
    invokeMock.mockResolvedValueOnce([]);
    await themeCatalog();
    await fontFamilies();
    invokeMock.mockResolvedValueOnce([]);
    await symbolCatalog();
    await pagesRender();
    await stencilImport({ json: '{"schema":1}' });
    await libraryEdit({ kind: "create", name: "图库" });
    await symbolSave({ ids: ["a"], name: "方框" });
    await symbolRemove({ symbol: "my_library/box" });
    const restored = await restoreDocument();

    expect(restored).toBeNull();
    expect(invokeMock.mock.calls).toEqual([
      ["text_insert", { req: { x: 1, y: 2, width: 3, height: 4, zoom } }],
      [
        "connector_insert",
        { req: { start: { x: 1, y: 2 }, end: { x: 3, y: 4 }, connector: "straight", zoom } },
      ],
      ["connected_shape_insert", { req: { source: "a", port: 1, shape: "ellipse", zoom } }],
      ["selection_all", { req: { zoom } }],
      ["arrange", { req: { action: { kind: "nudge", dx: 1, dy: 0 }, zoom } }],
      ["arrange", { req: { action: { kind: "align", alignment: "left", target: "page" }, zoom } }],
      [
        "arrange",
        {
          req: {
            action: {
              kind: "distribute",
              axis: "horizontal",
              basis: "center",
              target: "selection",
            },
            zoom,
          },
        },
      ],
      ["arrange", { req: { action: { kind: "set_size", width: 100 }, zoom } }],
      ["arrange", { req: { action: { kind: "set_position", x: 10, y: 20 }, zoom } }],
      ["arrange", { req: { action: { kind: "set_rotation", degrees: 90 }, zoom } }],
      ["arrange", { req: { action: { kind: "make_same", what: "width" }, zoom } }],
      ["quick_style_catalog", { req: { theme: "business" } }],
      ["clipboard", { req: { action: "copy", zoom } }],
      ["element_style_set", { req: styleRequest }],
      ["text_style_set", { req: { style: { ...emptyStyle, bold: true }, zoom } }],
      ["glue_points_get", { req: { id: "a" } }],
      ["hover_guides", { req: { id: "a" } }],
      ["text_commit", { req: { id: "a", content: "你好", zoom } }],
      ["page", { req: { action: { kind: "switch", index: 1 }, zoom } }],
      ["page", { req: { action: { kind: "resize", width: 1000, height: 700 }, zoom } }],
      ["page", { req: { action: { kind: "background", color: "#fff8ef" }, zoom } }],
      ["style_copy", { req: { source: "a", targets: ["b"], zoom } }],
      ["theme_preview", { req: { theme: "business", zoom, scheme: 1 } }],
      ["theme_apply", { req: { theme: "business", zoom } }],
      ["theme_catalog", undefined],
      ["font_families", undefined],
      ["symbol_catalog", undefined],
      ["pages_render", undefined],
      ["stencil_import", { req: { json: '{"schema":1}' } }],
      ["library_edit", { req: { kind: "create", name: "图库" } }],
      ["symbol_save", { req: { ids: ["a"], name: "方框" } }],
      ["symbol_remove", { req: { symbol: "my_library/box" } }],
      ["doc_restore", { compact: true, flat: true }],
    ]);
  });

  it("按类型选择 / 剪贴板导出导入：命令名与入参名同 Rust 侧一一对应", async () => {
    invokeMock.mockResolvedValue(null);

    await selectByKind({ kinds: ["shape", "text"], zoom: 2 });
    await clipboardExport();
    await clipboardImport({ json: "[]", text: "两行\n文字", within: null, zoom: 2 });

    expect(invokeMock.mock.calls).toEqual([
      ["selection_by_kind", { req: { kinds: ["shape", "text"], zoom: 2 } }],
      ["clipboard_export", undefined],
      ["clipboard_import", { req: { json: "[]", text: "两行\n文字", within: null, zoom: 2 } }],
    ]);
  });

  it("查找替换 / 形状统计：命令名与入参名同 Rust 侧一一对应", async () => {
    invokeMock.mockResolvedValue(null);
    const findRequest = { query: "节点", case_sensitive: false, whole_word: true };

    await textFind(findRequest);
    // 「当前这一处」的范围带上元素与位置；其余范围不带这两个字段（Rust 侧是 Option）
    await textReplace({
      ...findRequest,
      replacement: "步骤",
      scope: "current",
      element_id: "a",
      start: 2,
      zoom: 1,
    });
    await textReplace({ ...findRequest, replacement: "步骤", scope: "all", zoom: 1 });
    await docStats();

    expect(invokeMock.mock.calls).toEqual([
      ["text_find", { req: findRequest }],
      [
        "text_replace",
        {
          req: {
            ...findRequest,
            replacement: "步骤",
            scope: "current",
            element_id: "a",
            start: 2,
            zoom: 1,
          },
        },
      ],
      ["text_replace", { req: { ...findRequest, replacement: "步骤", scope: "all", zoom: 1 } }],
      ["doc_stats", undefined],
    ]);
  });

  it("模板目录 / 从模板新建：命令名与入参名同 Rust 侧一一对应", async () => {
    invokeMock.mockResolvedValue(null);

    await templateCatalog({ zoom: 0.2286 });
    await newDocFromTemplate({ template: "weekly", zoom: 1 });

    expect(invokeMock.mock.calls).toEqual([
      ["template_catalog", { req: { zoom: 0.2286 } }],
      ["doc_new_from_template", { req: { template: "weekly", zoom: 1 } }],
    ]);
  });

  it("历史多步跳转：命令名 undo_to / redo_to 与入参名 req、steps、zoom 同 Rust 侧一一对应", async () => {
    invokeMock.mockResolvedValue({ items: [] });

    await undoToScene({ steps: 2, zoom: 1 });
    await redoToScene({ steps: 5, zoom: 2 });

    expect(invokeMock.mock.calls).toEqual([
      ["undo_to", { req: { steps: 2, zoom: 1 } }],
      ["redo_to", { req: { steps: 5, zoom: 2 } }],
    ]);
  });
});

// ---- 图片元素 ----
describe("ipc · 图片", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("插入 / 替换 / 取资源 / 选文件 / 按路径读：命令名与入参名同 Rust 侧一一对应", async () => {
    const dataUrl = "data:image/png;base64,AAAA";
    const within = { min_x: 0, min_y: 0, max_x: 842, max_y: 595 };

    await insertImage({ data_url: dataUrl, x: 421, y: 297, zoom: 1, within, name: "dot.png" });
    await replaceImage({ id: "img1", data_url: dataUrl, zoom: 1 });
    await assetGet({ id: "a1" });
    await pickImageFile();
    await imageReadFile({ path: "/tmp/dot.png" });

    expect(invokeMock.mock.calls).toEqual([
      [
        "image_insert",
        { req: { data_url: dataUrl, x: 421, y: 297, zoom: 1, within, name: "dot.png" } },
      ],
      ["image_replace", { req: { id: "img1", data_url: dataUrl, zoom: 1 } }],
      ["asset_get", { req: { id: "a1" } }],
      // 选文件没有入参：发空对象
      ["image_pick_file", undefined],
      ["image_read_file", { req: { path: "/tmp/dot.png" } }],
    ]);
  });

  it("浏览器联调桥里：取资源照常走 POST；桌面端专用的两条命令由后端拒绝，错误原样抛出", async () => {
    isTauriMock.mockReturnValue(false);
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({ id: "a1", mime: "image/png", width: 1, height: 1, data_url: "data:" }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 400,
        json: async () => ({ code: "invalid_input", message: "浏览器联调桥没有系统文件对话框" }),
      });
    vi.stubGlobal("fetch", fetchMock);

    await expect(assetGet({ id: "a1" })).resolves.toMatchObject({ id: "a1" });
    await expect(pickImageFile()).rejects.toMatchObject({
      code: "invalid_input",
      message: "浏览器联调桥没有系统文件对话框",
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      "/ipc/asset_get",
      "/ipc/image_pick_file",
    ]);
  });
});

describe("ipc · 导出文件（原始字节）与另存为", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(false);
    invokeMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** 替身 fetch：成功时响应体是原始字节；失败时是 JSON 错误体。 */
  function stubByteFetch(ok: boolean, status: number, body: Uint8Array | Record<string, unknown>) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok,
      status,
      json: async () => body,
      // jsdom 的 TextEncoder 造的视图与测试文件的 Uint8Array 不同源，instanceof 不可靠
      arrayBuffer: async () =>
        ArrayBuffer.isView(body) ? (body as Uint8Array).buffer : new ArrayBuffer(0),
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  it("联调桥：export_svg / export_pdf 的整个响应体就是文件字节，入参挂在 req 下", async () => {
    const svg = new TextEncoder().encode(
      '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>',
    );
    const pdf = Uint8Array.from([37, 80, 68, 70, 45, 49, 46, 55, 0, 255]);
    let fetchMock = stubByteFetch(true, 200, svg);
    const svgBytes = await exportSvg({ transparent: true, page: 2 });
    expect(Array.from(svgBytes)).toEqual(Array.from(svg));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/export_svg");
    expect(sentBody(fetchMock)).toEqual({ req: { transparent: true, page: 2 } });

    // 不带入参：当前页、不透明
    fetchMock = stubByteFetch(true, 200, svg);
    await exportSvg();
    expect(sentBody(fetchMock)).toEqual({ req: { transparent: false } });

    fetchMock = stubByteFetch(true, 200, pdf);
    const pdfBytes = await exportPdf();
    expect(Array.from(pdfBytes)).toEqual(Array.from(pdf));
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/export_pdf");
    expect(sentBody(fetchMock)).toEqual({});
  });

  it("联调桥：导出出错仍是 JSON 的 { code, message }", async () => {
    stubByteFetch(false, 400, { code: "not_found", message: "未找到: 尚未打开文档" });
    const error = await exportPdf().catch((err: unknown) => err);
    expect(error).toBeInstanceOf(IpcError);
    expect((error as IpcError).code).toBe("not_found");
    expect((error as IpcError).message).toBe("未找到: 尚未打开文档");
  });

  it("桌面端：invoke 回的字节归一成 Uint8Array（ArrayBuffer / 字节数组 / 带偏移的视图）", async () => {
    isTauriMock.mockReturnValue(true);
    const bytes = [1, 2, 3, 4, 250];
    invokeMock.mockResolvedValueOnce(new Uint8Array(bytes).buffer);
    expect(Array.from(await exportPdf())).toEqual(bytes);
    expect(invokeMock).toHaveBeenLastCalledWith("export_pdf", undefined);
    invokeMock.mockResolvedValueOnce(new Uint8Array(bytes).buffer);
    expect(Array.from(await exportDxf())).toEqual(bytes);
    expect(invokeMock).toHaveBeenLastCalledWith("export_dxf", undefined);
    invokeMock.mockResolvedValueOnce(new Uint8Array(bytes).buffer);
    expect(Array.from(await exportFlowSvg())).toEqual(bytes);
    expect(invokeMock).toHaveBeenLastCalledWith("export_flow_svg", undefined);

    invokeMock.mockResolvedValueOnce(bytes);
    expect(Array.from(await exportSvg())).toEqual(bytes);
    expect(invokeMock).toHaveBeenLastCalledWith("export_svg", {
      req: { transparent: false },
    });

    // 视图可能从缓冲区中间开始：只取它覆盖的那一段
    const padded = new Uint8Array(8);
    padded.set(bytes, 2);
    invokeMock.mockResolvedValueOnce(padded.subarray(2, 2 + bytes.length));
    expect(Array.from(await exportPdf())).toEqual(bytes);

    invokeMock.mockResolvedValueOnce("not bytes");
    await expect(exportPdf()).rejects.toBeInstanceOf(IpcError);
  });

  it("file_save：入参挂在 req 下（字节是数字数组），返回 saved / path", async () => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockResolvedValue({ saved: true, path: "/tmp/导出.pdf" });
    const result = await fileSave({
      file_name: "导出.pdf",
      extension: "pdf",
      filter_name: "PDF 文件",
      data: [1, 2, 3],
      path: null,
    });
    expect(result).toEqual({ saved: true, path: "/tmp/导出.pdf" });
    expect(invokeMock).toHaveBeenCalledWith("file_save", {
      req: {
        file_name: "导出.pdf",
        extension: "pdf",
        filter_name: "PDF 文件",
        data: [1, 2, 3],
        path: null,
      },
    });
  });
  it("自定义放映方案：命令名与入参名同 Rust 侧一一对应", async () => {
    // 这条走桌面通道：显式开 Tauri（外层 describe 的 beforeEach 默认关）
    isTauriMock.mockReturnValue(true);
    invokeMock.mockResolvedValue(null);

    await slideshowList();
    // id 是可选字段：不带就是新建；带了原样透传
    await slideshowSave({ name: "汇报", pages: [0, 1, 0], zoom: 1 });
    await slideshowSave({ id: "s1", name: "汇报", pages: [0], zoom: 2 });
    await slideshowRemove({ id: "s1", zoom: 1 });

    expect(invokeMock.mock.calls).toEqual([
      ["slideshow_list", undefined],
      ["slideshow_save", { req: { name: "汇报", pages: [0, 1, 0], zoom: 1 } }],
      ["slideshow_save", { req: { id: "s1", name: "汇报", pages: [0], zoom: 2 } }],
      ["slideshow_remove", { req: { id: "s1", zoom: 1 } }],
    ]);
  });
});

describe("ipc · Mermaid 绘图", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(false);
    invokeMock.mockReset();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("解析与插入的入参都挂在 req 下，与 Rust 命令形参一致", async () => {
    const fetchMock = stubFetch(true, 200, { issues: [], preview: null });
    await expect(mermaidParse({ code: "flowchart TD\n  A --> B" })).resolves.toEqual({
      issues: [],
      preview: null,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("/ipc/mermaid_parse");
    expect(sentBody(fetchMock)).toEqual({ req: { code: "flowchart TD\n  A --> B" } });

    const insertFetch = stubFetch(true, 200, { doc: { title: "文档" }, items: [] });
    await mermaidInsert({ code: "flowchart TD", at: { x: 10, y: 20 }, zoom: 1.5 });
    expect(insertFetch.mock.calls[0]?.[0]).toBe("/ipc/mermaid_insert");
    expect(sentBody(insertFetch)).toEqual({
      req: { code: "flowchart TD", at: { x: 10, y: 20 }, zoom: 1.5 },
    });
  });
});

// ---- 二维码 ----
describe("ipc · 二维码", () => {
  beforeEach(() => {
    isTauriMock.mockReturnValue(true);
    invokeMock.mockReset();
    invokeMock.mockResolvedValue(null);
  });

  it("编码：命令名 qrcode_encode、入参放在 req 里（与 Rust 侧一一对应）", async () => {
    invokeMock.mockResolvedValue({ size: 21, modules: [true, false] });
    const code = await qrcodeEncode({ text: "HELLO WORLD" });
    expect(code).toEqual({ size: 21, modules: [true, false] });
    expect(invokeMock.mock.calls).toEqual([["qrcode_encode", { req: { text: "HELLO WORLD" } }]]);
  });
});
