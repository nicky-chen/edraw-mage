import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { UpdaterSnapshot } from "@/lib/types/bindings/UpdaterSnapshot";
import { UPDATER_PROGRESS_EVENT, UPDATER_STATE_EVENT } from "@/lib/updater";
import { useUpdater } from "./useUpdater";

// useUpdater：挂载取快照、靠 updater://* 事件跟进、「稍后」按版本记住、检查后以快照为准；浏览器里什么都不做。

const tauri = vi.hoisted(() => ({
  isTauri: vi.fn(() => true),
  listeners: new Map<string, (payload: unknown) => void>(),
  // 真实的 listen 给回调的是 { payload }：假实现照同样的形状转交
  listen: vi.fn(async (event: string, handler: (event: { payload: unknown }) => void) => {
    tauri.listeners.set(event, (payload) => handler({ payload }));
    return () => tauri.listeners.delete(event);
  }),
}));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen: tauri.listen }));
const ipc = vi.hoisted(() => ({
  updaterGetState: vi.fn(),
  updaterCheck: vi.fn(async () => {}),
  updaterInstall: vi.fn(async () => {}),
  linkOpen: vi.fn(async () => {}),
}));
vi.mock("@/lib/ipc", () => ({
  updaterGetState: ipc.updaterGetState,
  updaterCheck: ipc.updaterCheck,
  updaterInstall: ipc.updaterInstall,
  linkOpen: ipc.linkOpen,
}));

const idle: UpdaterSnapshot = { enabled: true, currentVersion: "0.1.0", status: "idle" };
const ready = (version: string): UpdaterSnapshot => ({
  enabled: true,
  currentVersion: "0.1.0",
  status: "ready",
  version,
  notes: null,
});
const push = (event: string, payload: unknown) =>
  act(async () => {
    tauri.listeners.get(event)!(payload);
  });

beforeEach(() => {
  tauri.isTauri.mockReturnValue(true);
  tauri.listeners.clear();
  tauri.listen.mockClear();
  ipc.updaterCheck.mockClear();
  ipc.updaterInstall.mockClear();
  ipc.updaterGetState.mockReset();
  ipc.updaterGetState.mockResolvedValue(idle);
  window.localStorage.clear();
});

describe("useUpdater", () => {
  it("桌面端挂载时取一次快照并挂上三个监听；卸载后全部退订", async () => {
    const { result, unmount } = renderHook(() => useUpdater());
    await waitFor(() => expect(result.current.snapshot).toEqual(idle));
    expect(ipc.updaterGetState).toHaveBeenCalledTimes(1);
    expect([...tauri.listeners.keys()].sort()).toEqual([
      "updater://install-failed",
      "updater://progress",
      "updater://state",
    ]);
    expect(result.current.badge).toBeNull();
    unmount();
    expect(tauri.listeners.size).toBe(0);
  });

  it("状态与进度靠事件跟进：就绪时亮标记，离开下载态清掉进度，安装失败有原因", async () => {
    const { result } = renderHook(() => useUpdater());
    await waitFor(() => expect(result.current.snapshot).toEqual(idle));

    await push(UPDATER_STATE_EVENT, {
      ...idle,
      status: "downloading",
      version: "0.2.0",
      notes: null,
      percent: null,
    });
    await push(UPDATER_PROGRESS_EVENT, {
      version: "0.2.0",
      downloaded: 40n,
      total: 100n,
      percent: 40,
    });
    expect(result.current.percent).toBe(40);
    expect(result.current.badge).toBeNull();

    await push(UPDATER_STATE_EVENT, ready("0.2.0"));
    expect(result.current.percent).toBeNull();
    expect(result.current.badge).toBe("0.2.0");

    await push("updater://install-failed", { version: "0.2.0", message: "签名不符" });
    expect(result.current.installFailed).toBe("签名不符");
  });

  it("「稍后」按版本记住：这个版本不再亮，出了更新的版本照常亮", async () => {
    const { result } = renderHook(() => useUpdater());
    // 订阅是异步挂上的：等监听到位再推事件
    await waitFor(() => expect(tauri.listeners.has(UPDATER_STATE_EVENT)).toBe(true));
    await push(UPDATER_STATE_EVENT, ready("0.2.0"));
    expect(result.current.badge).toBe("0.2.0");
    act(() => result.current.dismiss());
    expect(window.localStorage.getItem("edraw-mage:update:dismissed")).toBe("0.2.0");
    expect(result.current.badge).toBeNull();
    // 快照还是就绪：关于对话框里照旧能装
    expect(result.current.snapshot?.status).toBe("ready");
    await push(UPDATER_STATE_EVENT, ready("0.3.0"));
    expect(result.current.badge).toBe("0.3.0");
  });

  it("check 先发命令、再取一次快照为准；install 只发命令", async () => {
    const readyNow = ready("0.2.0");
    ipc.updaterGetState.mockResolvedValue(readyNow);
    const { result } = renderHook(() => useUpdater());
    await waitFor(() => expect(result.current.snapshot).toEqual(readyNow));
    await act(async () => {
      await result.current.check();
    });
    expect(ipc.updaterCheck).toHaveBeenCalledTimes(1);
    expect(ipc.updaterGetState).toHaveBeenCalledTimes(2);
    expect(result.current.badge).toBe("0.2.0");
    await act(async () => {
      await result.current.install();
    });
    expect(ipc.updaterInstall).toHaveBeenCalledTimes(1);
  });

  it("浏览器里不取快照、不挂监听，动作都是空操作", async () => {
    tauri.isTauri.mockReturnValue(false);
    const { result } = renderHook(() => useUpdater());
    await act(async () => {
      await result.current.check();
      await result.current.install();
      result.current.dismiss();
    });
    expect(ipc.updaterGetState).not.toHaveBeenCalled();
    expect(ipc.updaterCheck).not.toHaveBeenCalled();
    expect(ipc.updaterInstall).not.toHaveBeenCalled();
    expect(tauri.listen).not.toHaveBeenCalled();
    expect(result.current.snapshot).toBeNull();
    expect(result.current.badge).toBeNull();
  });
});
