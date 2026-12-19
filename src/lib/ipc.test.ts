import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, isTauri: isTauriMock }));

import {
  applyTheme,
  arrangeElements,
  clipboardAction,
  commitElementText,
  connectedShapeInsert,
  connectorInsert,
  copyStyle,
  fontFamilies,
  getAppInfo,
  getScene,
  gluePointsOf,
  insertText,
  IpcError,
  newDocument,
  pageAction,
  pagesRender,
  restoreDocument,
  selectAllElements,
  setElementStyle,
  setTextStyleOf,
  stencilImport,
  symbolCatalog,
  themeCatalog,
} from "@/lib/ipc";
import type { StyleRequest } from "@/lib/types/bindings/StyleRequest";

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

  it("联调桥没启动（fetch 直接失败）也是 IpcError", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new TypeError("Failed to fetch")));
    await expect(getAppInfo()).rejects.toMatchObject({
      code: "unknown",
      message: "Failed to fetch",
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
    const stroke = { color: "#191919", width: 2, dash: null };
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
      fill: { kind: "solid", color: "#ffffff" },
      stroke,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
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
    await clipboardAction({ action: "copy", zoom });
    await setElementStyle(styleRequest);
    await setTextStyleOf({ style: { ...emptyStyle, bold: true }, zoom });
    await gluePointsOf({ id: "a" });
    await commitElementText({ id: "a", content: "你好", zoom });
    await pageAction({ action: { kind: "switch", index: 1 }, zoom });
    await pageAction({ action: { kind: "resize", width: 1000, height: 700 }, zoom });
    await pageAction({ action: { kind: "background", color: "#fff8ef" }, zoom });
    await copyStyle({ source: "a", targets: ["b"], zoom });
    await applyTheme({ theme: "business", zoom });
    await themeCatalog();
    await fontFamilies();
    await symbolCatalog();
    await pagesRender();
    await stencilImport({ json: '{"schema":1}' });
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
      ["clipboard", { req: { action: "copy", zoom } }],
      ["element_style_set", { req: styleRequest }],
      ["text_style_set", { req: { style: { ...emptyStyle, bold: true }, zoom } }],
      ["glue_points_get", { req: { id: "a" } }],
      ["text_commit", { req: { id: "a", content: "你好", zoom } }],
      ["page", { req: { action: { kind: "switch", index: 1 }, zoom } }],
      ["page", { req: { action: { kind: "resize", width: 1000, height: 700 }, zoom } }],
      ["page", { req: { action: { kind: "background", color: "#fff8ef" }, zoom } }],
      ["style_copy", { req: { source: "a", targets: ["b"], zoom } }],
      ["theme_apply", { req: { theme: "business", zoom } }],
      ["theme_catalog", undefined],
      ["font_families", undefined],
      ["symbol_catalog", undefined],
      ["pages_render", undefined],
      ["stencil_import", { req: { json: '{"schema":1}' } }],
      ["doc_restore", undefined],
    ]);
  });
});
