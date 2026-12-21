import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NumberField } from "@/components/ui/NumberField";
import { ChevronDown, ArrowLeft, RotateCcw, Search } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import {
  labelPositions,
  legendPositions,
  chartData,
  isSingle,
  kinds,
  sampleChart,
  type ChartSpec,
  type ChartKind,
} from "@/lib/chartSpec";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import { cn } from "@/lib/utils";

const field =
  "h-8 w-full rounded-md border border-input bg-background px-2 outline-none focus:border-primary";
const tool =
  "inline-flex items-center justify-center gap-1 rounded-md border border-border px-2 py-1 hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:text-primary disabled:text-disabled";
function Preview({ spec, ready }: { spec: ChartSpec; ready?: (img: PickedImage) => void }) {
  const { t } = useTranslation();
  const [result, set] = useState<{ spec: ChartSpec; image?: PickedImage }>();
  const valid = !!chartData(spec);
  useEffect(() => {
    if (!valid) return;
    let active = true;
    const timer = setTimeout(
      () => {
        void import("./renderChart")
          .then(({ renderChart }) => {
            if (!active) return;
            const image = renderChart(spec, (index) => t("chartEdit.name", { index }));
            set({ spec, image });
            ready?.(image);
          })
          .catch(() => {
            if (active) set({ spec });
          });
      },
      ready ? 100 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [spec, t, valid, ready]);
  if (!valid)
    return (
      <p role="alert" className="p-5 text-destructive">
        {t("chartEdit.invalid")}
      </p>
    );
  if (result?.spec !== spec) return <p role="status">{t("rail.loading")}</p>;
  return result.image ? (
    <img
      src={result.image.data_url}
      draggable={false}
      alt={ready ? t("insertMenu.preview") : ""}
      className="max-h-full w-full object-contain"
    />
  ) : (
    <p role="alert">{t("insertMenu.failed")}</p>
  );
}
const samples = kinds.map(sampleChart);
export function EChartForm({
  initial,
  editing = !!initial,
  close,
  save,
}: {
  initial?: ChartSpec;
  editing?: boolean;
  close: () => void;
  save: (image: PickedImage) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [spec, choose] = useState(initial);
  const [query, search] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const [image, setImage] = useState<PickedImage>();
  const reset = useRef(initial);
  const input = useRef<HTMLInputElement>(null);
  const label = (kind: ChartKind) =>
    kind === "bar" || kind === "line"
      ? t(`rail.${kind}`)
      : kind === "pie" || kind === "ring" || kind === "area"
        ? t(`insertMenu.${kind}`)
        : t(`chartEdit.${kind}`);
  const shown = samples.filter((s) =>
    (label(s.kind) + " " + s.kind).toLowerCase().includes(query.trim().toLowerCase()),
  );
  function select(next?: ChartSpec) {
    setImage(undefined);
    choose(next ? { ...next } : undefined);
    fail(false);
  }
  function update(patch: Partial<ChartSpec>) {
    if (spec) select({ ...spec, ...patch });
  }
  function change(kind: ChartKind) {
    update({ kind, stacked: kind === "stacked" });
  }
  function open(next: ChartSpec) {
    reset.current = initial ?? next;
    select(next);
  }
  async function submit() {
    if (!image || busy) return;
    setBusy(true);
    try {
      await save(image);
      close();
    } catch {
      fail(true);
      setBusy(false);
    }
  }
  const series = spec?.data.trim().split(/[\r\n]+/).length ?? 1;
  return (
    <Modal
      title={t("insertMenu.echarts")}
      onClose={() => {
        if (!busy) close();
      }}
      className="h-chart-height w-chart-editor max-h-full max-w-full overflow-hidden text-menu"
    >
      {!spec ? (
        <div className="flex min-h-0 flex-1 flex-col gap-4 p-5">
          <form
            className="mx-auto flex w-sheet-input max-w-full gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (shown.length === 1) open(shown[0]);
              else input.current?.focus();
            }}
          >
            <input
              ref={input}
              className={field}
              type="search"
              value={query}
              onChange={(e) => search(e.target.value)}
              placeholder={t("chartEdit.search")}
              aria-label={t("chartEdit.search")}
            />
            <Button type="submit" size="sm">
              <Search size={14} />
              {t("chartEdit.find")}
            </Button>
          </form>
          <div className="grid grid-cols-2 gap-3 overflow-auto p-1 sm:grid-cols-3 lg:grid-cols-4">
            {shown.map((sample) => (
              <button
                key={sample.kind}
                type="button"
                className="flex flex-col items-center gap-2 rounded-md border p-2 hover:border-primary hover:bg-accent"
                onClick={() => open(sample)}
              >
                <div className="flex h-24 w-full items-center justify-center">
                  <Preview spec={sample} />
                </div>
                {label(sample.kind)}
              </button>
            ))}
          </div>
          {!shown.length && (
            <p className="text-center text-muted-foreground">{t("chartEdit.empty")}</p>
          )}
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2 border-b px-4 py-2">
            <button type="button" className={tool} onClick={() => select()}>
              <ArrowLeft size={15} />
              {t("chartEdit.home")}
            </button>
            <DisplaySettings spec={spec} update={update} />
            <button type="button" className={tool} onClick={() => change("line")}>
              {t("chartEdit.line")}
            </button>
            <button type="button" className={tool} onClick={() => change("bar")}>
              {t("chartEdit.bar")}
            </button>
            <button
              type="button"
              className={tool}
              disabled={isSingle(spec.kind) || ["scatter", "radar", "bubble"].includes(spec.kind)}
              aria-pressed={spec.stacked}
              onClick={() =>
                update({
                  stacked: !spec.stacked,
                  kind: spec.kind === "stacked" ? "bar" : spec.kind,
                })
              }
            >
              {t("chartEdit.stack")}
            </button>
            <button
              type="button"
              className={cn(tool, "ml-auto")}
              onClick={() => select(reset.current)}
            >
              <RotateCcw size={14} />
              {t("chartEdit.reset")}
            </button>
          </div>
          <div className="flex min-h-0 flex-1 max-sm:flex-col">
            <div className="flex min-w-0 flex-1 items-center justify-center p-4">
              <Preview spec={spec} ready={setImage} />
            </div>
            <fieldset
              disabled={busy}
              className="flex w-chart-controls max-sm:w-full max-sm:flex-1 min-w-0 flex-col gap-3 overflow-auto border-l p-4"
            >
              <h3 className="font-medium">{t("chartEdit.edit")}</h3>
              <select
                className={cn(field, "shrink-0")}
                value={spec.kind}
                aria-label={t("chartEdit.type")}
                onChange={(e) => change(e.target.value as ChartKind)}
              >
                {kinds.map((k) => (
                  <option key={k} value={k}>
                    {label(k)}
                  </option>
                ))}
              </select>
              <label>
                {t("insertMenu.values")}
                <textarea
                  className="mt-1 w-full rounded-md border border-input p-2"
                  rows={3}
                  value={spec.data}
                  maxLength={12000}
                  onChange={(e) => update({ data: e.target.value })}
                />
              </label>
              <p className="text-xs text-muted-foreground">
                {t("chartEdit.hint")} {spec.kind === "bubble" && t("chartEdit.sizeHint")}
              </p>
              <label>
                {t("chartEdit.categories")}
                <input
                  className={field}
                  value={spec.categories}
                  maxLength={1024}
                  onChange={(e) => update({ categories: e.target.value })}
                />
              </label>
              <label>
                {t("chartEdit.names")}
                <input
                  className={field}
                  value={spec.names}
                  maxLength={512}
                  onChange={(e) => update({ names: e.target.value })}
                />
              </label>
              <div className="flex flex-wrap gap-1">
                {spec.colors.slice(0, isSingle(spec.kind) ? 8 : series).map((color, i) => (
                  <input
                    type="color"
                    className="h-6 w-6 cursor-pointer"
                    key={i}
                    value={color}
                    aria-label={t("chartEdit.color") + " " + (i + 1)}
                    onChange={(e) =>
                      update({ colors: spec.colors.map((v, j) => (j === i ? e.target.value : v)) })
                    }
                  />
                ))}
              </div>
            </fieldset>
          </div>
          <div className="flex items-center justify-end gap-3 border-t p-3">
            {failed && (
              <p role="alert" className="text-destructive">
                {t("insertMenu.failed")}
              </p>
            )}
            <Button disabled={!image || busy} onClick={() => void submit()}>
              {t(editing ? "chartEdit.update" : "chartEdit.apply")}
            </Button>
          </div>
        </>
      )}
    </Modal>
  );
}

function DisplaySettings({
  spec,
  update,
}: {
  spec: ChartSpec;
  update: (patch: Partial<ChartSpec>) => void;
}) {
  const { t } = useTranslation();
  const [open, toggle] = useState<"labels" | "legend" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector("select")?.focus();
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) toggle(null);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        root.current?.querySelector<HTMLElement>("[aria-expanded=true]")?.focus();
        toggle(null);
      }
    }
    window.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [open]);
  return (
    <div ref={root} className="relative flex gap-1">
      {(["labels", "legend"] as const).map((k) => {
        const label = t(`chartEdit.${k}`);
        return (
          <button
            key={k}
            type="button"
            aria-expanded={open === k}
            className={cn(tool, open === k && "bg-menu-hover")}
            onClick={() => toggle(open === k ? null : k)}
          >
            {label}
            <ChevronDown size={12} />
          </button>
        );
      })}
      {open && (
        <div
          role="group"
          aria-label={t(`chartEdit.${open}`)}
          className="absolute left-0 top-full z-10 mt-1 flex w-56 flex-col gap-3 rounded-md border bg-background p-3 shadow-md"
        >
          <label className="flex items-center gap-2 whitespace-nowrap">
            {t(open === "labels" ? "chartPosition.labelPosition" : "chartPosition.legendPosition")}
            <select
              className={field}
              value={spec[open]}
              onChange={(e) => update({ [open]: e.target.value })}
            >
              {(open === "labels" ? labelPositions : legendPositions).map((pos) => (
                <option key={pos} value={pos}>
                  {t(`chartPosition.${pos}`)}
                </option>
              ))}
            </select>
          </label>
          {open === "labels" && (
            <>
              <NumberField
                label={t("chartPosition.angle")}
                precision={0}
                min={-90}
                max={90}
                suffix="°"
                disabled={spec.labels === "hidden"}
                value={spec.angle}
                onCommit={(angle) => update({ angle })}
              />
              <NumberField
                label={t("chartPosition.distance")}
                precision={0}
                min={0}
                max={20}
                disabled={spec.labels === "hidden"}
                value={spec.distance}
                onCommit={(distance) => update({ distance })}
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}
