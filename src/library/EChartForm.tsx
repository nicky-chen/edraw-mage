import colors from "@/lib/documentColors.json";
import { importChartSheet } from "@/lib/chartGridDraft";
import { ChartGrid } from "./ChartGrid";
import { chartRenderer } from "@/library/chartRenderer";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { NumberField } from "@/components/ui/NumberField";
import { ChevronDown, ArrowLeft, RotateCcw, Search } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import {
  isRadar,
  chartSettings,
  type ChartSetting,
  supportsRightAxis,
  usesRightAxis,
  isSlice,
  sliceLabels,
  lineStyles,
  isHorizontal,
  isPercent,
  chartValue,
  chartSeriesLabels,
  joinChartNames,
  defaultDisplay,
  changeChartType,
  defaultSeries,
  symbols,
  orders,
  seriesTypes,
  labelPositions,
  legendPositions,
  chartLabelKey,
  chartData,
  chartSheet,
  isSingle,
  specialized,
  usesColorPair,
  chartDataHint,
  kinds,
  sampleChart,
  type ChartSpec,
  type ChartKind,
} from "@/lib/chartSpec";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import { WorksheetPicker } from "@/components/WorksheetPicker";
import { readTableFile, saveTableFile, type TableSource } from "@/lib/tableFiles";
import { chartNames } from "@/lib/parseCardRows";
import { cn } from "@/lib/utils";

const field =
  "h-8 w-full rounded-md border border-input bg-background px-2 outline-none focus:border-primary";
const tool =
  "inline-flex items-center justify-center gap-1 rounded-md border border-border px-2 py-1 hover:bg-menu-hover aria-pressed:bg-accent aria-pressed:text-primary disabled:text-disabled";
function Preview({ spec, ready }: { spec: ChartSpec; ready?: (img: PickedImage) => void }) {
  const { t } = useTranslation();
  const [result, set] = useState<{ spec: ChartSpec; image?: PickedImage }>();
  const data = chartData(spec);
  const valid = !!data;
  const [activeSeries, focusSeries] = useState<number>();
  const [highlighted, setHighlighted] = useState<{ spec: ChartSpec; index: number; src: string }>();
  useEffect(() => {
    if (!ready || !valid || activeSeries === undefined) return;
    let alive = true;
    const timer = window.setTimeout(() => {
      void chartRenderer()
        .then(({ renderChart }) => {
          if (!alive) return;
          const preview = renderChart(
            spec,
            (index) => t("chartEdit.name", { index }),
            activeSeries,
          );
          // 临时强调独立于 ready，绝不把淡化状态写入文档。
          setHighlighted({ spec, index: activeSeries, src: preview.data_url });
        })
        .catch(() => {
          if (alive) setHighlighted(undefined);
        });
    }, 60);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [activeSeries, ready, spec, t, valid]);
  useEffect(() => {
    if (!valid) return;
    let active = true;
    const timer = setTimeout(
      () => {
        void chartRenderer()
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
        {t(chartDataHint(spec.kind))}
      </p>
    );
  const labels = chartSeriesLabels(data.names, data.rows.length, (index) =>
    t("chartEdit.name", { index }),
  );
  const pending = result?.spec !== spec;
  if (pending && (!ready || !result?.image)) return <p role="status">{t("rail.loading")}</p>;
  return result?.image ? (
    <div className="flex h-full min-h-0 w-full flex-col justify-center">
      <img
        src={
          highlighted?.spec === spec && highlighted.index === activeSeries
            ? highlighted.src
            : result.image.data_url
        }
        draggable={false}
        aria-busy={pending}
        alt={ready && !pending ? t("insertMenu.preview") : ""}
        className="min-h-0 max-h-full w-full object-contain"
      />
      {ready && !specialized(spec.kind) && data.rows.length > 1 && (
        <div
          className={cn(
            "mt-2 flex shrink-0 flex-wrap justify-center gap-1 text-xs",
            pending && "invisible",
          )}
          role="group"
          aria-label={t("chartEdit.series")}
        >
          {data.rows.map((row, index) => {
            const label = labels[index];
            return (
              <button
                type="button"
                key={index}
                className="inline-flex max-w-full items-center gap-1 rounded-sm border px-2 py-1 aria-pressed:bg-accent"
                aria-pressed={activeSeries === index}
                onMouseEnter={() => focusSeries(index)}
                onMouseLeave={() => focusSeries(undefined)}
                onFocus={() => focusSeries(index)}
                onBlur={() => focusSeries(undefined)}
                onClick={() => focusSeries(index)}
                aria-label={
                  label +
                  " · " +
                  row
                    .map((value, i) => data.categories[i] + " " + chartValue(spec, value, index))
                    .join(", ")
                }
              >
                <span
                  aria-hidden
                  className="size-2 rounded-full"
                  style={{ backgroundColor: spec.colors[index % spec.colors.length] }}
                />
                <span className="truncate">{label}</span>
              </button>
            );
          })}
          <div
            className="h-6 w-full overflow-x-auto whitespace-nowrap text-center tabular-nums"
            tabIndex={activeSeries === undefined ? -1 : 0}
          >
            {activeSeries !== undefined &&
              data.rows[activeSeries]
                ?.map(
                  (value, i) => data.categories[i] + " " + chartValue(spec, value, activeSeries),
                )
                .join(" · ")}
          </div>
        </div>
      )}
    </div>
  ) : (
    <p role="alert">{t("insertMenu.failed")}</p>
  );
}
const samples = kinds.map(sampleChart);
export function EChartForm({
  initial,
  initialSetting,
  editing = !!initial,
  close,
  save,
}: {
  initial?: ChartSpec;
  initialSetting?: ChartSetting;
  editing?: boolean;
  close: () => void;
  save: (image: PickedImage) => Promise<void>;
}) {
  const { t } = useTranslation();
  const [spec, choose] = useState(initial);
  const [entry, setEntry] = useState(initialSetting);
  const [query, search] = useState("");
  const [busy, setBusy] = useState(false);
  const [book, setBook] = useState<TableSource | null>(null);
  const [grid, setGrid] = useState<string[][] | null>(null);
  const [failed, fail] = useState(false);
  const [image, setImage] = useState<PickedImage>();
  const sheetInput = useRef<HTMLInputElement>(null);
  const [fileError, setFileError] = useState("");
  const [notice, setNotice] = useState("");
  const reset = useRef(initial);
  const input = useRef<HTMLInputElement>(null);
  const label = (kind: ChartKind) => t(chartLabelKey(kind));
  const shown = samples.filter((s) =>
    (label(s.kind) + " " + s.kind).toLowerCase().includes(query.trim().toLowerCase()),
  );
  function select(next?: ChartSpec) {
    setBook(null);
    setImage(undefined);
    setFileError("");
    setNotice("");
    choose(next ? { ...next } : undefined);
    fail(false);
  }
  function update(patch: Partial<ChartSpec>) {
    if (spec) select({ ...spec, ...patch });
  }
  function change(kind: ChartKind) {
    if (spec && spec.kind !== kind) select(changeChartType(spec, kind));
  }
  function open(next: ChartSpec) {
    setEntry(undefined);
    reset.current = initial ?? next;
    select(next);
  }
  async function importSheet(file: File | TableSource, index = 0) {
    if (!spec || busy) return;
    setBusy(true);
    setNotice("");
    setFileError("");
    try {
      if (!("names" in file)) setBook(null);
      const result = await readTableFile(file, index, { rows: 101, cols: 9, allowText: true });
      if ("book" in result) {
        setBook(result.book);
        return;
      }
      const { name, values } = result;
      const next = importChartSheet(spec, values, (index) => t("chartEdit.name", { index }));
      if (!next) throw Error("chart");
      select(next);
      setNotice(t("chartEdit.loaded", { file: name, count: values.length - 1 }));
    } catch {
      setFileError(t("chartEdit.badFile"));
    } finally {
      setBusy(false);
    }
  }
  async function exportSheet(extension: "csv" | "xlsx") {
    if (!spec || busy) return;
    const values = chartSheet(spec, t("chartEdit.categories"), (index) =>
      t("chartEdit.name", { index }),
    );
    if (!values) return;
    setFileError("");
    setBusy(true);
    try {
      await saveTableFile(extension, values, label(spec.kind), t("insertMenu.values"));
    } catch {
      setFileError(t("table.exportFailed"));
    } finally {
      setBusy(false);
    }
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
        if (grid) setGrid(null);
        else if (!busy) close();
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
          <fieldset
            disabled={busy}
            className="flex min-w-0 flex-wrap items-center gap-2 border-b px-4 py-2"
          >
            <button type="button" className={tool} onClick={() => select()}>
              <ArrowLeft size={15} />
              {t("chartEdit.home")}
            </button>
            <DisplaySettings spec={spec} update={update} initialSetting={entry} />
            <button
              type="button"
              className={tool}
              disabled={spec.kind === "line"}
              onClick={() => change("line")}
            >
              {t("chartEdit.line")}
            </button>
            <button
              type="button"
              className={tool}
              disabled={spec.kind === "bar"}
              onClick={() => change("bar")}
            >
              {t("chartEdit.bar")}
            </button>
            <button
              type="button"
              className={tool}
              disabled={
                specialized(spec.kind) ||
                isSingle(spec.kind) ||
                isRadar(spec.kind) ||
                isPercent(spec.kind) ||
                ["scatter", "bubble"].includes(spec.kind)
              }
              aria-pressed={spec.stacked}
              onClick={() =>
                update({
                  stacked: !spec.stacked,
                  kind:
                    spec.kind === "stacked"
                      ? "bar"
                      : spec.kind === "stackedHorizontal"
                        ? "horizontal"
                        : spec.kind,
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
          </fieldset>
          <div className="flex min-h-0 flex-1 max-sm:flex-col">
            <div className="flex min-h-0 min-w-0 flex-1 items-center justify-center overflow-auto p-4">
              <Preview spec={spec} ready={setImage} />
            </div>
            <fieldset
              disabled={busy}
              className="flex min-h-0 w-chart-controls max-sm:w-full max-sm:flex-1 min-w-0 flex-col gap-3 overflow-auto border-l p-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-medium">{t("chartEdit.edit")}</h3>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!chartData(spec)}
                  onClick={() =>
                    setGrid(
                      chartSheet(spec, t("chartEdit.categories"), (index) =>
                        t("chartEdit.name", { index }),
                      ),
                    )
                  }
                >
                  {t("chartEdit.sheet")}
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1">
                <input
                  type="file"
                  hidden
                  aria-label={t("table.importFile")}
                  ref={sheetInput}
                  accept=".csv,.tsv,.txt,.xlsx"
                  onChange={(event) => {
                    const file = event.currentTarget.files?.[0];
                    event.currentTarget.value = "";
                    if (file) void importSheet(file);
                  }}
                />
                <Button size="sm" variant="outline" onClick={() => sheetInput.current?.click()}>
                  {t("table.importFile")}
                </Button>
                {(["csv", "xlsx"] as const).map((ext) => (
                  <Button
                    variant="outline"
                    size="sm"
                    key={ext}
                    disabled={!chartData(spec)}
                    onClick={() => void exportSheet(ext)}
                  >
                    {t("table.exportFile", { format: ext.toUpperCase() })}
                  </Button>
                ))}
              </div>
              {book && (
                <WorksheetPicker
                  file={book.name}
                  names={book.names}
                  load={(index) => void importSheet(book, index)}
                  cancel={() => {
                    setBook(null);
                    setFileError("");
                  }}
                />
              )}
              <p className="text-xs text-muted-foreground">{t("chartEdit.fileHint")}</p>
              {fileError ? (
                <p role="alert" className="text-xs text-destructive">
                  {fileError}
                </p>
              ) : (
                notice && (
                  <p role="status" className="break-words text-xs text-primary">
                    {notice}
                  </p>
                )
              )}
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
                {specialized(spec.kind)
                  ? t(`chartEdit.specialHint.${spec.kind}`)
                  : t("chartEdit.hint")}{" "}
                {spec.kind === "bubble" && t("chartEdit.sizeHint")}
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
                {spec.colors
                  .slice(0, usesColorPair(spec.kind) ? 2 : isSingle(spec.kind) ? 8 : series)
                  .map((color, i) => (
                    <input
                      type="color"
                      className="h-6 w-6 cursor-pointer"
                      key={i}
                      value={color}
                      aria-label={t("chartEdit.color") + " " + (i + 1)}
                      onChange={(e) =>
                        update({
                          colors: spec.colors.map((v, j) => (j === i ? e.target.value : v)),
                        })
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
      {grid && spec && (
        <ChartGrid
          spec={spec}
          initial={grid}
          finish={(next) => {
            setGrid(null);
            if (next) select(next);
          }}
        />
      )}
    </Modal>
  );
}

function DisplaySettings({
  spec,
  initialSetting,
  update,
}: {
  initialSetting?: ChartSetting;
  spec: ChartSpec;
  update: (patch: Partial<ChartSpec>) => void;
}) {
  const { t } = useTranslation();
  const [index, choose] = useState(0);
  const entries = chartSettings(spec.kind);
  const [open, toggle] = useState<ChartSetting | null>(() =>
    initialSetting && entries.includes(initialSetting) ? initialSetting : null,
  );
  const d = spec.display ?? defaultDisplay;
  const set = (patch: Partial<typeof d>) => update({ display: { ...d, ...patch } });
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="group"] input,[role="group"] select')?.focus();
    function outside(e: PointerEvent) {
      if (!root.current?.contains(e.target as Node)) toggle(null);
    }
    function key(e: KeyboardEvent) {
      if (e.key === "Escape" && !e.isComposing && e.keyCode !== 229) {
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
    <div ref={root} className="relative flex flex-wrap gap-1 max-sm:w-full">
      {entries.map((k) => {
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
          className="absolute left-0 top-full z-10 mt-1 flex max-h-chart-menu w-64 flex-col gap-3 [&>*]:shrink-0 overflow-y-auto rounded-md border bg-background p-3 shadow-md"
        >
          {open === "heading" ? (
            <>
              <label className="flex flex-col gap-1">
                {t("chartEdit.heading")}
                <input
                  className={field}
                  maxLength={80}
                  value={d.title ?? ""}
                  onChange={(e) => set({ title: e.target.value })}
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                {t("chartEdit.titleColor")}
                <input
                  type="color"
                  className="h-6 w-8 cursor-pointer"
                  value={d.titleColor ?? colors.palette[1]}
                  onChange={(e) => set({ titleColor: e.target.value })}
                />
              </label>
              <label className="flex items-center justify-between gap-2">
                {t("chartEdit.background")}
                <input
                  type="color"
                  className="h-6 w-8 cursor-pointer"
                  value={d.background ?? colors.palette[0]}
                  onChange={(e) => set({ background: e.target.value })}
                />
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={!d.background}
                  onChange={(e) =>
                    set({ background: e.target.checked ? undefined : colors.palette[0] })
                  }
                />
                {t("chartEdit.transparent")}
              </label>
            </>
          ) : open === "axes" || open === "series" ? (
            <ChartOptions spec={spec} mode={open} update={update} index={index} choose={choose} />
          ) : (
            <>
              <label className="flex items-center gap-2 whitespace-nowrap">
                {t(
                  open === "labels"
                    ? "chartPosition.labelPosition"
                    : "chartPosition.legendPosition",
                )}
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
                  {isSlice(spec.kind) && (
                    <label className="flex items-center gap-2 whitespace-nowrap">
                      {t("chartEdit.sliceLabel")}
                      <select
                        className={field}
                        disabled={spec.labels === "hidden"}
                        value={d.sliceLabel ?? "namePercent"}
                        onChange={(e) => set({ sliceLabel: e.target.value as typeof d.sliceLabel })}
                      >
                        {sliceLabels.map((key) => (
                          <option key={key} value={key}>
                            {t(`chartEdit.${key}`)}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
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
            </>
          )}{" "}
        </div>
      )}
    </div>
  );
}

function ChartOptions({
  index,
  choose,
  spec,
  mode,
  update,
}: {
  spec: ChartSpec;
  index: number;
  choose: (index: number) => void;
  mode: "axes" | "series";
  update: (patch: Partial<ChartSpec>) => void;
}) {
  const { t } = useTranslation();
  const d = spec.display ?? defaultDisplay;
  const set = (patch: Partial<typeof d>) => update({ display: { ...d, ...patch } });
  const count = Math.min(8, spec.data.trim().split(/[\r\n]+/).length);
  const current = Math.min(index, count - 1);
  const names = chartNames(spec.names);
  const labels = chartSeriesLabels(names ?? [], count, (index) => t("chartEdit.name", { index }));
  const base =
    spec.kind === "bubble"
      ? { ...defaultSeries, symbol: "circle" as const, size: 42 }
      : defaultSeries;
  const active = d.series[current] ?? base;
  function edit(patch: Partial<typeof defaultSeries>) {
    const series = Array.from(
      { length: Math.max(d.series.length, current + 1) },
      (_, i) => d.series[i] ?? base,
    );
    series[current] = { ...active, ...patch };
    set({ series });
  }
  const radar = isRadar(spec.kind);
  const gauge = spec.kind === "gauge";
  const single = isSingle(spec.kind);
  const bar = isHorizontal(spec.kind) || ["bar", "stacked", "percentBar"].includes(spec.kind);
  const isColumn = (i: number) => {
    const type = d.series[i]?.type ?? "default";
    return type === "default" ? bar : type === "bar";
  };
  // 与渲染器的自动柱距一致。堆叠组共占一列，混合图中的折线不占列。
  const columns = spec.stacked
    ? 1
    : Array.from({ length: count }, (_, i) => i).filter(isColumn).length;
  return mode === "axes" ? (
    <>
      {!radar &&
        (["xTitle", "yTitle", "unit"] as const)
          .filter((key) => (key === "unit" ? !isPercent(spec.kind) : !gauge))
          .map((key) => (
            <label key={key} className="flex items-center gap-2 whitespace-nowrap">
              {t(`chartEdit.${key}`)}
              <input
                className={field}
                maxLength={48}
                value={d[key]}
                onChange={(e) => set({ [key]: e.target.value })}
              />
            </label>
          ))}
      {!isPercent(spec.kind) && (
        <>
          <NumberField
            label={t("chartEdit.minimum")}
            min={0}
            max={(d.maximum || 1e9) - 1}
            precision={0}
            value={d.minimum ?? 0}
            onCommit={(minimum) => set({ minimum })}
          />
          <NumberField
            label={t("chartEdit.maximum")}
            min={0}
            max={1e9}
            precision={0}
            value={d.maximum}
            onCommit={(maximum) =>
              set({ maximum: maximum && Math.max(maximum, (d.minimum ?? 0) + 1) })
            }
          />
        </>
      )}
      {d.series.some((_, i) => i < count && usesRightAxis(spec, i)) && (
        <fieldset className="flex min-w-0 flex-col gap-3 border-y py-2">
          <legend>{t("chartEdit.rightAxis")}</legend>
          {(["rightTitle", "rightUnit"] as const).map((key) => (
            <label key={key} className="flex items-center gap-2 whitespace-nowrap">
              {t(`chartEdit.${key}`)}
              <input
                className={field}
                maxLength={48}
                value={d[key] ?? ""}
                onChange={(e) => set({ [key]: e.target.value })}
              />
            </label>
          ))}
          <NumberField
            label={t("chartEdit.rightMinimum")}
            min={0}
            max={(d.rightMaximum || 1e9) - 1}
            precision={0}
            value={d.rightMinimum ?? 0}
            onCommit={(rightMinimum) => set({ rightMinimum })}
          />
          <NumberField
            label={t("chartEdit.rightMaximum")}
            min={0}
            max={1e9}
            precision={0}
            value={d.rightMaximum ?? 0}
            onCommit={(v) => set({ rightMaximum: v && Math.max(v, (d.rightMinimum ?? 0) + 1) })}
          />
        </fieldset>
      )}
      <NumberField
        label={t("chartEdit.splits")}
        min={0}
        max={20}
        precision={0}
        value={d.splits ?? 0}
        onCommit={(splits) => set({ splits })}
      />
      {!gauge && !radar && (
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            checked={d.ticks ?? d.axisLine}
            onChange={(e) => set({ ticks: e.target.checked })}
          />
          {t("chartEdit.ticks")}
        </label>
      )}
      {(["axisLine", "grid", "axisLabels", "radarShape"] as const).map(
        (key) =>
          !gauge &&
          (radar || key !== "radarShape") && (
            <label key={key} className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={d[key]}
                onChange={(e) =>
                  set({
                    ...(key === "axisLine" && !radar && { ticks: d.ticks ?? d.axisLine }),
                    [key]: e.target.checked,
                  })
                }
              />
              {t(`chartEdit.${key}`)}
            </label>
          ),
      )}
    </>
  ) : (
    <>
      <label className="flex items-center gap-2 whitespace-nowrap">
        {t("chartEdit.order")}
        <select
          className={field}
          value={d.order}
          onChange={(e) => set({ order: e.target.value as typeof d.order })}
        >
          {orders.map((o) => (
            <option key={o} value={o}>
              {t(`chartEdit.${o}`)}
            </option>
          ))}
        </select>
      </label>
      {(!isSlice(spec.kind) || d.sliceLabel === "value" || d.sliceLabel === "nameValue") && (
        <>
          <NumberField
            label={t("chartEdit.decimals")}
            min={-1}
            max={8}
            precision={0}
            value={d.decimals ?? -1}
            onCommit={(decimals) => set({ decimals })}
          />
          <label className="flex gap-2">
            <input
              type="checkbox"
              checked={d.grouping ?? false}
              onChange={(event) => set({ grouping: event.target.checked })}
            />
            {t("chartEdit.grouping")}
          </label>
        </>
      )}
      {spec.kind === "rose" && (
        <label className="flex items-center gap-2 whitespace-nowrap">
          {t("chartEdit.roseType")}
          <select
            className={field}
            value={d.roseType ?? "area"}
            onChange={(e) => set({ roseType: e.target.value === "radius" ? "radius" : "area" })}
          >
            <option value="area">{t("chartEdit.roseArea")}</option>
            <option value="radius">{t("chartEdit.roseRadius")}</option>
          </select>
        </label>
      )}
      {spec.kind === "ring" && (
        <NumberField
          label={t("chartEdit.inner")}
          suffix="%"
          min={0}
          max={90}
          precision={0}
          value={d.inner}
          onCommit={(inner) => set({ inner })}
        />
      )}
      {!single && (
        <>
          <select
            className={field}
            aria-label={t("chartEdit.series")}
            value={current}
            onChange={(e) => choose(Number(e.target.value))}
          >
            {Array.from({ length: count }, (_, i) => (
              <option key={i} value={i}>
                {labels[i]}
              </option>
            ))}
          </select>
          <label className="flex items-center gap-2 whitespace-nowrap">
            {t("chartEdit.seriesName")}
            <input
              className={field}
              disabled={!names}
              value={names?.[current] ?? ""}
              maxLength={60}
              onChange={(e) => {
                if (!names) return;
                const next = [...names];
                next[current] = e.target.value;
                const value = joinChartNames(next);
                if (value.length <= 512) update({ names: value });
              }}
            />
          </label>
          {!radar &&
            !isHorizontal(spec.kind) &&
            !isPercent(spec.kind) &&
            spec.kind !== "bubble" && (
              <label className="flex items-center gap-2 whitespace-nowrap">
                {t("chartEdit.seriesType")}
                <select
                  className={field}
                  value={active.type}
                  onChange={(e) => edit({ type: e.target.value as typeof active.type })}
                >
                  {seriesTypes.map((k) => (
                    <option key={k} value={k}>
                      {k === "line" || k === "bar"
                        ? t(`rail.${k}`)
                        : k === "area"
                          ? t("insertMenu.area")
                          : t(`chartEdit.${k}`)}
                    </option>
                  ))}
                </select>
              </label>
            )}
          {supportsRightAxis(spec.kind) && (
            <label className="flex items-center gap-2 whitespace-nowrap">
              {t("chartEdit.axisSide")}
              <select
                className={field}
                value={active.rightAxis ? "right" : "left"}
                onChange={(e) => edit({ rightAxis: e.target.value === "right" })}
              >
                <option value="left">{t("chartEdit.leftAxis")}</option>
                <option value="right">{t("chartEdit.rightAxis")}</option>
              </select>
            </label>
          )}
          {isColumn(current) ? (
            <>
              <NumberField
                label={t("chartEdit.categoryGap")}
                suffix="%"
                min={0}
                max={90}
                precision={0}
                value={d.categoryGap ?? Math.max(35 - columns * 4, 15)}
                onCommit={(categoryGap) => set({ categoryGap })}
              />
              <NumberField
                label={t("chartEdit.seriesGap")}
                suffix="%"
                min={0}
                max={200}
                disabled={columns < 2}
                precision={0}
                value={d.seriesGap ?? 10}
                onCommit={(seriesGap) => set({ seriesGap })}
              />
              <NumberField
                label={t("chartEdit.round")}
                min={0}
                max={32}
                precision={0}
                value={d.round}
                onCommit={(round) => set({ round })}
              />
            </>
          ) : (
            <>
              <label className="flex items-center gap-2 whitespace-nowrap">
                {t("chartEdit.point")}
                <select
                  className={field}
                  value={active.symbol}
                  onChange={(e) => edit({ symbol: e.target.value as typeof active.symbol })}
                >
                  {symbols.map((k) => (
                    <option key={k} value={k}>
                      {t(`chartEdit.${k}`)}
                    </option>
                  ))}
                </select>
              </label>
              <NumberField
                label={t("chartEdit.size")}
                min={1}
                max={48}
                precision={0}
                disabled={active.symbol === "none"}
                value={active.size}
                onCommit={(size) => edit({ size })}
              />
              {!(
                active.type === "scatter" ||
                (active.type === "default" && ["scatter", "bubble"].includes(spec.kind))
              ) && (
                <>
                  <label className="flex items-center gap-2 whitespace-nowrap">
                    {t("chartEdit.lineStyle")}
                    <select
                      className={field}
                      value={active.lineStyle ?? "solid"}
                      onChange={(e) =>
                        edit({ lineStyle: e.target.value as typeof active.lineStyle })
                      }
                    >
                      {lineStyles.map((k) => (
                        <option key={k} value={k}>
                          {t(`chartEdit.${k}`)}
                        </option>
                      ))}
                    </select>
                  </label>
                  <NumberField
                    label={t("chartEdit.lineWidth")}
                    min={1}
                    max={12}
                    precision={0}
                    value={active.lineWidth ?? 2}
                    onCommit={(lineWidth) => edit({ lineWidth })}
                  />
                </>
              )}
            </>
          )}
        </>
      )}
    </>
  );
}
