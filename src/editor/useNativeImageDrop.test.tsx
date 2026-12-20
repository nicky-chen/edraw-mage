import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { isTauriMock, listenMock } = vi.hoisted(() => ({
  isTauriMock: vi.fn(() => false),
  listenMock: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ onDragDropEvent: listenMock }),
}));

import { useNativeImageDrop } from "./useNativeImageDrop";

type Payload =
  | { type: "enter"; paths: string[]; position: { x: number; y: number } }
  | { type: "over"; position: { x: number; y: number } }
  | { type: "drop"; paths: string[]; position: { x: number; y: number } }
  | { type: "leave" };

/** Tauri 的事件回调与取消监听的替身：`fire` 模拟宿主发一次事件。 */
let handler: ((event: { payload: Payload }) => void) | undefined;
let unlisten: ReturnType<typeof vi.fn>;

beforeEach(() => {
  isTauriMock.mockReset();
  isTauriMock.mockReturnValue(false);
  listenMock.mockReset();
  handler = undefined;
  unlisten = vi.fn();
  listenMock.mockImplementation((callback: typeof handler) => {
    handler = callback;
    return Promise.resolve(unlisten);
  });
});

const fire = (payload: Payload) => act(() => handler?.({ payload }));

describe("桌面端：把文件拖进窗口", () => {
  it("监听宿主的文件拖放：松开时给出路径与松开处（物理像素换算成 CSS 像素）", async () => {
    isTauriMock.mockReturnValue(true);
    const onDrop = vi.fn();
    renderHook(() => useNativeImageDrop(onDrop));
    await act(async () => undefined);
    expect(listenMock).toHaveBeenCalledTimes(1);

    // 进入、悬停、离开都不是松开
    fire({ type: "enter", paths: ["/tmp/a.png"], position: { x: 0, y: 0 } });
    fire({ type: "over", position: { x: 10, y: 20 } });
    fire({ type: "leave" });
    expect(onDrop).not.toHaveBeenCalled();

    const ratio = window.devicePixelRatio;
    fire({ type: "drop", paths: ["/tmp/a.png", "/tmp/b.png"], position: { x: 400, y: 300 } });
    expect(onDrop).toHaveBeenCalledWith(["/tmp/a.png", "/tmp/b.png"], {
      x: 400 / ratio,
      y: 300 / ratio,
    });
  });

  it("卸载时取消监听", async () => {
    isTauriMock.mockReturnValue(true);
    const view = renderHook(() => useNativeImageDrop(vi.fn()));
    await act(async () => undefined);
    view.unmount();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });

  it("浏览器里（联调桥）什么都不监听：HTML5 的拖放自己就能用", () => {
    renderHook(() => useNativeImageDrop(vi.fn()));
    expect(listenMock).not.toHaveBeenCalled();
  });

  it("宿主上监听不了（抛错）时静默：不影响其余插入入口", async () => {
    isTauriMock.mockReturnValue(true);
    listenMock.mockImplementation(() => Promise.reject(new Error("unsupported")));
    const onDrop = vi.fn();
    renderHook(() => useNativeImageDrop(onDrop));
    await act(async () => undefined);
    expect(onDrop).not.toHaveBeenCalled();
  });
});
