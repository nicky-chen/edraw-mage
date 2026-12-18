import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Button } from "./button";

describe("Button", () => {
  it("渲染文字并合并自定义类名", () => {
    render(<Button className="ml-2">保存</Button>);
    const el = screen.getByRole("button", { name: "保存" });
    expect(el).toHaveClass("ml-2");
    expect(el).toHaveClass("bg-primary");
  });

  it("默认类型是 button，避免在表单里误触发提交", () => {
    render(<Button>确定</Button>);
    expect(screen.getByRole("button", { name: "确定" })).toHaveAttribute("type", "button");
  });

  it("禁用态带 disabled 属性", () => {
    render(<Button disabled>导出</Button>);
    expect(screen.getByRole("button", { name: "导出" })).toBeDisabled();
  });
});
