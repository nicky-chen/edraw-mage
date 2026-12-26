import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { WorksheetPicker } from "@/components/WorksheetPicker";
import { Button } from "@/components/ui/button";
import { readTableFile, saveTableFile, type TableSource } from "@/lib/tableFiles";
import { importChartSheet, type GridDraft } from "@/lib/chartGridDraft";
import { chartLabelKey } from "@/lib/chartSpec";

export function ChartFiles({
  spec,
  cells,
  valid,
  load,
}: GridDraft & { valid: boolean; load: (draft: GridDraft) => void }) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const [book, setBook] = useState<TableSource>();
  const [busy, setBusy] = useState(false);
  const [error, fail] = useState("");
  async function read(source: File | TableSource, index = 0) {
    setBusy(true);
    fail("");
    setBook(undefined);
    try {
      const result = await readTableFile(source, index, { rows: 101, cols: 9, allowText: true });
      if ("book" in result) {
        setBook(result.book);
        return;
      }
      const next = importChartSheet(spec, result.values, (index) => t("chartEdit.name", { index }));
      if (!next) throw Error("chart");
      load({ spec: next, cells: result.values });
    } catch {
      fail(t("chartEdit.badFile"));
    } finally {
      setBusy(false);
    }
  }
  async function save(ext: "csv" | "xlsx") {
    setBusy(true);
    fail("");
    try {
      await saveTableFile(ext, cells, t(chartLabelKey(spec.kind)), t("insertMenu.values"));
    } catch {
      fail(t("table.exportFailed"));
    } finally {
      setBusy(false);
    }
  }
  return (
    <fieldset disabled={busy} className="flex min-w-0 flex-wrap gap-1 px-2">
      <input
        type="file"
        hidden
        aria-label={t("table.importFile")}
        ref={input}
        accept=".csv,.tsv,.txt,.xlsx"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (f) void read(f);
        }}
      />
      <Button size="sm" variant="outline" onClick={() => input.current?.click()}>
        {t("table.importFile")}
      </Button>
      {(["csv", "xlsx"] as const).map((ext) => (
        <Button
          key={ext}
          variant="outline"
          size="sm"
          disabled={!valid}
          aria-label={t("table.exportFile", { format: ext.toUpperCase() })}
          title={t("table.exportFile", { format: ext.toUpperCase() })}
          onClick={() => void save(ext)}
        >
          {ext.toUpperCase()}
        </Button>
      ))}
      {book && (
        <WorksheetPicker
          file={book.name}
          names={book.names}
          load={(i) => void read(book, i)}
          cancel={() => setBook(undefined)}
        />
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </fieldset>
  );
}
