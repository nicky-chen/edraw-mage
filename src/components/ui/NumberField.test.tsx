import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { NumberField } from "./NumberField";

describe("NumberField", () => {
  it("显示外部值，回车提交并收到范围内", () => {
    const onCommit = vi.fn();
    render(<NumberField label="宽度" value={120} min={1} onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "宽度" });
    expect(input).toHaveValue("120");
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "0" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onCommit).toHaveBeenCalledWith(1);
  });

  it("失焦提交；值没变或不是数字就不提交", () => {
    const onCommit = vi.fn();
    render(<NumberField label="高度" value={80} onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "高度" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "80" } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "abc" } });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    // 不是数字：退回原值
    expect(input).toHaveValue("80");
  });

  it("Esc 放弃输入：失焦也不提交，回到原值", () => {
    const onCommit = vi.fn();
    render(<NumberField label="高度" value={80} onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "高度" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "200" } });
    fireEvent.keyDown(input, { key: "Escape" });
    fireEvent.blur(input);
    expect(onCommit).not.toHaveBeenCalled();
    expect(input).toHaveValue("80");
  });
});
