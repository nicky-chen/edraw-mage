import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { invokeMock, isTauriMock } = vi.hoisted(() => ({
  invokeMock: vi.fn(),
  isTauriMock: vi.fn(() => false),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: invokeMock, isTauri: isTauriMock }));

import { IpcError, getAppInfo, getScene, newDocument } from "@/lib/ipc";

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
    const fetchMock = stubFetch(true, 200, { title: "联调", page_count: 1 });
    const summary = await newDocument({ template: "blank", title: "联调" });

    expect(summary.title).toBe("联调");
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

    await expect(getScene()).rejects.toMatchObject({
      name: "IpcError",
      code: "not_found",
      message: "未找到: 尚未打开文档",
    });
  });

  it("没有错误体的非 2xx 响应归为 unknown", async () => {
    stubFetch(false, 500, null);
    await expect(getScene()).rejects.toMatchObject({ code: "unknown", message: "HTTP 500" });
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
});
