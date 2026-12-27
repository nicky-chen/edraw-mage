import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";

import { NumberField } from "./NumberField";

describe("NumberField", () => {
  // 步进按钮的名称（「增加 宽度」）走语言包
  beforeEach(async () => {
    await changeLanguage("zh");
  });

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

  it("格式化精度不改原值，混合间距可以显式提交零", () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <NumberField label="间距" value={12.345678} precision={3} onCommit={onCommit} />,
    );
    const field = screen.getByRole("textbox");
    expect(field).toHaveValue("12.346");
    fireEvent.focus(field);
    fireEvent.blur(field);
    expect(onCommit).not.toHaveBeenCalled();
    rerender(<NumberField label="间距" value={0} mixed onCommit={onCommit} />);
    expect(field).toHaveValue("");
    fireEvent.change(field, { target: { value: "0" } });
    fireEvent.blur(field);
    expect(onCommit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it("显示最多两位小数，不取整", () => {
    render(<NumberField label="宽度" value={120.4567} onCommit={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "宽度" })).toHaveValue("120.46");
  });

  it("步进后跟随引擎回显，撤销和切换对象后不能把旧角度写给新对象", () => {
    const first = vi.fn();
    const second = vi.fn();
    const field = (value: number, onCommit: (value: number) => void) => (
      <NumberField label="角度" value={value} step={15} suffix="°" onCommit={onCommit} />
    );
    const { rerender, unmount } = render(field(345, first));
    fireEvent.click(screen.getByRole("button", { name: "增加 角度" }));
    expect(first.mock.calls).toEqual([[360]]);
    const input = screen.getByRole("textbox");
    rerender(field(0, first));
    expect(input).toHaveValue("0");
    rerender(field(345, first));
    expect(input).toHaveValue("345");
    rerender(field(28, second));
    expect(input).toHaveValue("28");
    fireEvent.focus(input);
    fireEvent.blur(input);
    unmount();
    expect(second).not.toHaveBeenCalled();
  });

  it("完整校验数字和当前单位，改写显示格式不抹掉原值的精度", () => {
    const onCommit = vi.fn();
    const { unmount } = render(
      <NumberField label="宽度" value={120.45678} suffix="pt" inlineUnit onCommit={onCommit} />,
    );
    const input = screen.getByRole("textbox");
    for (const value of ["78oops", "76.44.55", "72 mm", "1e", "1,5", "120.460 pt"]) {
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(input).toHaveValue("120.46");
    }
    expect(onCommit).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "  ７．５ PT " } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: "1e2pt" } });
    fireEvent.blur(input);
    fireEvent.change(input, { target: { value: "12pt3" } });
    unmount();
    expect(onCommit.mock.calls).toEqual([[7.5], [100]]);
  });

  it("上下按钮与方向键按步进增减，到范围边界就停", () => {
    const onCommit = vi.fn();
    const { rerender } = render(
      <NumberField label="宽度" value={120} min={1} max={1000} onCommit={onCommit} />,
    );
    fireEvent.click(screen.getByRole("button", { name: "增加 宽度" }));
    expect(onCommit).toHaveBeenLastCalledWith(121);
    fireEvent.click(screen.getByRole("button", { name: "减少 宽度" }));
    expect(onCommit).toHaveBeenLastCalledWith(119);
    const input = screen.getByRole("textbox", { name: "宽度" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(onCommit).toHaveBeenLastCalledWith(121);
    // Shift + 方向键一次走十步
    fireEvent.keyDown(input, { key: "ArrowDown", shiftKey: true });
    expect(onCommit).toHaveBeenLastCalledWith(110);
    // 到边界：不再提交，按钮置灰
    rerender(<NumberField label="宽度" value={1000} min={1} max={1000} onCommit={onCommit} />);
    expect(screen.getByRole("button", { name: "增加 宽度" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "增加 宽度" }));
    expect(onCommit).toHaveBeenLastCalledWith(110);
    expect(screen.getByRole("button", { name: "减少 宽度" })).toBeEnabled();
  });

  it("从边界值改写后可直接按箭头，只提交步进后的草稿", () => {
    const onCommit = vi.fn();
    render(<NumberField label="宽度" value={100} max={100} onCommit={onCommit} />);
    const input = screen.getByRole("textbox");
    const up = screen.getByRole("button", { name: "增加 宽度" });
    expect(up).toBeDisabled();
    input.focus();
    fireEvent.change(input, { target: { value: "80" } });
    expect(up).toBeEnabled();
    expect(fireEvent.mouseDown(up)).toBe(false);
    fireEvent.click(up);
    fireEvent.blur(input);
    expect(onCommit.mock.calls).toEqual([[81]]);
  });

  it("自定义步长：透明度百分比一次走 5", () => {
    const onCommit = vi.fn();
    render(<NumberField label="透明度" value={30} step={5} max={100} onCommit={onCommit} />);
    fireEvent.click(screen.getByRole("button", { name: "增加 透明度" }));
    expect(onCommit).toHaveBeenLastCalledWith(35);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "透明度" }), { key: "ArrowUp" });
    expect(onCommit).toHaveBeenLastCalledWith(35);
  });

  it("卸载时提交没提交的草稿：弹层因为点了外面被收起，输入的值不丢", () => {
    // E-04：焦点元素被移出文档时浏览器不派发失焦事件
    const onCommit = vi.fn();
    function Popup({ open }: { open: boolean }) {
      return open ? <NumberField label="宽度" value={120} min={1} onCommit={onCommit} /> : null;
    }
    const { rerender } = render(<Popup open />);
    const input = screen.getByRole("textbox", { name: "宽度" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "250.5" } });
    expect(onCommit).not.toHaveBeenCalled();
    // 没有失焦，直接卸载
    rerender(<Popup open={false} />);
    expect(screen.queryByRole("textbox", { name: "宽度" })).not.toBeInTheDocument();
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenCalledWith(250.5);
  });

  it("卸载时草稿为空、值没变或不是数字都不提交", () => {
    const onCommit = vi.fn();
    function Popup({ open }: { open: boolean }) {
      return open ? <NumberField label="宽度" value={120} onCommit={onCommit} /> : null;
    }
    const { rerender } = render(<Popup open />);
    // 没输入过
    rerender(<Popup open={false} />);
    expect(onCommit).not.toHaveBeenCalled();
    rerender(<Popup open />);
    const input = screen.getByRole("textbox", { name: "宽度" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "120.00" } });
    rerender(<Popup open={false} />);
    expect(onCommit).not.toHaveBeenCalled();
    rerender(<Popup open />);
    const again = screen.getByRole("textbox", { name: "宽度" });
    fireEvent.focus(again);
    fireEvent.change(again, { target: { value: "abc" } });
    rerender(<Popup open={false} />);
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("步进已经提交过的值，卸载时不重复提交；之后再手动改了才提交", () => {
    const onCommit = vi.fn();
    function Popup({ open }: { open: boolean }) {
      return open ? <NumberField label="角度" value={90} step={15} onCommit={onCommit} /> : null;
    }
    const { rerender } = render(<Popup open />);
    fireEvent.click(screen.getByRole("button", { name: "增加 角度" }));
    expect(onCommit).toHaveBeenCalledTimes(1);
    expect(onCommit).toHaveBeenLastCalledWith(105);
    // 回显还没到就收起了弹层：不重复下发
    rerender(<Popup open={false} />);
    expect(onCommit).toHaveBeenCalledTimes(1);

    rerender(<Popup open />);
    const input = screen.getByRole("textbox", { name: "角度" });
    fireEvent.click(screen.getByRole("button", { name: "增加 角度" }));
    fireEvent.change(input, { target: { value: "270" } });
    rerender(<Popup open={false} />);
    expect(onCommit).toHaveBeenLastCalledWith(270);
    expect(onCommit).toHaveBeenCalledTimes(3);
  });

  it("禁用时输入框与步进按钮都不可用", () => {
    render(<NumberField label="宽度" value={120} disabled onCommit={vi.fn()} />);
    expect(screen.getByRole("textbox", { name: "宽度" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "增加 宽度" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "减少 宽度" })).toBeDisabled();
  });
});
