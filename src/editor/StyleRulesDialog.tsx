import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import documentColors from "@/lib/documentColors.json";
import {
  MAX_RULES,
  MAX_SCALE_COLORS,
  NO_VALUE,
  OPERATORS,
  ORDERED,
  newRule,
  ruleNames,
  rulesValid,
  sameRules,
  touched,
  withOperator,
} from "@/lib/styleRules";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { ColorScale } from "@/lib/types/bindings/ColorScale";
import type { RuleOperator } from "@/lib/types/bindings/RuleOperator";
import type { RuleStyle } from "@/lib/types/bindings/RuleStyle";
import type { RuleTarget } from "@/lib/types/bindings/RuleTarget";
import type { StyleRule } from "@/lib/types/bindings/StyleRule";

const control = "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2";
const swatch = "h-8 w-10 min-w-0 rounded-md border border-border bg-background p-0";
const DEFAULT_COLOR: string = documentColors.smartShape.even;
const TARGETS: RuleTarget[] = ["fill", "line", "text"];

/**
 * 页面的样式规则：按图形属性的值在显示时叠加样式。规则在对话框里改，点「应用」整份经 `page`
 * 命令写回页面（一步撤销）；排在前面的规则优先，图形自己的条件填色盖在规则之上。
 */
export function StyleRulesDialog({
  page,
  items,
  apply,
  close,
}: {
  page: PageSummary;
  /** 当前页的渲染项：属性名的下拉从这里取。 */
  items: RenderItem[];
  /** 发 `set_style_rules`；成功返回 true。 */
  apply: (rules: StyleRule[]) => Promise<boolean>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const d = (key: string) => t(`shapeData.${key}`);
  const current = page.style_rules ?? [];
  const names = ruleNames(items);
  const [rules, setRules] = useState<StyleRule[]>(() => structuredClone(current));
  // 正在编辑的规则；-1 是没选
  const [at, setAt] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const draft = at < 0 ? undefined : rules[at];
  const scale = draft?.scale;
  const valid = rulesValid(rules);
  const unchanged = sameRules(current, rules);
  const aspect = (key: RuleTarget) =>
    key === "fill" ? d("ruleFill") : key === "line" ? d("ruleLine") : d("ruleText");
  const patchRule = (next: StyleRule) => setRules(rules.map((rule, i) => (i === at ? next : rule)));
  const patch = (next: Partial<StyleRule>) => draft && patchRule({ ...draft, ...next });
  const patchStyle = (next: Partial<RuleStyle>) =>
    patch({ style: { ...draft?.style, ...next } });
  const patchScale = (next: Partial<ColorScale>) =>
    scale && patch({ scale: { ...scale, ...next } });
  const changeOperator = (op: RuleOperator) => draft && patchRule(withOperator(draft, op));
  const add = () => {
    setRules([...rules, newRule(names[0] ?? "")]);
    setAt(rules.length);
  };
  const move = (to: number) => {
    const next = rules.slice();
    next.splice(to, 0, ...next.splice(at, 1));
    setRules(next);
    setAt(to);
  };
  const remove = () => {
    setRules(rules.filter((_, i) => i !== at));
    setAt(-1);
  };
  const summary = (rule: StyleRule) => {
    const head = NO_VALUE.includes(rule.op)
      ? `${rule.field} ${d(rule.op)}`
      : `${rule.field} ${d(rule.op)} ${rule.value}`;
    const parts = touched(rule).map((key) => (key === "bold" ? d("ruleBold") : aspect(key as RuleTarget)));
    return parts.length ? `${head} → ${parts.join("、")}` : head;
  };
  const submit = async () => {
    if (busy || !valid || unchanged) return;
    setBusy(true);
    try {
      if (await apply(rules)) close();
      else fail(true);
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  };
  const aspectEditor = (key: "fill" | "line" | "text") =>
    draft && (
      <label className="flex min-w-0 items-center gap-2">
        <input
          type="checkbox"
          checked={draft.style[key] !== undefined}
          onChange={(e) =>
            patchStyle(e.target.checked ? { [key]: DEFAULT_COLOR } : { [key]: undefined })
          }
        />
        {aspect(key)}
        {draft.style[key] !== undefined && (
          <input
            type="color"
            className={swatch}
            aria-label={aspect(key)}
            value={draft.style[key]}
            onChange={(e) => patchStyle({ [key]: e.target.value })}
          />
        )}
      </label>
    );
  return (
    <Modal
      title={d("styleRules")}
      onClose={() => {
        if (!busy) close();
      }}
      className="w-statistics-width max-h-full max-w-full"
    >
      <form
        className="min-h-0 overflow-auto p-4 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <p className="text-muted-foreground">{d("rulesHint")}</p>
          <ol data-style-rules className="space-y-1">
            {rules.map((rule, i) => (
              <li
                key={i}
                className="flex items-center gap-1 rounded-md border border-border px-2 py-1 aria-pressed:border-primary"
                aria-pressed={i === at}
              >
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left"
                  onClick={() => setAt(i)}
                >
                  {summary(rule)}
                </button>
                {i === at && (
                  <>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={d("up")}
                      title={d("up")}
                      disabled={i === 0}
                      onClick={() => move(i - 1)}
                    >
                      <ArrowUp size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={d("down")}
                      title={d("down")}
                      disabled={i === rules.length - 1}
                      onClick={() => move(i + 1)}
                    >
                      <ArrowDown size={14} />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label={t("common.delete")}
                      title={t("common.delete")}
                      onClick={remove}
                    >
                      <Trash2 size={14} />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ol>
          {rules.length === 0 && <p>{d("noRules")}</p>}
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={rules.length >= MAX_RULES}
            onClick={add}
          >
            {d("addRule")}
          </Button>
          {draft && (
            <div className="space-y-3 border-t border-border pt-3">
              <div className="grid grid-cols-2 gap-2">
                <label>
                  {d("name")}
                  <input
                    className={control}
                    list="style-rule-names"
                    value={draft.field}
                    onChange={(e) => patch({ field: e.target.value })}
                  />
                </label>
                <label>
                  {d("compare")}
                  <select
                    className={control}
                    value={draft.op}
                    onChange={(e) => changeOperator(e.target.value as RuleOperator)}
                  >
                    {OPERATORS.map((op) => (
                      <option key={op} value={op}>
                        {d(op)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <datalist id="style-rule-names">
                {names.map((name) => (
                  <option key={name} value={name} />
                ))}
              </datalist>
              {!NO_VALUE.includes(draft.op) && (
                <label>
                  {d("value")}
                  <input
                    className={control}
                    maxLength={4096}
                    type={ORDERED.includes(draft.op) ? "number" : "text"}
                    step="any"
                    value={draft.value}
                    onChange={(e) => patch({ value: e.target.value })}
                  />
                </label>
              )}
              {draft.op === "scale" && scale ? (
                <>
                  <div className="grid grid-cols-2 gap-2">
                    <label>
                      {d("scaleMin")}
                      <input
                        className={control}
                        type="number"
                        step="any"
                        value={scale.min}
                        onChange={(e) => patchScale({ min: Number(e.target.value) })}
                      />
                    </label>
                    <label>
                      {d("scaleMax")}
                      <input
                        className={control}
                        type="number"
                        step="any"
                        value={scale.max}
                        onChange={(e) => patchScale({ max: Number(e.target.value) })}
                      />
                    </label>
                  </div>
                  <label>
                    {d("scaleTarget")}
                    <select
                      className={control}
                      value={scale.target}
                      onChange={(e) => patchScale({ target: e.target.value as RuleTarget })}
                    >
                      {TARGETS.map((target) => (
                        <option key={target} value={target}>
                          {aspect(target)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <div>
                    <p>{d("scaleColors")}</p>
                    <div className="flex flex-wrap items-center gap-1">
                      {scale.colors.map((color, i) => (
                        <input
                          key={i}
                          type="color"
                          className={swatch}
                          aria-label={`${d("scaleColors")} ${i + 1}`}
                          value={color}
                          onChange={(e) =>
                            patchScale({
                              colors: scale.colors.map((c, j) => (j === i ? e.target.value : c)),
                            })
                          }
                        />
                      ))}
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={scale.colors.length >= MAX_SCALE_COLORS}
                        onClick={() => patchScale({ colors: [...scale.colors, DEFAULT_COLOR] })}
                      >
                        +
                      </Button>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={scale.colors.length <= 2}
                        onClick={() => patchScale({ colors: scale.colors.slice(0, -1) })}
                      >
                        −
                      </Button>
                    </div>
                  </div>
                </>
              ) : (
                <>
                  <div className="grid grid-cols-3 gap-2">
                    {aspectEditor("fill")}
                    {aspectEditor("line")}
                    {aspectEditor("text")}
                  </div>
                  <label>
                    {d("ruleBold")}
                    <select
                      className={control}
                      value={draft.style.bold === undefined ? "" : String(draft.style.bold)}
                      onChange={(e) =>
                        patchStyle({
                          bold: e.target.value === "" ? undefined : e.target.value === "true",
                        })
                      }
                    >
                      <option value="">{d("keep")}</option>
                      <option value="true">{d("boldOn")}</option>
                      <option value="false">{d("boldOff")}</option>
                    </select>
                  </label>
                </>
              )}
            </div>
          )}
          {!valid && draft && (
            <p className="text-muted-foreground">{d("rulesInvalid")}</p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {d("rulesFailed")}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="outline" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={!valid || unchanged}>
              {t("common.apply")}
            </Button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
