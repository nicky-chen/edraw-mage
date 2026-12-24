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
import type { MapDraft } from "@/lib/types/bindings/MapDraft";
import { PreviewPaper } from "./PagePreviewStrip";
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
  const [result, show] = useState<{ data: MapDraft; page: PagePreview | null }>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [book, setBook] = useState<TableSource>();
  const upload = useRef<HTMLInputElement>(null);
  const { x, y } = center;
  const data = useMemo<MapDraft | null>(() => {
    const values = mapValues(rows);
    return values ? { ...options, language: lang, values, group, at: { x, y } } : null;
  }, [rows, options, lang, group, x, y]);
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
          ...regions.map((r) => [r.names[lang], rows[r.id] ?? ""]),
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
    (!data ? t("maps.invalidData") : !pending && !result?.page ? t("maps.unavailable") : "");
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
        <p className="text-xs text-muted-foreground">{t("maps.tableNote")}</p>
        <div className="flex flex-1 min-h-48 gap-4">
          <div className="w-56 max-w-full shrink-0 overflow-y-auto rounded-md border border-border">
            <div className="sticky top-0 flex justify-between bg-secondary px-3 py-2 text-xs font-medium">
              <span>{t("maps.region")}</span>
              <span>{t("maps.value")}</span>
            </div>
            {regions.map((r) => (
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
            <div
              className="flex flex-1 min-h-0 items-center justify-center rounded-md border border-border bg-background p-2"
              aria-busy={!!pending}
            >
              {data && result?.page ? (
                <PreviewPaper page={result.page} />
              ) : (
                <span className="text-muted-foreground text-xs">
                  {pending ? t("formula.loading") : t("maps.emptyValue")}
                </span>
              )}
            </div>
            <p className="text-xs text-muted-foreground">
              {data && result?.page && t("maps.emptyValue")} {t("maps.warning")}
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
