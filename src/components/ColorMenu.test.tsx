import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import documentColors from "@/lib/documentColors.json";
import { clearRecentColors, pushRecentColor, recentColors } from "@/lib/recentColors";

import { ColorMenu } from "./ColorMenu";
import { ColorPickerDialog } from "./ColorPickerDialog";

const THEME = ["#ffffff", "#191919", "#515a6e", "#8c95a6"];
// 第一个与主题颜色重复：菜单里不该出现两遍
const STANDARD = ["#191919", "#ff0000", "#00ff00"];

function renderMenu(props: Partial<Parameters<typeof ColorMenu>[0]> = {}) {
  const onChange = vi.fn();
  const onMore = vi.fn();
  const view = render(
    <ColorMenu
      value={null}
      onChange={onChange}
      themeColors={THEME}
      standardColors={STANDARD}
      onMore={onMore}
      {...props}
    />,
  );
  return { ...view, onChange, onMore };
}

/** 各分区的标题，按界面上的顺序。 */
const sections = (container: HTMLElement) =>
  [...container.querySelectorAll('[role="group"]')].map((group) => group.getAttribute("aria-label"));

describe("ColorMenu", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    clearRecentColors();
  });

  it("分区顺序固定：最近使用颜色 / 主题颜色 / 标准颜色 / 更多颜色 / 取色器 / 无颜色", () => {
    pushRecentColor("#123456");
    const first = renderMenu({ allowNone: true });
    expect(sections(first.container)).toEqual(["最近使用颜色", "主题颜色", "标准颜色"]);
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "更多颜色…",
      "取色器",
      "无颜色",
    ]);
    // 空历史用默认色填满十格，不写进最近记录
    clearRecentColors();
    first.unmount();
    const noRecent = renderMenu({ allowNone: true });
    expect(sections(noRecent.container)).toEqual(["最近使用颜色","主题颜色","标准颜色"]);
    expect(within(screen.getByRole("group",{name:"最近使用颜色"})).getAllByRole("button")).toHaveLength(10);
    expect(recentColors()).toEqual([]);
  });

  it("标出当前值；与主题颜色重复的色在标准颜色里不重复列", () => {
    renderMenu({ value: "#FF0000" });
    expect(screen.getByRole("button", { name: "#ff0000" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "#ffffff" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getAllByRole("button", { name: "#191919" })).toHaveLength(1);
    // 色块画的就是它自己的颜色
    const swatch = screen.getByRole("button", { name: "#00ff00" });
    expect(swatch).toHaveStyle({ backgroundColor: "#00ff00" });
  });

  it("点色块回调并记进最近使用颜色（存的时候统一成小写）", () => {
    const first = renderMenu();
    fireEvent.click(screen.getByRole("button", { name: "#ff0000" }));
    expect(first.onChange).toHaveBeenCalledWith("#ff0000");
    expect(recentColors()).toEqual(["#ff0000"]);
    first.unmount();
    // 再开一次菜单：最近使用里有它，无障碍名称带上分区名，与标准颜色里的同名色块分得开
    const again = renderMenu();
    expect(sections(again.container)).toEqual(["最近使用颜色", "主题颜色", "标准颜色"]);
    const recent = within(
      again.container.querySelector('[role="group"][aria-label="最近使用颜色"]') as HTMLElement,
    );
    expect(recent.getByRole("button", { name: "最近使用颜色 #ff0000" })).toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "#ff0000" })).toHaveLength(1);
  });

  it("无颜色：allowNone 才显示，点了给 null，当前值为 null 时它高亮；文案可换", () => {
    const withoutNone = renderMenu();
    expect(withoutNone.queryByRole("menuitem", { name: "无颜色" })).not.toBeInTheDocument();
    withoutNone.unmount();

    const withNone = renderMenu({ allowNone: true });
    const none = screen.getByRole("menuitem", { name: "无颜色" });
    expect(none).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(none);
    expect(withNone.onChange).toHaveBeenCalledWith(null);
    expect(recentColors()).toEqual([]);
    withNone.unmount();

    // 选了颜色之后「无颜色」不再高亮
    const colored = renderMenu({ allowNone: true, value: "#ffffff" });
    expect(screen.getByRole("menuitem", { name: "无颜色" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    colored.unmount();

    // 高光这类有自己的说法
    renderMenu({ allowNone: true, noneLabel: "无高光" });
    expect(screen.getByRole("menuitem", { name: "无高光" })).toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "无颜色" })).not.toBeInTheDocument();
  });

  it("更多颜色…只回调，由调用方开对话框", () => {
    const { onMore } = renderMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "更多颜色…" }));
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  it("不传色板时：主题颜色用文档色板，标准颜色里不重复主题颜色的色", () => {
    const view = render(
      <ColorMenu value={null} onChange={vi.fn()} onMore={vi.fn()} allowNone />,
    );
    const names = sections(view.container);
    expect(names[1]).toBe("主题颜色");
    const theme = within(
      view.container.querySelector('[role="group"][aria-label="主题颜色"]') as HTMLElement,
    );
    for (const color of documentColors.palette) {
      expect(theme.getByRole("button", { name: color })).toBeInTheDocument();
    }
    // 有「标准颜色」分区的话，里面不该有主题颜色已有的色；没有这一段时干脆不显示这个分区
    const standard = view.container.querySelector('[role="group"][aria-label="标准颜色"]');
    if (standard) {
      const listed = [...standard.querySelectorAll("button")].map((button) => button.title);
      expect(listed.filter((color) => documentColors.palette.includes(color))).toEqual([]);
    }
    expect(names[0]).toBe("最近使用颜色");
  });
});

describe("ColorPickerDialog", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    clearRecentColors();
  });

  const hexInput = () => screen.getByRole("textbox", { name: "十六进制" });
  const preview = () => screen.getByRole("img", { name: "颜色预览" });

  it("带初始颜色打开：预览与十六进制输入框都是它", () => {
    render(<ColorPickerDialog title="更多颜色" value="#1a2b3c" onConfirm={vi.fn()} onClose={vi.fn()} />);
    expect(screen.getByRole("dialog", { name: "更多颜色" })).toBeInTheDocument();
    expect(hexInput()).toHaveValue("#1a2b3c");
    expect(preview()).toHaveStyle({ backgroundColor: "#1a2b3c" });
    // 色相滑块读得出当前色相
    expect(screen.getByRole("slider", { name: "色相" })).toHaveAttribute("aria-valuenow", "210");
  });

  it("输入十六进制：回车后规范成小写并换色；确定回传并记进最近使用颜色", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ColorPickerDialog title="更多颜色" value="#000000" onConfirm={onConfirm} onClose={onClose} />,
    );
    fireEvent.change(hexInput(), { target: { value: "#1A2B3C" } });
    fireEvent.keyDown(hexInput(), { key: "Enter" });
    expect(hexInput()).toHaveValue("#1a2b3c");
    expect(preview()).toHaveStyle({ backgroundColor: "#1a2b3c" });
    // 三位缩写与不带 # 的写法也认
    fireEvent.change(hexInput(), { target: { value: "f00" } });
    fireEvent.blur(hexInput());
    expect(hexInput()).toHaveValue("#ff0000");
    expect(preview()).toHaveStyle({ backgroundColor: "#ff0000" });

    fireEvent.click(screen.getByRole("button", { name: "确定" }));
    expect(onConfirm).toHaveBeenCalledWith("#ff0000");
    expect(onClose).not.toHaveBeenCalled();
    expect(recentColors()).toEqual(["#ff0000"]);
  });

  it("非法的十六进制：提示错误，颜色不变；空输入退回当前颜色", () => {
    render(<ColorPickerDialog title="更多颜色" value="#00ff00" onConfirm={vi.fn()} onClose={vi.fn()} />);
    fireEvent.change(hexInput(), { target: { value: "#12g45z" } });
    fireEvent.blur(hexInput());
    expect(screen.getByRole("alert")).toHaveTextContent("请输入 6 位十六进制颜色");
    expect(hexInput()).toHaveAttribute("aria-invalid", "true");
    expect(preview()).toHaveStyle({ backgroundColor: "#00ff00" });
    // 空输入不算错
    fireEvent.change(hexInput(), { target: { value: "   " } });
    fireEvent.blur(hexInput());
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(hexInput()).toHaveValue("#00ff00");
  });

  it("点预设色块换色，输入框跟着显示；取消不回传、不记最近使用", () => {
    const onConfirm = vi.fn();
    const onClose = vi.fn();
    render(
      <ColorPickerDialog
        title="更多颜色"
        value={null}
        presets={["#0000ff", "#00ff00"]}
        onConfirm={onConfirm}
        onClose={onClose}
      />,
    );
    // 没给初始颜色：从黑色开始
    expect(hexInput()).toHaveValue("#000000");
    expect(preview()).toHaveStyle({ backgroundColor: "#000000" });
    fireEvent.click(screen.getByRole("button", { name: "#00ff00" }));
    expect(hexInput()).toHaveValue("#00ff00");
    expect(screen.getByRole("button", { name: "#00ff00" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "#0000ff" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );

    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(recentColors()).toEqual([]);
  });

  it("色相条能用键盘：方向键一步 1°、按住 Shift 10°、Home / End 到两端", () => {
    render(
      <ColorPickerDialog title="更多颜色" value="#ff0000" onConfirm={vi.fn()} onClose={vi.fn()} />,
    );
    const hue = screen.getByRole("slider", { name: "色相" });
    expect(hue).toHaveAttribute("aria-valuenow", "0");
    expect(hexInput()).toHaveValue("#ff0000");
    fireEvent.keyDown(hue, { key: "ArrowRight" });
    expect(hue).toHaveAttribute("aria-valuenow", "1");
    expect(hexInput()).toHaveValue("#ff0400");
    fireEvent.keyDown(hue, { key: "ArrowRight", shiftKey: true });
    expect(hue).toHaveAttribute("aria-valuenow", "11");
    expect(hexInput()).toHaveValue("#ff2f00");
    fireEvent.keyDown(hue, { key: "End" });
    expect(hue).toHaveAttribute("aria-valuenow", "360");
    expect(hexInput()).toHaveValue("#ff0000");
    fireEvent.keyDown(hue, { key: "ArrowLeft" });
    expect(hexInput()).toHaveValue("#ff0004");
    // 两端不越界
    fireEvent.keyDown(hue, { key: "Home" });
    fireEvent.keyDown(hue, { key: "ArrowLeft" });
    expect(hue).toHaveAttribute("aria-valuenow", "0");
    fireEvent.keyDown(hue, { key: "End" });
    fireEvent.keyDown(hue, { key: "ArrowRight", shiftKey: true });
    expect(hue).toHaveAttribute("aria-valuenow", "360");
  });

  it("色域能用键盘：左右调饱和度、上下调明度，按住 Shift 走大步", () => {
    render(
      <ColorPickerDialog title="更多颜色" value="#ff0000" onConfirm={vi.fn()} onClose={vi.fn()} />,
    );
    const area = screen.getByRole("group", { name: /饱和度与明度/ });
    fireEvent.keyDown(area, { key: "ArrowLeft" });
    expect(hexInput()).toHaveValue("#ff0505");
    fireEvent.keyDown(area, { key: "ArrowDown", shiftKey: true });
    expect(hexInput()).toHaveValue("#e60505");
    // 调到头不越界：一路按到饱和度 0、明度 1
    for (let step = 0; step < 12; step += 1) fireEvent.keyDown(area, { key: "ArrowLeft", shiftKey: true });
    for (let step = 0; step < 12; step += 1) fireEvent.keyDown(area, { key: "ArrowUp", shiftKey: true });
    expect(hexInput()).toHaveValue("#ffffff");
    expect(preview()).toHaveStyle({ backgroundColor: "#ffffff" });
  });

  it("Esc 关闭", () => {
    const onClose = vi.fn();
    render(<ColorPickerDialog title="更多颜色" value="#ffffff" onConfirm={vi.fn()} onClose={onClose} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
