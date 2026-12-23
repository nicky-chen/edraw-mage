import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import documentColors from "@/lib/documentColors.json";
import type { DataRule } from "@/lib/types/bindings/DataRule";
import type { DataCompare } from "@/lib/types/bindings/DataCompare";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ruleFields } from "@/lib/shapeData";

const comparisons: DataCompare[] = ["equals", "contains", "at_least", "below"];
const control = "h-8 w-full min-w-0 rounded-md border border-border bg-background px-2";

export function DataRuleDialog({
  options,
  apply,
  close,
}: {
  options: ReturnType<typeof ruleFields>;
  apply: (action: ArrangeAction) => Promise<SceneDto | null>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const d = (key: string) => t(`shapeData.${key}`);
  const { names, current, hasRule, count } = options;
  const [field, setField] = useState(
    current && names.includes(current.field) ? current.field : (names[0] ?? ""),
  );
  const [compare, setCompare] = useState<DataCompare>(current?.compare ?? "equals");
  const [value, setValue] = useState(current?.value ?? "");
  const [color, setColor] = useState(current?.color ?? documentColors.smartShape.even);
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState(false);
  const numeric = compare === "at_least" || compare === "below";
  const valid = field && value.trim() && (!numeric || Number.isFinite(Number(value)));
  const submit = async (rule: DataRule | null) => {
    if (busy) return;
    setBusy(true);
    try {
      if (await apply({ kind: "set_data_rule", rule })) close();
      else fail(true);
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={d("rule")}
      onClose={() => {
        if (!busy) close();
      }}
      className="w-statistics-width max-h-full max-w-full"
    >
      <form
        className="min-h-0 overflow-auto p-4 text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) void submit({ field, compare, value, color });
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <p className="text-muted-foreground">{t("shapeData.ruleHint", { n: count })}</p>
          {count > 1 && hasRule && <p>{d("overwrite")}</p>}
          {names.length ? (
            <>
              <div className="grid grid-cols-2 gap-2">
                <label>
                  {d("name")}
                  <select
                    className={control}
                    value={field}
                    onChange={(e) => setField(e.target.value)}
                  >
                    {names.map((name) => (
                      <option key={name}>{name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  {d("compare")}
                  <select
                    className={control}
                    value={compare}
                    onChange={(e) => setCompare(e.target.value as DataCompare)}
                  >
                    {comparisons.map((op) => (
                      <option key={op} value={op}>
                        {d(op)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="flex gap-2">
                <label className="min-w-0 flex-1">
                  {d("value")}
                  <input
                    className={control}
                    maxLength={4096}
                    required
                    type={numeric ? "number" : "text"}
                    step="any"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <label className="w-20">
                  {d("color")}
                  <input
                    className={control}
                    type="color"
                    value={color}
                    onChange={(e) => setColor(e.target.value)}
                  />
                </label>
              </div>
            </>
          ) : (
            <p>{d("needFields")}</p>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {d("invalid")}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            {hasRule && (
              <Button
                className="mr-auto"
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void submit(null)}
              >
                {d("removeRule")}
              </Button>
            )}
            <Button type="button" size="sm" variant="outline" onClick={close}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" size="sm" disabled={!valid}>
              {t("common.apply")}
            </Button>
          </div>
        </fieldset>
      </form>
    </Modal>
  );
}
