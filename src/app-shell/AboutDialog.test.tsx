import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { RELEASES_URL } from "@/lib/updater";
import type { UpdaterSnapshot } from "@/lib/types/bindings/UpdaterSnapshot";
import { AboutDialog } from "./AboutDialog";
import type { UpdaterController } from "./useUpdater";

// 「关于」对话框按更新快照显示：各状态下的文字、按钮与禁用态，以及重启更新 / 稍后 / 检查 / 发布页四个动作。
// 更新器本身不在这里测（Rust 侧）；控制器是一个普通对象，直接给。

const ipc = vi.hoisted(() => ({
  getAppInfo: vi.fn(async () => ({ version: "0.1.0", os: "macos", arch: "aarch64" })),
  linkOpen: vi.fn(async () => {}),
}));
vi.mock("@/lib/ipc", () => ({ getAppInfo: ipc.getAppInfo, linkOpen: ipc.linkOpen }));
const tauri = vi.hoisted(() => ({ isTauri: vi.fn(() => false) }));
vi.mock("@tauri-apps/api/core", () => ({ isTauri: tauri.isTauri }));

const enabled = (state: UpdaterSnapshot): UpdaterSnapshot => state;
const idle: UpdaterSnapshot = { enabled: true, currentVersion: "0.1.0", status: "idle" };

function controller(
  snapshot: UpdaterSnapshot | null,
  extra: Partial<UpdaterController> = {},
): UpdaterController {
  return {
    snapshot,
    percent: null,
    badge: null,
    installFailed: null,
    check: vi.fn(async () => {}),
    install: vi.fn(async () => {}),
    dismiss: vi.fn(),
    ...extra,
  };
}

function mount(updater: UpdaterController) {
  const onClose = vi.fn();
  const view = render(<AboutDialog open onClose={onClose} updater={updater} />);
  return { onClose, ...view };
}

beforeEach(async () => {
  await changeLanguage("zh");
  window.localStorage.setItem("language", "zh");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("关于对话框 · 更新", () => {
  it("已下载就绪：说明新版本、列出发行说明；「重启以更新」触发安装，「稍后」关掉并记住", () => {
    const updater = controller(
      enabled({
        enabled: true,
        currentVersion: "0.1.0",
        status: "ready",
        version: "0.2.0",
        notes:
          "### 新增\n\n- bucket：油漆桶带孔面\n- 分组与演示进阶\n\n### 修复\n\n- 修了一个问题\n",
      }),
      { badge: "0.2.0" },
    );
    const { onClose } = mount(updater);
    expect(screen.getByText("新版本 0.2.0 已下载，重启后生效。")).toBeInTheDocument();
    expect(screen.getByText("新增", { selector: "li" })).toBeInTheDocument();
    expect(screen.getByText("bucket：油漆桶带孔面")).toBeInTheDocument();
    expect(screen.getByText("修了一个问题")).toBeInTheDocument();
    expect(screen.getByText("版本 0.1.0")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "重启以更新" }));
    expect(updater.install).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "稍后" }));
    expect(updater.dismiss).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("出错与已是最新：给出原因，「检查更新」照常可点", () => {
    const error = controller(
      enabled({ ...idle, status: "error", message: "下载更新失败: 网络不可达" }),
    );
    const first = mount(error);
    expect(screen.getByText("检查或下载更新失败：下载更新失败: 网络不可达")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "检查更新" }));
    expect(error.check).toHaveBeenCalledTimes(1);
    first.unmount();

    const latest = controller(enabled({ ...idle, status: "up-to-date" }));
    mount(latest);
    expect(screen.getByText("已是最新版本。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "检查更新" })).toBeEnabled();
    expect(screen.queryByRole("button", { name: "稍后" })).toBeNull();
  });

  it("下载中与安装中：按钮禁用，下载带着百分比；安装失败有提示", () => {
    const downloading = controller(
      enabled({
        ...idle,
        status: "downloading",
        version: "0.2.0",
        notes: null,
        percent: null,
      }),
      { percent: 42 },
    );
    const first = mount(downloading);
    expect(screen.getByText("发现新版本 0.2.0，正在后台下载。")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "正在下载 42%" })).toBeDisabled();
    first.unmount();

    const installing = controller(enabled({ ...idle, status: "installing", version: "0.2.0" }), {
      installFailed: null,
    });
    const second = mount(installing);
    expect(screen.getByRole("button", { name: "正在重启…" })).toBeDisabled();
    second.unmount();

    const failed = controller(
      enabled({
        ...idle,
        status: "ready",
        version: "0.2.0",
        notes: null,
      }),
      { installFailed: "安装更新失败: 签名不符" },
    );
    mount(failed);
    expect(screen.getByRole("alert")).toHaveTextContent("更新没有装上：安装更新失败: 签名不符");
    expect(screen.getByRole("button", { name: "重启以更新" })).toBeEnabled();
  });

  it("更新器不可用（浏览器联调桥 / 开发构建）：说明原因、没有更新按钮，发布页链接是唯一出口", async () => {
    const open = vi.spyOn(window, "open").mockImplementation(() => null);
    const disabled = controller({
      enabled: false,
      currentVersion: "0.1.0",
      status: "disabled",
    });
    const first = mount(disabled);
    expect(
      screen.getByText("这里不提供应用内更新（浏览器或开发构建），安装包请到发布页下载。"),
    ).toBeInTheDocument();
    expect(screen.getByText("版本 0.1.0")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "检查更新" })).toBeNull();
    const releases = screen.getAllByRole("button", { name: "发布页与发行说明" });
    expect(releases).toHaveLength(1);
    fireEvent.click(releases[0]);
    expect(open).toHaveBeenCalledWith(RELEASES_URL, "_blank", "noopener,noreferrer");
    first.unmount();

    // 快照还没到：退回 app_info 的版本号，同样按不可用显示
    mount(controller(null));
    // 版本号要等 app_info 回来
    expect(await screen.findByText("版本 0.1.0")).toBeInTheDocument();
    expect(ipc.getAppInfo).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "发布页与发行说明" })).toBeInTheDocument();
  });

  it("关着就不渲染", () => {
    render(<AboutDialog open={false} onClose={vi.fn()} updater={controller(idle)} />);
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
