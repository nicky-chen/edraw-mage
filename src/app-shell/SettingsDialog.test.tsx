import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { mocks } = vi.hoisted(() => ({
  mocks: {
    appSettingsGet: vi.fn(),
    appSettingsSet: vi.fn(),
    fontFamilies: vi.fn(),
  },
}));

vi.mock("@/lib/ipc", () => mocks);

import { changeLanguage } from "@/i18n";
import defaultSettings from "@/lib/defaultSettings.json";
import type { AppSettings } from "@/lib/types/bindings/AppSettings";
import { SettingsDialog } from "./SettingsDialog";

/** 库里存着的一份设置：每一项都动过，跟出厂默认值挑不出相同的值。 */
const stored: AppSettings = {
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

const DEFAULTS: AppSettings = defaultSettings as AppSettings;

function copy(settings: AppSettings): AppSettings {
  return {
    ...settings,
    text: { ...settings.text },
    shape: { ...settings.shape },
    connector: { ...settings.connector },
    page: { ...settings.page },
  };
}

/** 往数字输入框里输一个值并提交（失焦）。 */
function typeNumber(field: HTMLElement, value: string) {
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

describe("「选项」对话框", () => {
  const onClose = vi.fn();

  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    onClose.mockReset();
    mocks.appSettingsGet.mockReset().mockResolvedValue(copy(stored));
    mocks.appSettingsSet
      .mockReset()
      .mockImplementation((next: AppSettings) => Promise.resolve(next));
    mocks.fontFamilies.mockReset().mockResolvedValue([]);
  });

  it("打开时从后端读设置，落在「常规」；尺寸是契约里的对话框档位", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "选项" });
    expect(dialog).toHaveClass("w-dialog-w", "h-dialog-h");

    // 左侧五个分组，默认停在「常规」
    const names = ["常规", "默认文本", "默认形状", "默认连接线", "默认页面"];
    for (const name of names) {
      expect(within(dialog).getByRole("tab", { name })).toBeInTheDocument();
    }
    expect(within(dialog).getByRole("tab", { name: "常规" })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    // 语言不依赖后端，设置还没读回来就能切
    expect(within(dialog).getByRole("radio", { name: "简体中文" })).toHaveAttribute(
      "aria-checked",
      "true",
    );

    // 读回来之后撤销层数显示库里的值
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("120"),
    );
    expect(mocks.appSettingsGet).toHaveBeenCalledTimes(1);
  });

  it("关着的时候不读也不渲染", () => {
    render(<SettingsDialog open={false} onClose={onClose} />);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(mocks.appSettingsGet).not.toHaveBeenCalled();
  });

  it("取消：草稿丢弃，不写库；再打开读到的还是库里的值", async () => {
    const view = render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() => expect(within(dialog).getByRole("tab", { name: "常规" })));
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("14"),
    );
    typeNumber(within(dialog).getByRole("textbox", { name: "字号" }), "20");
    expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("20");

    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();

    // 再打开：重新从后端读，草稿没了
    view.rerender(<SettingsDialog open={false} onClose={onClose} />);
    view.rerender(<SettingsDialog open onClose={onClose} />);
    const reopened = await screen.findByRole("dialog", { name: "选项" });
    fireEvent.click(within(reopened).getByRole("tab", { name: "默认文本" }));
    await waitFor(() =>
      expect(within(reopened).getByRole("textbox", { name: "字号" })).toHaveValue("14"),
    );
    expect(mocks.appSettingsGet).toHaveBeenCalledTimes(2);
  });

  it("Esc 与点遮罩同样算取消：关闭但不写库", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "撤销层数" })));
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "9");

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();
    fireEvent.click(dialog.parentElement as HTMLElement);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();
  });

  it("数字输入框里的 Esc 只放弃这个框里没提交的输入，不连带取消整个对话框", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "撤销层数" })));
    // 别的分组里已经改好、还没提交的草稿
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "33");

    // 字号框里输了一半按 Esc：这一框回到原值，对话框还开着
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("14"),
    );
    const fontSize = within(dialog).getByRole("textbox", { name: "字号" });
    fireEvent.focus(fontSize);
    fireEvent.change(fontSize, { target: { value: "999" } });
    fireEvent.keyDown(fontSize, { key: "Escape" });
    expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("14");
    expect(onClose).not.toHaveBeenCalled();

    // 草稿没丢
    fireEvent.click(within(dialog).getByRole("tab", { name: "常规" }));
    expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("33");

    // 输入框之外按 Esc 才是取消整个对话框
    fireEvent.keyDown(within(dialog).getByRole("tab", { name: "常规" }), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();
  });

  it("确定：整份草稿写库后关闭，写的是完整的设置对象", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });

    // 各分组各改一项
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "撤销层数" })));
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "200.6");
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("14"),
    );
    typeNumber(within(dialog).getByRole("textbox", { name: "字号" }), "20");
    fireEvent.click(within(dialog).getByRole("button", { name: "斜体" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "#e74c3c" }));
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认形状" }));
    const fill = within(dialog).getByRole("radiogroup", { name: "填充颜色" });
    fireEvent.click(within(fill).getByRole("radio", { name: "#2ecc71" }));
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认连接线" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "直角" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "隐形式" }));
    typeNumber(within(dialog).getByRole("textbox", { name: "线宽" }), "3");
    fireEvent.click(within(dialog).getByRole("radio", { name: "点线" }));
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认页面" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "A5" }));
    fireEvent.click(within(dialog).getByRole("radio", { name: "横向" }));

    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => expect(mocks.appSettingsSet).toHaveBeenCalledTimes(1));
    expect(mocks.appSettingsSet).toHaveBeenCalledWith({
      text: { ...stored.text, font_size: 20, italic: true, color: "#e74c3c" },
      shape: { ...stored.shape, fill_color: "#2ecc71" },
      connector: {
        ...stored.connector,
        kind: "orthogonal",
        end_arrow: "stealth",
        width: 3,
        dash: "dot",
      },
      page: { ...stored.page, size: "A5", orientation: "landscape" },
      // 撤销层数取整
      history_limit: 201,
      freehand_smoothing: false,
      mcp_enabled: false,
    });
    // 关闭由父组件按 open 控制：这里只要求回调被调到一次
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("恢复默认：各个分组都回到出厂值，仍然要点确定才写库", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "撤销层数" })));
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "5");

    fireEvent.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("60");
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    expect(within(dialog).getByRole("textbox", { name: "字号" })).toHaveValue("10.5");
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认页面" }));
    expect(within(dialog).getByRole("radio", { name: "A4" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(dialog).getByRole("radio", { name: "横向" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => expect(mocks.appSettingsSet).toHaveBeenCalledTimes(1));
    expect(mocks.appSettingsSet).toHaveBeenCalledWith({
      text: DEFAULTS.text,
      shape: DEFAULTS.shape,
      connector: DEFAULTS.connector,
      page: DEFAULTS.page,
      history_limit: DEFAULTS.history_limit,
      freehand_smoothing: DEFAULTS.freehand_smoothing,
      mcp_enabled: DEFAULTS.mcp_enabled,
    });
  });

  it("手绘笔迹平滑：常规里恢复默认回到出厂值（开），写回设置", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    const toggle = await waitFor(() =>
      within(dialog).getByRole("checkbox", { name: "手绘笔迹平滑" }),
    );
    // 库里存的是关
    expect(toggle).not.toBeChecked();
    fireEvent.click(toggle);
    expect(toggle).toBeChecked();
    // 恢复默认：出厂值是开着的
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    expect(within(dialog).getByRole("checkbox", { name: "手绘笔迹平滑" })).toBeChecked();
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => expect(mocks.appSettingsSet).toHaveBeenCalledTimes(1));
    expect(mocks.appSettingsSet.mock.calls[0][0].freehand_smoothing).toBe(true);
  });

  it("取消在恢复默认之后：库里还是原来那份", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() =>
      expect(within(dialog).getByRole("button", { name: "恢复默认" })).toBeEnabled(),
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "恢复默认" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("读设置失败：给出原因，可以重试；重试成功后照常显示", async () => {
    mocks.appSettingsGet.mockRejectedValueOnce(new Error("库文件被占用"));
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "读取设置失败：库文件被占用",
    );
    expect(within(dialog).getByRole("button", { name: "确定" })).toBeDisabled();

    fireEvent.click(within(dialog).getByRole("button", { name: "重试" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("120"),
    );
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    expect(within(dialog).getByRole("button", { name: "确定" })).toBeEnabled();
  });

  it("写库失败：留在对话框里、草稿不丢，并给出原因", async () => {
    mocks.appSettingsSet.mockRejectedValue(new Error("数据库是只读的"));
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "撤销层数" })));
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "33");

    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "保存设置失败：数据库是只读的",
    );
    expect(onClose).not.toHaveBeenCalled();
    expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("33");
  });

  it("语言切换立即生效并记住偏好，但不进应用设置的写库", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    fireEvent.click(within(dialog).getByRole("radio", { name: "English" }));

    await waitFor(() =>
      expect(within(dialog).getByRole("tab", { name: "Default text" })).toBeInTheDocument(),
    );
    expect(window.localStorage.getItem("language")).toBe("en");
    expect(mocks.appSettingsSet).not.toHaveBeenCalled();
  });

  it("默认文本：字体下拉带着当前字体（哪怕系统字体列表里没有），打开时才取字体列表", async () => {
    mocks.fontFamilies.mockResolvedValue(["Helvetica", "Menlo"]);
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("combobox", { name: "字体" })).toHaveValue("PingFang SC"),
    );
    // 当前字体不在系统字体列表里也要有一项，免得下拉显示空白
    expect(within(dialog).getAllByRole("option", { name: "PingFang SC" })).toHaveLength(1);
    expect(mocks.fontFamilies).not.toHaveBeenCalled();

    fireEvent.focus(within(dialog).getByRole("combobox", { name: "字体" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("option", { name: "Menlo" })).toBeInTheDocument(),
    );
    fireEvent.change(within(dialog).getByRole("combobox", { name: "字体" }), {
      target: { value: "Menlo" },
    });
    // 只取一次
    fireEvent.focus(within(dialog).getByRole("combobox", { name: "字体" }));
    expect(mocks.fontFamilies).toHaveBeenCalledTimes(1);

    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    await waitFor(() => expect(mocks.appSettingsSet).toHaveBeenCalledTimes(1));
    expect(mocks.appSettingsSet.mock.calls[0][0].text.font_family).toBe("Menlo");
  });

  it("颜色不在色板里：选中态不乱，并把当前颜色显示出来", async () => {
    mocks.appSettingsGet.mockResolvedValue({
      ...copy(stored),
      text: { ...stored.text, color: "#123456" },
    });
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    fireEvent.click(within(dialog).getByRole("tab", { name: "默认文本" }));
    expect(await within(dialog).findByText("当前颜色：#123456")).toBeInTheDocument();
    expect(within(dialog).getByRole("radio", { name: "#e74c3c" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });

  it("数字越界时收到可设范围内（与引擎一致）", async () => {
    render(<SettingsDialog open onClose={onClose} />);
    const dialog = await screen.findByRole("dialog", { name: "选项" });
    await waitFor(() => expect(within(dialog).getByRole("textbox", { name: "撤销层数" })));
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "99999");
    expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("1000");
    typeNumber(within(dialog).getByRole("textbox", { name: "撤销层数" }), "0");
    expect(within(dialog).getByRole("textbox", { name: "撤销层数" })).toHaveValue("1");
  });
});
