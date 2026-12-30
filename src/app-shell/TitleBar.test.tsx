import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { TitleBar, type TitleBarProps } from "./TitleBar";

const LONG_TITLE = "一个很长很长很长很长很长很长很长很长的文档标题";
const docs = [
  { id: "a", title: "流程图一" },
  { id: "b", title: LONG_TITLE },
];

function renderBar(props: Partial<TitleBarProps> = {}) {
  const callbacks = {
    onShowHome: vi.fn(),
    onShowDoc: vi.fn(),
    onCloseDoc: vi.fn(),
    onNewDoc: vi.fn(),
  };
  const view = render(
    <TitleBar docs={docs} currentId="a" homeActive={false} {...callbacks} {...props} />,
  );
  return { ...view, callbacks };
}

/** 标签条里按名字取一个标签。 */
const tab = (name: string | RegExp) =>
  within(screen.getByRole("tablist", { name: "文档标签" })).getByRole("tab", { name });

beforeEach(async () => {
  await changeLanguage("zh");
  window.localStorage.setItem("language", "zh");
});

describe("标题栏 · 文档标签条", () => {
  it("是一个 tablist：首页标签在前，其后是开着的文档（按给的顺序），「+」在它外面", () => {
    renderBar();
    const list = screen.getByRole("tablist", { name: "文档标签" });
    expect(
      within(list)
        .getAllByRole("tab")
        .map((item) => item.textContent),
    ).toEqual(["首页", "流程图一", LONG_TITLE]);
    // 标签的名称就是标题：里面的关闭按钮带着自己的名称，不拼进标签
    expect(tab("流程图一")).toHaveAccessibleName("流程图一");
    const plus = screen.getByRole("button", { name: "新建文档" });
    expect(list).not.toContainElement(plus);
    expect(plus).toHaveAttribute("title", "新建文档");
  });

  it("当前所在的文档标签高亮；停在首页时高亮的是首页标签", () => {
    const first = renderBar({ currentId: "b" });
    expect(tab("首页")).toHaveAttribute("aria-selected", "false");
    expect(tab("流程图一")).toHaveAttribute("aria-selected", "false");
    expect(tab(LONG_TITLE)).toHaveAttribute("aria-selected", "true");
    first.unmount();

    // 停在首页：高亮的是首页标签，哪怕引擎里有一份当前文档
    renderBar({ homeActive: true, currentId: "a" });
    expect(tab("首页")).toHaveAttribute("aria-selected", "true");
    for (const doc of docs) expect(tab(doc.title)).toHaveAttribute("aria-selected", "false");
  });

  it("点首页标签、文档标签、「+」各自触发对应的回调，文档标签带的是它的 id", () => {
    const { callbacks } = renderBar({ currentId: "b" });
    fireEvent.click(tab("首页"));
    expect(callbacks.onShowHome).toHaveBeenCalledTimes(1);
    fireEvent.click(tab(LONG_TITLE));
    expect(callbacks.onShowDoc).toHaveBeenCalledWith("b");
    fireEvent.click(tab("流程图一"));
    expect(callbacks.onShowDoc).toHaveBeenCalledWith("a");
    fireEvent.click(screen.getByRole("button", { name: "新建文档" }));
    expect(callbacks.onNewDoc).toHaveBeenCalledTimes(1);
    expect(callbacks.onCloseDoc).not.toHaveBeenCalled();
  });

  it("关闭按钮的名称带上文档标题；点它只关这一个标签，不会连带切过去", () => {
    const { callbacks } = renderBar({ currentId: "b" });
    const close = within(tab("流程图一")).getByRole("button", { name: "关闭「流程图一」" });
    expect(close).toHaveAttribute("title", "关闭「流程图一」");
    fireEvent.click(close);
    expect(callbacks.onCloseDoc).toHaveBeenCalledTimes(1);
    expect(callbacks.onCloseDoc).toHaveBeenCalledWith("a");
    expect(callbacks.onShowDoc).not.toHaveBeenCalled();
  });

  it("键盘可达：标签能聚焦，回车 / 空格等于点一下；按键落在关闭按钮上时归按钮", () => {
    const { callbacks } = renderBar({ currentId: "b" });
    const first = tab("流程图一");
    expect(first).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(first, { key: "Enter" });
    expect(callbacks.onShowDoc).toHaveBeenCalledWith("a");
    fireEvent.keyDown(first, { key: " " });
    expect(callbacks.onShowDoc).toHaveBeenCalledTimes(2);
    // 别的按键不算激活
    fireEvent.keyDown(first, { key: "x" });
    expect(callbacks.onShowDoc).toHaveBeenCalledTimes(2);

    const close = within(first).getByRole("button", { name: "关闭「流程图一」" });
    fireEvent.keyDown(close, { key: "Enter" });
    expect(callbacks.onShowDoc).toHaveBeenCalledTimes(2);
    fireEvent.click(close);
    expect(callbacks.onCloseDoc).toHaveBeenCalledWith("a");
  });

  it("标题过长会截断，悬停提示全文", () => {
    renderBar();
    const long = tab(LONG_TITLE);
    expect(long).toHaveAttribute("title", LONG_TITLE);
    expect(long.querySelector("span")).toHaveClass("truncate", "min-w-0");
  });

  it("放不下时一起收缩：「+」与首页标签不让位，文档标签的标题让位", () => {
    renderBar();
    expect(screen.getByRole("button", { name: "新建文档" })).toHaveClass("shrink-0");
    expect(tab("首页")).toHaveClass("shrink-0");
    for (const doc of docs) {
      const item = tab(doc.title);
      expect(item).not.toHaveClass("shrink-0");
      // 能缩到 112（图标 + 短标题 + 关闭），标题在里面让位
      expect(item).toHaveClass("min-w-28");
      expect(item.querySelector("span")).toHaveClass("min-w-0", "truncate");
    }
  });

  it("没有文档时只剩首页标签与「+」", () => {
    renderBar({ docs: [], currentId: null, homeActive: true });
    const list = screen.getByRole("tablist", { name: "文档标签" });
    expect(within(list).getAllByRole("tab")).toHaveLength(1);
    expect(screen.getByRole("button", { name: "新建文档" })).toBeInTheDocument();
  });

  it("切到英文：标签条、首页标签、关闭与「+」的名称跟着换", async () => {
    await changeLanguage("en");
    renderBar();
    const list = screen.getByRole("tablist", { name: "Document tabs" });
    expect(within(list).getByRole("tab", { name: "Home" })).toBeInTheDocument();
    expect(
      within(within(list).getByRole("tab", { name: "流程图一" })).getByRole("button", {
        name: "Close “流程图一”",
      }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New document" })).toBeInTheDocument();
  });
});

describe("标签右键菜单", () => {
  it("以标签的显示顺序划分左右，不切换当前文档", () => {
    const commands = { run: vi.fn(), close: vi.fn() };
    const { callbacks } = renderBar({ docs: [docs[1], docs[0]], commands });
    fireEvent.contextMenu(tab(LONG_TITLE));
    expect(callbacks.onShowDoc).not.toHaveBeenCalled();
    expect(screen.getByRole("menuitem", { name: "关闭左侧文件" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    expect(screen.getByRole("menuitem", { name: "打开文件所在目录" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.click(screen.getByRole("menuitem", { name: "关闭右侧文件" }));
    expect(commands.close).toHaveBeenCalledWith(["a"]);
  });
  it("行内改名允许取消、输入法组字及回车确认", () => {
    const commands = { run: vi.fn(), close: vi.fn() };
    renderBar({ commands });
    const edit = () => {
      fireEvent.contextMenu(tab("流程图一"));
      fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
      return screen.getByRole("textbox", { name: "重命名" });
    };
    const input = edit();
    fireEvent.change(input, { target: { value: "测试" } });
    fireEvent.keyDown(input, { key: "Enter", isComposing: true });
    expect(commands.run).not.toHaveBeenCalled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(commands.run).not.toHaveBeenCalled();
    const next = edit();
    fireEvent.change(next, { target: { value: " 新名称 " } });
    fireEvent.keyDown(next, { key: "Enter" });
    expect(commands.run).toHaveBeenCalledWith("rename", { id: "a", title: "新名称" });
  });

  it("有新版本待安装时亮标记；点应用标识或标记都打开「关于」，没有新版本就没有标记", () => {
    const onAbout = vi.fn();
    const view = renderBar({ updateVersion: "0.2.0", onAbout });
    const badge = screen.getByRole("button", { name: "新版本 v0.2.0" });
    expect(badge).toHaveAttribute("title", "新版本 v0.2.0");
    fireEvent.click(badge);
    fireEvent.click(screen.getByRole("button", { name: "关于句芒图示" }));
    expect(onAbout).toHaveBeenCalledTimes(2);
    view.unmount();

    renderBar({ updateVersion: null, onAbout });
    expect(screen.queryByRole("button", { name: /新版本/ })).toBeNull();
    expect(screen.getByRole("button", { name: "关于句芒图示" })).toBeInTheDocument();
  });
});
