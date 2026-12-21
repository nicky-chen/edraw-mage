import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { changeLanguage } from "@/i18n";
import { TitleBar } from "./TitleBar";

const win = vi.hoisted(() => ({
  minimize: vi.fn(async () => {}),
  close: vi.fn(async () => {}),
  toggleMaximize: vi.fn(async () => {}),
  isMaximized: vi.fn(async () => false),
  onResized: vi.fn<(listener: () => Promise<void>) => Promise<() => void>>(),
}));
const desktop = vi.hoisted(() => vi.fn(() => true));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: desktop }));
vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => win }));

function mount(platform: string) {
  vi.spyOn(navigator, "platform", "get").mockReturnValue(platform);
  return render(
    <TitleBar
      docs={[]}
      currentId={null}
      homeActive
      onShowHome={vi.fn()}
      onShowDoc={vi.fn()}
      onCloseDoc={vi.fn()}
      onNewDoc={vi.fn()}
    />,
  );
}

afterEach(() => {
  vi.restoreAllMocks();
  desktop.mockReturnValue(true);
});

it("Windows 主窗口左上角依次为最小化、最大化和关闭，系统还原时同步状态", async () => {
  await changeLanguage("zh");
  const stop = vi.fn();
  win.onResized.mockResolvedValue(stop);
  const { container, unmount } = mount("Win32");
  await waitFor(() => expect(win.isMaximized).toHaveBeenCalled());
  const group = container.querySelector("header")!.firstElementChild!;
  expect(group).toHaveAttribute("data-tauri-drag-region", "false");
  expect(Array.from(group.children, (el) => el.getAttribute("aria-label"))).toEqual([
    "最小化",
    "最大化",
    "关闭窗口",
  ]);
  fireEvent.click(screen.getByTitle("最小化"));
  fireEvent.click(screen.getByTitle("最大化"));
  win.isMaximized.mockResolvedValueOnce(true);
  const resize = win.onResized.mock.calls[0]![0];
  await act(resize);
  fireEvent.click(screen.getByTitle("还原"));
  await act(resize);
  expect(screen.getByTitle("最大化")).toBeInTheDocument();
  fireEvent.click(screen.getByTitle("关闭窗口"));
  expect(win.minimize).toHaveBeenCalledTimes(1);
  expect(win.toggleMaximize).toHaveBeenCalledTimes(2);
  expect(win.close).toHaveBeenCalledTimes(1);
  unmount();
  expect(stop).toHaveBeenCalledTimes(1);
});

it("macOS 原生窗口和 Windows 浏览器不重复显示窗口按钮", () => {
  const mac = mount("MacIntel");
  expect(mac.container.querySelector("[data-window-action]")).toBeNull();
  mac.unmount();
  desktop.mockReturnValue(false);
  expect(mount("Win32").container.querySelector("[data-window-action]")).toBeNull();
});
