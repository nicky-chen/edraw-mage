import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WorksheetPicker } from "@/components/WorksheetPicker";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { smartPreview } from "@/lib/ipc";
import { readTableFile, saveTableFile, type TableSource } from "@/lib/tableFiles";
import type { Point } from "@/lib/types/bindings/Point";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import defaults from "@/lib/mapDisplay.json";
import type { MapDisplay } from "@/lib/types/bindings/MapDisplay";
import type { MapDraft } from "@/lib/types/bindings/MapDraft";
import { PreviewPaper } from "@/rendering/PreviewPaper";
import { mapValues, parseMapRows, regions, type MapRows } from "./mapRows";

export function DataMapDialog({
  selected,
  center,
  apply,
  close,
}: {
  selected: RenderItem[];
  center: Point;
  apply: (draft: MapDraft) => Promise<boolean>;
  close: () => void;
}) {
  const { t, i18n } = useTranslation();
  const lang = i18n.language === "en" ? 2 : i18n.language === "zh-TW" ? 1 : 0;
  const first = selected[0];
  const group = first?.map_part ? first.group_id : null;
  const parts = group ? selected.flatMap((item) => (item.map_part ? [item.map_part] : [])) : [];
  const [split, setSplit] = useState("");
  const detached = parts.find((p) => p.region === "legend0")?.detached;
  const available = regions.filter((r) => !detached?.includes(r.id));
  const included = available.filter((r) => r.id !== split);
  const [rows, setRows] = useState<MapRows>(() =>
    Object.fromEntries(
      parts.filter((p) => p.value != null).map((p) => [p.region, String(p.value)]),
    ),
  );
  const [options, setOptions] = useState(() => ({
    labels: parts[0]?.labels ?? false,
    steps: parts[0]?.steps ?? false,
    green: parts[0]?.green ?? false,
  }));
  const [display, setDisplay] = useState<MapDisplay>(() => parts[0]?.display ?? defaults);
  const [fixed, setFixed] = useState(!!display.range);
  const [low, setLow] = useState(String(display.range?.[0] ?? 0));
  const [high, setHigh] = useState(String(display.range?.[1] ?? 100));
  const invalidRange =
    fixed &&
    (!low ||
      !high ||
      !(Number(low) < Number(high)) ||
      Math.abs(Number(low)) > 1e100 ||
      Math.abs(Number(high)) > 1e100);
  const [result, show] = useState<{ data: MapDraft; page: PagePreview | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [book, setBook] = useState<TableSource>();
  const upload = useRef<HTMLInputElement>(null);
  const { x, y } = center;
  const data = useMemo<MapDraft | null>(() => {
    const values = mapValues(
      Object.fromEntries(Object.entries(rows).filter(([id]) => id !== split)),
    );
    if (!values || invalidRange) return null;
    return {
      ...options,
      language: lang,
      values,
      group,
      split: split || undefined,
      at: { x, y },
      display: { ...display, range: fixed ? [Number(low), Number(high)] : null },
    };
  }, [rows, options, lang, group, x, y, display, fixed, low, high, invalidRange, split]);
  useEffect(() => {
    if (!data) return;
    let active = true;
    const timer = setTimeout(() => {
      void smartPreview({ kind: "data_map", data }).then(
        (page) => {
          if (active) show({ data, page });
        },
        () => {
          if (active) show({ data, page: null });
        },
      );
    }, 100);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [data]);
  const title = t(group ? "maps.editData" : "maps.data");
  async function load(file: File | TableSource, index = 0) {
    setBusy(true);
    setError("");
    try {
      const input = await readTableFile(file, index, { rows: 35, cols: 2 });
      if ("book" in input) {
        setBook(input.book);
        return;
      }
      const values = parseMapRows(input.values);
      if (!values) throw Error();
      if (
        Object.entries(values).some(
          ([id, value]) => value.trim() && (detached?.includes(id) || id === split),
        )
      ) {
        setError(t("maps.detached"));
        return;
      }
      setRows(values);
      setBook(undefined);
    } catch {
      setError(t("maps.badTable"));
    } finally {
      setBusy(false);
    }
  }
  async function save(ext: "csv" | "xlsx") {
    setBusy(true);
    setError("");
    try {
      await saveTableFile(
        ext,
        [
          [t("maps.region"), t("maps.value")],
          ...included.map((r) => [r.names[lang], rows[r.id] ?? ""]),
        ],
        title,
        t("maps.data"),
      );
    } catch {
      setError(t("maps.badTable"));
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!data || busy || result?.data !== data || !result.page) return;
    setBusy(true);
    try {
      if (await apply(data)) {
        close();
        return;
      }
    } catch {
      /* 保留草稿 */
    }
    setError(t("maps.unavailable"));
    setBusy(false);
  }
  const pending = data && result?.data !== data;
  const message =
    error ||
    (invalidRange
      ? t("maps.badRange")
      : !data
        ? t("maps.invalidData")
        : !pending && !result?.page
          ? t("maps.unavailable")
          : "");
  return (
    <Modal
      title={title}
      onClose={() => {
        if (!busy) close();
      }}
      className="w-map-width h-map-height max-h-full max-w-full text-sm"
    >
      <fieldset
        disabled={busy}
        className="flex flex-1 min-w-0 min-h-0 flex-col gap-3 px-5 py-3 overflow-auto"
      >
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={upload}
            hidden
            type="file"
            accept=".xlsx,.csv,.tsv"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) {
                setBook(undefined);
                void load(file);
              }
            }}
          />
          <Button size="sm" variant="outline" onClick={() => upload.current?.click()}>
            {t("maps.importFile")}
          </Button>
          {(["csv", "xlsx"] as const).map((ext) => (
            <Button
              key={ext}
              variant="ghost"
              size="sm"
              disabled={!data}
              onClick={() => void save(ext)}
            >
              {t("qat.export")} {ext.toUpperCase()}
            </Button>
          ))}
          <Button
            variant="ghost"
            size="sm"
            className="ml-auto"
            onClick={() => {
              setRows({});
              setBook(undefined);
              setError("");
            }}
          >
            {t("maps.clear")}
          </Button>
        </div>
        {book && (
          <WorksheetPicker
            file={book.name}
            names={book.names}
            load={(index) => void load(book, index)}
            cancel={() => {
              setBook(undefined);
              setError("");
            }}
          />
        )}
        <div className="flex flex-wrap items-center gap-2 text-xs">
          {group && (
            <label className="inline-flex items-center gap-2">
              {t("maps.split")}
              <select
                aria-label={t("maps.split")}
                className="h-8 max-w-44 rounded-md border border-border bg-background px-2"
                value={split}
                onChange={(event) => {
                  setSplit(event.target.value);
                  setError("");
                }}
              >
                <option value="">{t("maps.together")}</option>
                {available.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.names[lang]}
                  </option>
                ))}
              </select>
            </label>
          )}
          <p className="min-w-48 flex-1 text-muted-foreground">
            {t(split ? "maps.separate" : "maps.tableNote")}
          </p>
        </div>
        <div className="flex flex-1 min-h-48 gap-4">
          <div className="w-56 max-w-full shrink-0 overflow-y-auto rounded-md border border-border">
            <div className="sticky top-0 flex justify-between bg-secondary px-3 py-2 text-xs font-medium">
              <span>{t("maps.region")}</span>
              <span>{t("maps.value")}</span>
            </div>
            {included.map((r) => (
              <label
                key={r.id}
                className="flex items-center gap-2 border-t border-border px-2 py-1 text-xs hover:bg-secondary"
              >
                <span className="min-w-0 flex-1 truncate" title={r.names[lang]}>
                  {r.names[lang]}
                </span>
                <input
                  className="w-20 rounded-sm border border-border bg-background p-1 text-right tabular-nums focus:border-primary"
                  inputMode="decimal"
                  value={rows[r.id] ?? ""}
                  maxLength={32}
                  onChange={(e) => {
                    setRows({ ...rows, [r.id]: e.target.value });
                    setError("");
                  }}
                />
              </label>
            ))}
          </div>
          <div className="min-w-0 flex-1 flex flex-col gap-2">
            <div className="flex flex-wrap gap-3 text-xs">
              {(["steps", "green", "labels"] as const).map((name) => (
                <label className="flex items-center gap-1" key={name}>
                  <input
                    type="checkbox"
                    checked={options[name]}
                    onChange={(e) => setOptions({ ...options, [name]: e.target.checked })}
                  />
                  {t(
                    name === "steps"
                      ? "maps.stepped"
                      : name === "green"
                        ? "maps.green"
                        : "maps.labels",
                  )}
                </label>
              ))}
            </div>
            <div className="flex items-center gap-3 flex-wrap text-xs">
              <label className="inline-flex gap-1 items-center">
                <input
                  type="checkbox"
                  checked={fixed}
                  onChange={(e) => setFixed(e.target.checked)}
                />
                {t("maps.fixed")}
              </label>
              {fixed && (
                <>
                  <label className="inline-flex gap-1 items-center">
                    {t("maps.low")}
                    <input
                      type="number"
                      step="any"
                      className="h-7 w-20 rounded-sm border bg-background px-1"
                      value={low}
                      onChange={(e) => setLow(e.target.value)}
                    />
                  </label>
                  <label className="inline-flex gap-1 items-center">
                    {t("maps.high")}
                    <input
                      type="number"
                      step="any"
                      className="h-7 w-20 rounded-sm border bg-background px-1"
                      value={high}
                      onChange={(e) => setHigh(e.target.value)}
                    />
                  </label>
                </>
              )}
              <label className="inline-flex items-center gap-1">
                <input
                  type="checkbox"
                  checked={display.vertical}
                  onChange={(e) => setDisplay({ ...display, vertical: e.target.checked })}
                />
                {t("maps.vertical")}
              </label>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              <select
                aria-label={t("maps.legend")}
                title={t("maps.legend")}
                className="h-7 rounded-sm border bg-background px-1"
                value={
                  display.top
                    ? display.right
                      ? "topRight"
                      : "topLeft"
                    : display.right
                      ? "bottomRight"
                      : "bottomLeft"
                }
                onChange={(e) =>
                  setDisplay({
                    ...display,
                    top: e.target.value.startsWith("top"),
                    right: e.target.value.endsWith("Right"),
                  })
                }
              >
                {(["topLeft", "topRight", "bottomLeft", "bottomRight"] as const).map((key) => (
                  <option key={key} value={key}>
                    {t(`maps.${key}`)}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1">
                {t("maps.size")}
                <select
                  className="h-7 rounded-sm border bg-background px-1"
                  value={display.size}
                  onChange={(e) => setDisplay({ ...display, size: Number(e.target.value) })}
                >
                  {[75, 90, 100].map((size) => (
                    <option key={size} value={size}>
                      {size}%
                    </option>
                  ))}
                </select>
              </label>
              {(["stroke", "empty"] as const).map((key) => (
                <label key={key} className="inline-flex items-center gap-1">
                  {key === "stroke" ? t("maps.stroke") : t("maps.blank")}
                  <input
                    type="color"
                    className="h-6 w-7 cursor-pointer rounded-sm border bg-background"
                    value={display[key]}
                    onChange={(e) => setDisplay({ ...display, [key]: e.target.value })}
                  />
                </label>
              ))}
            </div>
            <div
              className="flex flex-1 min-h-0 items-center justify-center rounded-md border border-border bg-background p-2"
              aria-busy={!!pending}
            >
              {data && result?.page ? (
                <PreviewPaper page={result.page} />
              ) : (
                <span className="text-muted-foreground text-xs">
                  {pending
                    ? t("formula.loading")
                    : invalidRange
                      ? t("maps.limits")
                      : t("maps.emptyValue")}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {data && result?.page && (fixed ? t("maps.limits") : t("maps.emptyValue"))}{" "}
              {t("maps.warning")}
            </p>
          </div>
        </div>
        <div className="flex items-center justify-end gap-3">
          {message && (
            <p
              role={error || data ? "alert" : "status"}
              className="mr-auto text-xs text-muted-foreground"
            >
              {message}
            </p>
          )}
          <Button size="sm" variant="secondary" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            size="sm"
            disabled={!data || !!pending || !result?.page || !!book}
            onClick={() => void confirm()}
          >
            {t(group ? "common.confirm" : "maps.insert")}
          </Button>
        </div>
      </fieldset>
    </Modal>
  );
}
