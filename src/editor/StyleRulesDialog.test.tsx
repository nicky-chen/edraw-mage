import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { StyleRule } from "@/lib/types/bindings/StyleRule";

import { StyleRulesDialog } from "./StyleRulesDialog";

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

const page = (rules?: StyleRule[]): PageSummary =>
  ({ id: "p1", style_rules: rules }) as unknown as PageSummary;
const items = (): RenderItem[] =>
  [
    {
      id: "a",
      properties: [
        {
          name: "state",
          kind: "list",
          value: "done",
          prompt: "",
          choices: ["doing", "done"],
          format: "decimal",
          decimals: 0,
          grouping: false,
          unit: "",
        },
      ],
    },
  ] as unknown as RenderItem[];
const listed = () => document.querySelector("[data-style-rules]")?.textContent ?? "";

it("lists the page's rules and applies the whole list in one go", async () => {
  const done: StyleRule = {
    field: "state",
    op: "equals",
    value: "done",
    style: { fill: "#2e7d32" },
  };
  const apply = vi.fn(async (_rules: StyleRule[]) => true);
  const close = vi.fn();
  render(<StyleRulesDialog page={page([done])} items={items()} apply={apply} close={close} />);
  expect(listed()).toContain("state 等于 done → 填充");
  // 没有改动：「应用」置灰
  const submit = screen.getByRole("button", { name: "应用" });
  expect(submit).toBeDisabled();
  // 选中这条规则改成「不等于」：摘要跟着变，应用可点
  fireEvent.click(screen.getByRole("button", { name: "state 等于 done → 填充" }));
  fireEvent.change(screen.getByRole("combobox", { name: "条件" }), {
    target: { value: "not_equals" },
  });
  expect(listed()).toContain("state 不等于 done");
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  await waitFor(() => expect(apply).toHaveBeenCalledWith([{ ...done, op: "not_equals" }]));
  await waitFor(() => expect(close).toHaveBeenCalled());
});

it("adds a rule from the page's property names and validates before applying", async () => {
  const apply = vi.fn(async (_rules: StyleRule[]) => true);
  render(<StyleRulesDialog page={page()} items={items()} apply={apply} close={() => {}} />);
  expect(screen.getByText("这一页还没有样式规则。")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "新增规则" }));
  // 新规则还没选要改的样式：不合法，提示在、「应用」置灰
  expect(screen.getByText(/有规则还没填完/)).toBeInTheDocument();
  const submit = screen.getByRole("button", { name: "应用" });
  expect(submit).toBeDisabled();
  // 属性名默认取这一页的第一个属性（带候选列表的输入框按 combobox 算）
  expect(screen.getByRole("combobox", { name: "名称" })).toHaveValue("state");
  fireEvent.change(screen.getByRole("textbox", { name: "值" }), { target: { value: "done" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "填充" }));
  expect(screen.queryByText(/有规则还没填完/)).toBeNull();
  expect(submit).toBeEnabled();
  fireEvent.click(submit);
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  const [rules] = apply.mock.calls[0];
  expect(rules).toEqual([
    { field: "state", op: "equals", value: "done", style: { fill: "#D8F4EE" } },
  ]);
});

it("switches to a color scale and drops the plain style", async () => {
  const apply = vi.fn(async (_rules: StyleRule[]) => true);
  render(
    <StyleRulesDialog
      page={page([{ field: "load", op: "greater", value: "50", style: { line: "#017fff" } }])}
      items={items()}
      apply={apply}
      close={() => {}}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "load 大于 50 → 线条" }));
  fireEvent.change(screen.getByRole("combobox", { name: "条件" }), { target: { value: "scale" } });
  // 色带的表单出来了：最小值 / 最大值 / 涂到；原来的线条样式不再带上
  expect(screen.getByRole("spinbutton", { name: "最小值" })).toHaveValue(0);
  expect(screen.getByRole("spinbutton", { name: "最大值" })).toHaveValue(100);
  expect(listed()).toContain("load 色带 → 填充");
  fireEvent.click(screen.getByRole("button", { name: "应用" }));
  await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
  const [rules] = apply.mock.calls[0];
  expect(rules[0]).toEqual({
    field: "load",
    op: "scale",
    value: "",
    style: {},
    scale: { min: 0, max: 100, colors: ["#ffffff", "#e74c3c"], target: "fill" },
  });
});
