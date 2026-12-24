import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { Axis } from "@/lib/types/bindings/SnapAxis";
import type { RulerUnit } from "@/lib/rulerUnits";
import { rulerLabel, toRulerUnit } from "./layout";
import { guideDrop, guideLimit, guidePosition } from "./rulerGuide";

export function GuideDialog({
  page,
  unit,
  close,
  apply,
}: {
  page: PageSummary;
  unit: RulerUnit;
  close: () => void;
  apply: (action: PageAction) => void;
}) {
  const { t } = useTranslation();
  const guides = page.ruler_guides ?? [];
  const [index, select] = useState(-1);
  const [axis, setAxis] = useState<Axis>("y");
  const [value, setValue] = useState("");
  const guide = guides[index];
  const scale = page.setup?.scale ?? 1;
  const display = (at: number) => rulerLabel(toRulerUnit(at * scale, unit));
  const direction = (a: Axis) => t(a === "x" ? "ruler.vertical" : "ruler.horizontal");
  const max = display(guideLimit(page, axis));
  const target = guidePosition(page, axis, value, unit, scale);
  const duplicate =
    target !== null &&
    guides.some(
      (line, i) => i !== index && line.axis === axis && Math.abs(line.at - target) < 1e-7,
    );
  const action =
    target === null || duplicate || (guide && display(guide.at) === value)
      ? null
      : guideDrop(page, axis, guide?.at ?? null, target, false);
  const control =
    "min-w-0 rounded-md border border-border bg-background px-2 py-1.5 text-foreground focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <Modal
      title={t("ruler.manage")}
      onClose={close}
      className="w-selection-dialog max-w-full max-h-full"
    >
      <form
        className="flex min-h-0 flex-col gap-4 overflow-auto p-5 text-menu"
        onSubmit={(e) => {
          e.preventDefault();
          if (action) apply(action);
        }}
      >
        <p className="text-sm text-muted-foreground">{t("ruler.hint")}</p>
        <select
          className={control}
          aria-label={t("ribbon.guides")}
          value={index}
          onChange={(e) => {
            const i = Number(e.target.value);
            select(i);
            const chosen = guides[i];
            if (chosen) setAxis(chosen.axis);
            setValue(chosen ? display(chosen.at) : "");
          }}
        >
          <option value={-1}>{t("ruler.newGuide")}</option>
          {guides.map((line, i) => (
            <option key={i} value={i}>
              {direction(line.axis)} · {display(line.at)} {unit}
            </option>
          ))}
        </select>
        <fieldset
          disabled={!!guide}
          className="flex flex-wrap gap-4 disabled:text-muted-foreground"
        >
          {(["y", "x"] as const).map((a) => (
            <label key={a} className="flex items-center gap-2">
              <input
                type="radio"
                name="guide-axis"
                checked={axis === a}
                onChange={() => setAxis(a)}
                className="accent-primary"
              />
              {direction(a)}
            </label>
          ))}
        </fieldset>
        <label className="flex items-center gap-2">
          {t("ruler.position")}
          <input
            type="number"
            className={control + " flex-1"}
            aria-label={t("ruler.position")}
            min={0}
            max={max}
            step="any"
            required
            placeholder={"0 – " + max}
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
          {unit}
        </label>
        {duplicate && (
          <p role="alert" className="text-sm text-destructive">
            {t("ruler.duplicate")}
          </p>
        )}
        <div className="flex justify-end gap-2">
          {guide && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              className="mr-auto"
              onClick={() => {
                const deletion = guideDrop(page, guide.axis, guide.at, guide.at, true);
                if (deletion) apply(deletion);
              }}
            >
              {t("common.delete")}
            </Button>
          )}
          <Button type="button" variant="secondary" size="sm" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={!action}>
            {t("common.confirm")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
