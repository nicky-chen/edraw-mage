import { expect, it } from "vitest";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { StyleRule } from "@/lib/types/bindings/StyleRule";
import {
  MAX_RULES,
  newRule,
  numeric,
  ruleNames,
  ruleValid,
  rulesValid,
  sameRules,
  touched,
  withOperator,
} from "./styleRules";

const red: StyleRule = { field: "state", op: "equals", value: "done", style: { fill: "#2e7d32" } };

it("accepts the numbers the engine accepts", () => {
  expect(numeric(" 12.5 ")).toBe(12.5);
  expect(numeric("1e3")).toBe(1000);
  expect(numeric("-.5")).toBe(-0.5);
  for (const bad of ["inf", "NaN", "1e400", "0x10", "12px", ""])
    expect(numeric(bad), bad).toBeNull();
});

it("mirrors the engine's validity rules", () => {
  expect(ruleValid(red)).toBe(true);
  // 属性名：非空、不带首尾空白
  expect(ruleValid({ ...red, field: " " })).toBe(false);
  expect(ruleValid({ ...red, field: " state" })).toBe(false);
  // 大小比较的操作数必须是数；等于 / 包含按文字比
  expect(ruleValid({ ...red, op: "greater", value: "many" })).toBe(false);
  expect(ruleValid({ ...red, op: "greater", value: "80" })).toBe(true);
  expect(ruleValid({ ...red, op: "not_equals", value: "Done" })).toBe(true);
  expect(ruleValid({ ...red, op: "contains", value: "   " })).toBe(false);
  expect(ruleValid({ ...red, op: "empty", value: "" })).toBe(true);
  // 至少改一项；颜色写成 #rrggbb
  expect(ruleValid({ ...red, style: {} })).toBe(false);
  expect(ruleValid({ ...red, style: { fill: "green" } })).toBe(false);
  expect(ruleValid({ ...red, style: { fill: "#ffffffff" } })).toBe(false);
  expect(ruleValid({ ...red, style: { bold: true } })).toBe(true);
  // 色带：两档以上、十档以内；非色带的规则不带色带
  const scale: StyleRule = {
    field: "load",
    op: "scale",
    value: "",
    style: {},
    scale: { min: 0, max: 100, colors: ["#000000", "#ffffff"], target: "fill" },
  };
  expect(ruleValid(scale)).toBe(true);
  expect(ruleValid({ ...scale, scale: { ...scale.scale!, colors: ["#000000"] } })).toBe(false);
  expect(ruleValid({ ...scale, scale: { ...scale.scale!, colors: ["black", "#ffffff"] } })).toBe(
    false,
  );
  expect(
    ruleValid({ ...scale, scale: { ...scale.scale!, colors: Array(11).fill("#000000") } }),
  ).toBe(false);
  expect(ruleValid({ ...scale, scale: undefined })).toBe(false);
  expect(ruleValid({ ...red, scale: scale.scale })).toBe(false);
});

it("bounds the list and notices unchanged rules", () => {
  const many = Array.from({ length: MAX_RULES + 1 }, (_, i) => ({ ...red, field: `f${i}` }));
  expect(rulesValid(many)).toBe(false);
  expect(rulesValid(many.slice(0, MAX_RULES))).toBe(true);
  expect(sameRules(undefined, [])).toBe(true);
  expect(sameRules([red], [structuredClone(red)])).toBe(true);
  expect(sameRules([red], [{ ...red, value: "doing" }])).toBe(false);
});

it("switching operators drops the fields the operator does not use", () => {
  const toScale = withOperator({ ...red, style: { line: "#123456" } }, "scale");
  expect(toScale.style).toEqual({});
  expect(toScale.value).toBe("");
  expect(toScale.scale?.target).toBe("fill");
  const back = withOperator(toScale, "contains");
  expect(back).not.toHaveProperty("scale");
  expect(back.op).toBe("contains");
});

it("collects property names across the page in first-seen order", () => {
  const item = (id: string, names: string[]): RenderItem =>
    ({
      id,
      properties: names.map((name) => ({
        name,
        kind: "text",
        value: "",
        prompt: "",
        choices: [],
        format: "decimal",
        decimals: 0,
        grouping: false,
        unit: "",
      })),
    }) as unknown as RenderItem;
  expect(
    ruleNames([
      item("a", ["state", "load"]),
      item("b", ["State", "note"]),
      { id: "c" } as RenderItem,
    ]),
  ).toEqual(["state", "load", "State", "note"]);
  expect(ruleNames([])).toEqual([]);
});

it("lists what a rule touches", () => {
  expect(touched(red)).toEqual(["fill"]);
  expect(touched({ ...red, style: { line: "#111111", bold: false } })).toEqual(["line", "bold"]);
  expect(
    touched({
      ...newRule("load"),
      op: "scale",
      scale: { min: 0, max: 1, colors: ["#000000", "#ffffff"], target: "text" },
    }),
  ).toEqual(["text"]);
});
