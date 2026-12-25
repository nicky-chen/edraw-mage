import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { RightRail } from "./RightRail";

describe("右侧图标条", () => {
  const onSelect = vi.fn();

  beforeEach(async () => {
    await changeLanguage("zh");
    onSelect.mockReset();
  });

  it("顶部的折叠 / 展开按钮与「样式」「属性」「幻灯片」「操作指南」四个入口，没有底部的收起按钮", () => {
    render(<RightRail active="guide" resume="guide" onSelect={onSelect} />);
    expect(screen.getAllByRole("button")).toHaveLength(5);
    fireEvent.keyDown(screen.getByRole("button", { name: "样式" }), { key: "ArrowDown" });
    const properties = screen.getByRole("button", { name: "属性" });
    expect(properties).toHaveFocus();
    fireEvent.click(properties);
    expect(onSelect).toHaveBeenLastCalledWith("properties");
    fireEvent.click(screen.getByRole("button", { name: "幻灯片" }));
    expect(onSelect).toHaveBeenCalledWith("slides");
    expect(screen.getByRole("button", { name: "收起面板" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "样式" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "操作指南" })).toBeInTheDocument();
  });

  it("面板开着时：点顶部按钮收起，再点当前面板的入口也收起；点另一个入口是切换", () => {
    const { rerender } = render(<RightRail active="guide" resume="guide" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "收起面板" }));
    expect(onSelect).toHaveBeenLastCalledWith(null);

    rerender(<RightRail active="style" resume="style" onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "样式" }));
    expect(onSelect).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByRole("button", { name: "操作指南" }));
    expect(onSelect).toHaveBeenLastCalledWith("guide");
    // 当前面板由父组件决定（受控）：点入口只上报要切换到哪个面板
    expect(screen.getByRole("button", { name: "样式" })).toHaveAttribute("aria-pressed", "true");
  });

  it("收起状态下点顶部按钮展开的是上次的面板，不固定回到操作指南", () => {
    render(<RightRail active={null} resume="style" onSelect={onSelect} />);
    const expand = screen.getByRole("button", { name: "展开面板" });
    expect(expand).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(expand);
    expect(onSelect).toHaveBeenLastCalledWith("style");
  });
});
