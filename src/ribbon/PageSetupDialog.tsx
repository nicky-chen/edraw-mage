import { useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { PAGE_SIZE_LIMITS } from "@/lib/pageSizes";
import { RULER_UNITS, UNIT_PT, type RulerUnit } from "@/lib/rulerUnits";
import {
  JUMP_STYLES,
  SHEET_FORMATS,
  SHEET_SCALES,
  formatLabel,
  sheetFor,
} from "@/lib/sheetFormats";
import type { JumpRule } from "@/lib/types/bindings/JumpRule";
import type { LineJumpStyle } from "@/lib/types/bindings/LineJumpStyle";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import { cn } from "@/lib/utils";
import { SheetCombo } from "./SheetCombo";

const rules: readonly (JumpRule | "none")[] = [
  "none",
  "horizontal",
  "vertical",
  "later",
  "earlier",
];
function dimensions(width: number, height: number, unit: RulerUnit) {
  return [Math.min(width, height), Math.max(width, height)].map((n) =>
    String(Number((n / UNIT_PT[unit]).toFixed(4))),
  );
}
function Radio({
  group,
  checked,
  choose,
  label,
}: {
  group: string;
  checked: boolean;
  choose: () => void;
  label: string;
}) {
  return (
    <label className="flex h-5 items-center gap-2 whitespace-nowrap">
      <input
        className="h-3.5 w-3.5 appearance-none rounded-full border border-border checked:border-4 checked:border-primary"
        type="radio"
        name={group}
        checked={checked}
        onChange={choose}
      />
      {label}
    </label>
  );
}

export function PageSetupDialog({
  current,
  onApply,
  onClose,
}: {
  current: PageSummary;
  onApply: (action: PageAction) => void;
  onClose: () => void;
}) {
  const { t, i18n } = useTranslation();
  const punctuation = i18n.language.startsWith("zh") ? "：" : "";
  const s = (key: string) => t(`sheet.${key}`);
  const title = t("ribbon.groups.pageSetup");
  const initial = sheetFor(current.width, current.height, current.setup?.paper);
  const [jumps, setJumps] = useState(false);
  const [auto, setAuto] = useState(current.auto_expand);
  const [custom, setCustom] = useState(!initial);
  const [paper, setPaper] = useState(initial ?? SHEET_FORMATS.find((p) => p.id === "A4")!);
  const [landscape, setLandscape] = useState(current.width > current.height);
  const [unit, setUnit] = useState<RulerUnit>("mm");
  const [values, setValues] = useState(() =>
    dimensions(initial?.width ?? current.width, initial?.height ?? current.height, "mm"),
  );
  const [edited, setEdited] = useState(false);
  const [scale, setScale] = useState(current.setup?.scale ?? 1);
  const [all, setAll] = useState(false);
  const [rule, setRule] = useState<JumpRule | "none">(
    current.line_jump ? (current.setup?.rule ?? "later") : "none",
  );
  const [style, setStyle] = useState<LineJumpStyle>(current.line_jump ?? "arc");
  const [a, b] = values.map((v) => Number(v) * UNIT_PT[unit]);
  const valid = (n: number) =>
    Number.isFinite(n) && n >= PAGE_SIZE_LIMITS.min && n <= PAGE_SIZE_LIMITS.max;
  const canSave = !custom || (valid(a!) && valid(b!));
  const save = () => {
    if (!canSave) return;
    const unchanged = custom ? !edited && !initial : paper.id === initial?.id;
    const x = unchanged ? current.width : custom ? a! : paper.width;
    const y = unchanged ? current.height : custom ? b! : paper.height;
    const width = landscape ? Math.max(x, y) : Math.min(x, y);
    const height = landscape ? Math.min(x, y) : Math.max(x, y);
    const line_jump = rule === "none" ? null : style;
    const setup = {
      rule: rule === "none" ? (current.setup?.rule ?? "later") : rule,
      scale,
      paper: custom ? null : paper.id,
    };
    if (
      all ||
      width !== current.width ||
      height !== current.height ||
      auto !== current.auto_expand ||
      line_jump !== (current.line_jump ?? null) ||
      scale !== (current.setup?.scale ?? 1) ||
      setup.rule !== (current.setup?.rule ?? "later") ||
      setup.paper !== (initial?.id ?? null)
    ) {
      onApply({ kind: "setup", width, height, auto_expand: auto, line_jump, setup, all });
    }
    onClose();
  };
  const tabs = [t("ribbon.pageSize"), t("ribbon.jumper")];
  const shown = custom ? values : dimensions(paper.width, paper.height, unit);
  return createPortal(
    <Modal
      title={title}
      centeredTitle
      onClose={onClose}
      className="h-sheet-height w-sheet-dialog max-h-full max-w-full rounded-lg text-menu"
    >
      <div
        className="-mt-2 flex min-h-0 flex-1 flex-col px-6 pb-6"
        onKeyDown={(e) => {
          if (
            e.key === "Enter" &&
            e.target instanceof HTMLInputElement &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            save();
          }
        }}
      >
        <div
          role="tablist"
          aria-label={title}
          className="flex h-7 shrink-0 divide-x divide-border overflow-hidden rounded-md border border-border"
        >
          {tabs.map((tab, i) => (
            <button
              type="button"
              key={tab}
              role="tab"
              aria-selected={Number(jumps) === i}
              tabIndex={Number(jumps) === i ? 0 : -1}
              onClick={() => setJumps(i === 1)}
              onKeyDown={(e) => {
                if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                  e.preventDefault();
                  setJumps(i === 0);
                  (e.currentTarget.parentElement?.children[1 - i] as HTMLElement)?.focus();
                }
              }}
              className={cn(
                "flex-1 bg-muted hover:bg-secondary",
                Number(jumps) === i && "bg-background font-semibold",
              )}
            >
              {tab}
            </button>
          ))}
        </div>
        <div
          role="tabpanel"
          aria-label={tabs[Number(jumps)]}
          className="min-h-0 flex-1 overflow-auto"
        >
          {jumps ? (
            <div className="space-y-5 pt-4">
              <div className="flex items-center justify-between">
                <span>{s("logic")}</span>
                <SheetCombo
                  className="w-sheet-jump"
                  name={s("logic")}
                  value={rule}
                  onPick={setRule}
                  options={rules.map((id) => ({
                    id,
                    label: id === "none" ? t("ribbon.lineJump.none") : s(id),
                  }))}
                />
              </div>
              <div className="flex items-center justify-between">
                <span>{s("style")}</span>
                <SheetCombo
                  className="w-sheet-jump"
                  name={s("style")}
                  value={style}
                  disabled={rule === "none"}
                  onPick={setStyle}
                  options={JUMP_STYLES.map((id) => ({
                    id,
                    label: id === "arc" || id === "gap" ? s(id) : t(`ribbon.lineJump.${id}`),
                  }))}
                />
              </div>
            </div>
          ) : (
            <div className="pt-3.5 leading-4">
              <label className="flex h-5 items-center gap-2">
                <input
                  type="checkbox"
                  className="h-3.5 w-3.5 accent-primary"
                  checked={auto}
                  onChange={(e) => setAuto(e.target.checked)}
                />
                {s("auto")}
              </label>
              <div className="mt-6">
                <Radio
                  group="paper"
                  checked={!custom}
                  choose={() => setCustom(false)}
                  label={s("preset")}
                />
              </div>
              <SheetCombo
                className="ml-6 mt-4"
                name={s("preset")}
                value={paper.id}
                disabled={custom}
                options={SHEET_FORMATS.map((p) => ({ id: p.id, label: formatLabel(t, p) }))}
                onPick={(id) => {
                  const next = SHEET_FORMATS.find((p) => p.id === id)!;
                  setPaper(next);
                  if (next.unit === "px") setLandscape(next.x > next.y);
                }}
              />
              <div className="mt-6">
                <Radio
                  group="paper"
                  checked={custom}
                  choose={() => {
                    setCustom(true);
                    if (!edited && initial) {
                      setValues(dimensions(paper.width, paper.height, unit));
                    }
                  }}
                  label={s("custom")}
                />
              </div>
              <div
                className={cn(
                  "ml-6 mt-4 flex items-center pt-0.5",
                  !custom && "text-muted-foreground",
                )}
              >
                <span className="w-11 shrink-0">
                  {t("ribbon.unit")}
                  {punctuation}
                </span>
                <SheetCombo
                  className="w-sheet-value"
                  name={t("ribbon.unit")}
                  value={unit}
                  disabled={!custom || !canSave}
                  options={RULER_UNITS.map((id) => ({ id, label: t(`ruler.unit.${id}`) }))}
                  onPick={(next) => {
                    setValues(
                      values.map((v) =>
                        String(Number(((Number(v) * UNIT_PT[unit]) / UNIT_PT[next]).toFixed(6))),
                      ),
                    );
                    setUnit(next);
                  }}
                />
              </div>
              <div
                className={cn("ml-6 mt-4 flex items-center", !custom && "text-muted-foreground")}
              >
                <span className="w-11 shrink-0">
                  {s("size")}
                  {punctuation}
                </span>
                {shown.map((v, i) => (
                  <div key={i} className="flex min-w-0 items-center">
                    {i === 1 && <span className="w-7 shrink-0 text-center">x</span>}
                    <input
                      type="number"
                      step="any"
                      aria-label={t(i === 0 ? "common.width" : "common.height")}
                      value={v}
                      disabled={!custom}
                      aria-invalid={custom && !valid(Number(v) * UNIT_PT[unit])}
                      onChange={(e) => {
                        setValues(
                          values.map((prev, index) => (i === index ? e.target.value : prev)),
                        );
                        setEdited(true);
                      }}
                      className="h-6 w-sheet-value min-w-0 rounded-md border border-border bg-background px-2 focus:border-primary focus:outline-none disabled:bg-muted disabled:text-tertiary aria-invalid:border-destructive"
                    />
                  </div>
                ))}
              </div>
              <div className="mt-6 pt-0.5">{s("direction")}</div>
              <div className="ml-6 mt-4 grid grid-cols-2 pr-24">
                <Radio
                  group="orientation"
                  checked={!landscape}
                  choose={() => setLandscape(false)}
                  label={t("ribbon.menu.orientationPortrait")}
                />
                <Radio
                  group="orientation"
                  checked={landscape}
                  choose={() => setLandscape(true)}
                  label={t("ribbon.menu.orientationLandscape")}
                />
              </div>
              <div className="mt-6 pt-0.5">{s("scale")}</div>
              <SheetCombo
                className="ml-6 mt-4 w-sheet-scale"
                name={s("scale")}
                value={String(scale)}
                onPick={(id) => setScale(Number(id))}
                options={Array.from(new Set([...SHEET_SCALES, scale])).map((n) => ({
                  id: String(n),
                  label: "1 : " + n,
                }))}
              />
              <div className="mt-6 pt-0.5">{s("scope")}</div>
              <div className="ml-6 mt-4 grid grid-cols-2 pr-24">
                <Radio
                  group="scope"
                  checked={!all}
                  choose={() => setAll(false)}
                  label={s("current")}
                />
                <Radio group="scope" checked={all} choose={() => setAll(true)} label={s("all")} />
              </div>
            </div>
          )}
        </div>
        <div className="flex shrink-0 justify-end gap-4 pt-2">
          <Button
            className="w-selection-action text-foreground"
            variant="secondary"
            size="sm"
            onClick={onClose}
          >
            {t("common.cancel")}
          </Button>
          <Button className="w-selection-action" size="sm" disabled={!canSave} onClick={save}>
            {t("common.confirm")}
          </Button>
        </div>
      </div>
    </Modal>,
    document.body,
  );
}
