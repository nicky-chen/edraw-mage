import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/ipc", () => ({
  getAppInfo: vi.fn(() => Promise.resolve({ version: "0.1.0", os: "macos", arch: "aarch64" })),
}));

import App from "./App";
import { changeLanguage } from "./i18n";

/** 组件级冒烟：在 jsdom 里把外壳渲染出来并走一遍主流程，保证组件树不在运行时崩掉。 */
describe("应用外壳", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
  });

  it("首页：边栏、横幅分类与模板区都渲染", async () => {
    render(<App />);
    expect(screen.getByRole("button", { name: "新建" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "打开" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "思维导图" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "流程图" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    // 应用标识带后端版本提示（异步取到），证明版本信息这条链路在
    expect(await screen.findByTitle(/v0\.1\.0/)).toBeInTheDocument();
  });

  it("新建 → 编辑器 → 返回首页（文档保留）→ 关闭文档", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    const homeTab = screen.getByRole("tab", { name: "开始" });
    expect(homeTab).toHaveAttribute("aria-selected", "true");
    for (const group of ["字体和段落", "工具", "样式", "排列", "替换"]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.getByRole("complementary", { name: "符号" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "返回首页" }));
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /未命名文档/ })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: /未命名文档/ }));
    expect(screen.getByRole("tab", { name: "开始" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "关闭文档" }));
    expect(screen.queryByRole("tab", { name: /未命名文档/ })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "精选模板" })).toBeInTheDocument();
  });

  it("切换功能区选项卡会换内容", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(screen.getByText("字体和段落")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("tab", { name: "插入" }));
    expect(screen.getByRole("tab", { name: "插入" })).toHaveAttribute("aria-selected", "true");
    for (const group of ["插图", "图部件", "文本", "其他"]) {
      expect(screen.getByText(group)).toBeInTheDocument();
    }
    expect(screen.queryByText("字体和段落")).not.toBeInTheDocument();
  });

  it("「选项」打开设置对话框，切换语言立即生效并记住偏好", async () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    fireEvent.click(screen.getByRole("button", { name: "选项" }));
    const dialog = screen.getByRole("dialog", { name: "选项" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "English" }));

    await waitFor(() => expect(screen.getByRole("tab", { name: "Home" })).toBeInTheDocument());
    expect(window.localStorage.getItem("language")).toBe("en");
    expect(document.documentElement.lang).toBe("en");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Insert" })).toBeInTheDocument();
  });

  it("「更多符号」打开符号库目录，Esc 关闭", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));

    fireEvent.click(screen.getByRole("button", { name: "更多符号" }));
    const dialog = screen.getByRole("dialog", { name: "符号库" });
    // 「基本形状」在左侧分类与右侧库卡片里各出现一次
    expect(within(dialog).getAllByText("基本形状")).toHaveLength(2);
    expect(within(dialog).getByRole("button", { name: "已添加" })).toBeInTheDocument();

    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("右侧图标条在「样式」与「操作指南」之间切换，再点一次收起面板", () => {
    render(<App />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(screen.getByRole("heading", { name: "如何制作流程图？" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.getByText("选中画布上的图形后，在这里调整它的样式。")).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "如何制作流程图？" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(screen.queryByText("选中画布上的图形后，在这里调整它的样式。")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "展开面板" })).toBeInTheDocument();
  });
});
