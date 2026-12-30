import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdaterSnapshot } from "@/lib/types/bindings/UpdaterSnapshot";

// lib/updater.ts 的纯逻辑与事件订阅：标记判定、「稍后」的本地记忆、发行说明拆行，
// 以及桌面端 / 浏览器两条路径下订阅与打开发布页的行为。

const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
  listeners: new Map<string, (payload: unknown) => void>(),
  // 真实的 listen 给回调的是 { payload }：假实现照同样的形状转交
  listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
    tauri.listeners.set(event, (payload) => handler({ payload }));
    return () => tauri.listeners.delete(event);
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
const ipc = vi.hoisted(() => ({ linkOpen: vi.fn(async () => {}) }));
vi.mock("@/lib/ipc", () => ({ linkOpen: ipc.linkOpen }));

import {
  RELEASES_URL,
  UPDATER_INSTALL_FAILED_EVENT,
  UPDATER_PROGRESS_EVENT,
  UPDATER_STATE_EVENT,
  badgeVersion,
  noteLines,
  onUpdaterInstallFailed,
  onUpdaterProgress,
  onUpdaterState,
  openReleases,
  readDismissed,
  writeDismissed,
} from "./updater";

const ready = (version: string): UpdaterSnapshot => ({
  enabled: true,
  currentVersion: "0.1.0",
  status: "ready",
  version,
  notes: null,
});
const idle: UpdaterSnapshot = { enabled: true, currentVersion: "0.1.0", status: "idle" };

function fakeStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
}

beforeEach(() => {
  tauri.isTauri.mockReturnValue(false);
  tauri.listeners.clear();
  tauri.listen.mockClear();
  ipc.linkOpen.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("badgeVersion", () => {
  it("只有「已下载就绪」且没对这个版本点过「稍后」才亮", () => {
    expect(badgeVersion(ready("0.2.0"), null)).toBe("0.2.0");
    expect(badgeVersion(ready("0.2.0"), "0.2.0")).toBeNull();
    // 「稍后」是对某个版本说的：出了更新的版本照常亮
    expect(badgeVersion(ready("0.3.0"), "0.2.0")).toBe("0.3.0");
    expect(badgeVersion(idle, null)).toBeNull();
    expect(badgeVersion(null, null)).toBeNull();
    expect(badgeVersion(undefined, null)).toBeNull();
    const downloading: UpdaterSnapshot = {
      ...idle,
      status: "downloading",
      version: "0.2.0",
      notes: null,
      percent: 10,
    };
    expect(badgeVersion(downloading, null)).toBeNull();
  });
});

describe("「稍后」的本地记忆", () => {
  it("记住版本、读回来、再清掉；没有本地存储时静默", () => {
    const storage = fakeStorage();
    expect(readDismissed(storage)).toBeNull();
    writeDismissed("0.2.0", storage);
    expect(readDismissed(storage)).toBe("0.2.0");
    writeDismissed(null, storage);
    expect(readDismissed(storage)).toBeNull();
    expect(storage.data.size).toBe(0);
    // 拿不到 localStorage（隐私模式 / 测试环境）也不抛
    vi.stubGlobal("localStorage", undefined);
    expect(() => writeDismissed("0.2.0")).not.toThrow();
    expect(readDismissed()).toBeNull();
  });
});

describe("noteLines", () => {
  it("发版脚本生成的说明拆成小标题与条目，手写说明按段落给", () => {
    expect(
      noteLines(
        "自 v0.1.0 以来的变更。\n\n### 新增\n\n- bucket：油漆桶带孔面\n- 分组与演示进阶\n\n### 修复\n\n- 修了一个问题\n",
      ),
    ).toEqual([
      { kind: "text", text: "自 v0.1.0 以来的变更。" },
      { kind: "heading", text: "新增" },
      { kind: "item", text: "bucket：油漆桶带孔面" },
      { kind: "item", text: "分组与演示进阶" },
      { kind: "heading", text: "修复" },
      { kind: "item", text: "修了一个问题" },
    ]);
    expect(noteLines("  修了几个问题  \n\n")).toEqual([{ kind: "text", text: "修了几个问题" }]);
    expect(noteLines(null)).toEqual([]);
    expect(noteLines("")).toEqual([]);
  });
});

describe("事件订阅", () => {
  it("浏览器里是空操作：不碰 listen", async () => {
    const callback = vi.fn();
    const stop = await onUpdaterState(callback);
    await onUpdaterProgress(callback);
    await onUpdaterInstallFailed(callback);
    expect(tauri.listen).not.toHaveBeenCalled();
    expect(() => stop()).not.toThrow();
  });

  it("桌面端按事件名挂到 Tauri，载荷原样交给回调，退订后不再触发", async () => {
    tauri.isTauri.mockReturnValue(true);
    const seen: unknown[] = [];
    const stop = await onUpdaterState((snapshot) => seen.push(snapshot));
    expect(tauri.listeners.has(UPDATER_STATE_EVENT)).toBe(true);
    const progress = await onUpdaterProgress((payload) => seen.push(payload));
    const failed = await onUpdaterInstallFailed((payload) => seen.push(payload));
    expect(tauri.listeners.has(UPDATER_PROGRESS_EVENT)).toBe(true);
    expect(tauri.listeners.has(UPDATER_INSTALL_FAILED_EVENT)).toBe(true);

    tauri.listeners.get(UPDATER_STATE_EVENT)!(ready("0.2.0"));
    tauri.listeners.get(UPDATER_PROGRESS_EVENT)!({ percent: 40 });
    tauri.listeners.get(UPDATER_INSTALL_FAILED_EVENT)!({ version: "0.2.0", message: "签名不符" });
    expect(seen).toEqual([
      ready("0.2.0"),
      { percent: 40 },
      { version: "0.2.0", message: "签名不符" },
    ]);

    stop();
    progress();
    failed();
    expect(tauri.listeners.size).toBe(0);
  });

  it("听不上（宿主不支持）时退回空操作，不抛", async () => {
    tauri.isTauri.mockReturnValue(true);
    tauri.listen.mockImplementationOnce(async () => {
      throw new Error("no event api");
    });
    const stop = await onUpdaterState(() => {});
    expect(stop).toBeTypeOf("function");
    expect(() => stop()).not.toThrow();
  });
});

describe("openReleases", () => {
  it("浏览器里新开标签，桌面端交给系统浏览器", () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    openReleases();
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");

    tauri.isTauri.mockReturnValue(true);
    openReleases();
    expect(ipc.linkOpen).toHaveBeenCalledWith({ url: RELEASES_URL });
  });
});
