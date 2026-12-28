// 页面级样式规则的界面逻辑：校验与引擎的 `engine::style_rules::StyleRule::valid` 一致（引擎仍是
// 最后的裁判，这里只为提前置灰「应用」）；列表行的摘要文案由对话框按语言拼。
import documentColors from "./documentColors.json";
import type { ColorScale } from "@/lib/types/bindings/ColorScale";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { RuleOperator } from "@/lib/types/bindings/RuleOperator";
import type { StyleRule } from "@/lib/types/bindings/StyleRule";

/** 一页至多这么多条规则；色带至多这么多档。 */
export const MAX_RULES = 100;
export const MAX_SCALE_COLORS = 10;

/** 下拉里算子的次序。 */
export const OPERATORS: RuleOperator[] = [
  "equals",
  "not_equals",
  "contains",
  "greater",
  "greater_equal",
  "less",
  "less_equal",
  "empty",
  "not_empty",
  "scale",
];

/** 不比较具体值的算子：没有「比较值」这一栏。 */
export const NO_VALUE: RuleOperator[] = ["empty", "not_empty", "scale"];

/** 大小比较：比较值必须是数。 */
export const ORDERED: RuleOperator[] = ["less", "less_equal", "greater", "greater_equal"];

const COLOR = /^#[0-9a-f]{6}$/i;

/** 新规则的起点：属性先填上，其余待定。 */
export function newRule(field: string): StyleRule {
  return { field, op: "equals", value: "", style: {} };
}

/** 与引擎的 `parse_number` 一致：十进制写法的有限数才是数。 */
export function numeric(text: string): number | null {
  const trimmed = text.trim();
  if (!/^[+-]?(\d+\.?\d*|\.\d+)(e[+-]?\d+)?$/i.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function validColor(color: string): boolean {
  return COLOR.test(color);
}

/** 换算子时把不相干的栏清掉：色带不带样式，其余不带色带。 */
export function withOperator(rule: StyleRule, op: RuleOperator): StyleRule {
  if (op === "scale")
    return { ...rule, op, value: "", style: {}, scale: rule.scale ?? blankScale() };
  const { scale: _scale, ...rest } = rule;
  return { ...rest, op, style: rule.style ?? {} };
}

/** 色带的起点：白到红，值越大越红。颜色是文档数据，取自色板。 */
function blankScale(): ColorScale {
  const [white, red] = [documentColors.palette[0], documentColors.palette[16]];
  return { min: 0, max: 100, colors: [white, red], target: "fill" };
}

/** 与引擎的合法性判定一致。 */
export function ruleValid(rule: StyleRule): boolean {
  const field = rule.field;
  if (!field.trim() || field.trim() !== field || field.length > 256 || /\p{Cc}/u.test(field))
    return false;
  if (rule.value.length > 4096) return false;
  if (rule.op === "scale") {
    const scale = rule.scale;
    if (!scale || !Number.isFinite(scale.max - scale.min)) return false;
    return (
      scale.colors.length >= 2 &&
      scale.colors.length <= MAX_SCALE_COLORS &&
      scale.colors.every(validColor)
    );
  }
  if (rule.scale) return false;
  const operand =
    rule.op === "contains"
      ? rule.value.trim().length > 0
      : ORDERED.includes(rule.op)
        ? numeric(rule.value) !== null
        : true;
  const style = rule.style ?? {};
  return (
    operand &&
    [style.fill, style.line, style.text].filter((color) => color !== undefined).length +
      (style.bold === undefined ? 0 : 1) >
      0 &&
    [style.fill, style.line, style.text].every((color) => color === undefined || validColor(color))
  );
}

export function rulesValid(rules: StyleRule[]): boolean {
  return rules.length <= MAX_RULES && rules.every(ruleValid);
}

/** 这一页的图形上出现过的属性名（去重，按首次出现的次序）：规则的下拉从这里取。 */
export function ruleNames(items: RenderItem[]): string[] {
  const names: string[] = [];
  for (const item of items)
    for (const field of item.properties ?? [])
      if (!names.includes(field.name)) names.push(field.name);
  return names;
}

/** 与页面上的规则相同就没有要应用的（「应用」置灰）。 */
export function sameRules(current: StyleRule[] | undefined, next: StyleRule[]): boolean {
  return JSON.stringify(current ?? []) === JSON.stringify(next);
}

/** 规则动了哪几个方面（列表摘要用）：`fill` / `line` / `text` / `bold`，色带是它的目标。 */
export function touched(rule: StyleRule): string[] {
  if (rule.op === "scale") return rule.scale ? [rule.scale.target] : [];
  const style = rule.style ?? {};
  return ["fill", "line", "text"]
    .filter((key) => style[key as "fill" | "line" | "text"] !== undefined)
    .concat(style.bold === undefined ? [] : ["bold"]);
}
