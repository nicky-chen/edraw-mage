import {
  buildMapping,
  invalidKey,
  mappingKey,
  restoreColumns,
  saveMapping,
  type Column,
  type TableMapping,
} from "./tableMapping";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { ArrangeAction } from "@/lib/types/bindings/ArrangeAction";
import { WorksheetPicker } from "@/components/WorksheetPicker";
import { readTableFile, type TableSource } from "@/lib/tableFiles";
import { cardSheetText, readCards } from "@/lib/parseCardRows";

const field = "min-w-0 h-7 border rounded-sm bg-background px-1";
type Mode = Column["mode"];

export function CardMapping({
  scene,
  general = false,
  refresh,
  apply,
  close,
}: {
  scene: SceneDto;
  general?: boolean;
  refresh?: TableMapping;
  apply: (action: ArrangeAction) => Promise<SceneDto | null>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [book, setBook] = useState<TableSource | null>(null);
  const [source, setSource] = useState("");
  const [fileName, setFileName] = useState("");
  const [missing, setMissing] = useState<string[]>([]);
  const [overwrite, confirmOverwrite] = useState(false);
  const [key, choose] = useState(0);
  const [match, setMatch] = useState("");
  const [columns, setColumns] = useState<Column[]>([]);
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const table = useMemo(() => readCards(source), [source]);
  const names = useMemo(
    () => [
      ...new Set(
        scene.items.flatMap((item) =>
          item.kind === "shape" ? (item.properties?.map((f) => f.name) ?? []) : [],
        ),
      ),
    ],
    [scene.items],
  );
  const load = (text: string, file = "") => {
    if (refresh && text) {
      const input = readCards(text);
      if (!input) throw Error("table");
      const restored = restoreColumns(refresh, input.headers);
      if (restored.missing.length) {
        setMissing(restored.missing);
        return;
      }
      setColumns(restored.columns);
      choose(restored.key);
      setMatch(refresh.match);
    } else {
      setColumns([]);
      choose(0);
    }
    setFileName(file);
    setBook(null);
    setSource(text);
    fail(false);
  };
  const openFile = async (file: File | TableSource, index = 0) => {
    if (busy) return;
    setBusy(true);
    fail(false);
    confirmOverwrite(false);
    setMissing([]);
    if (refresh) {
      setSource("");
      setFileName("");
    }
    try {
      if (!("names" in file)) setBook(null);
      if ("names" in file || /\.xlsx$/i.test(file.name)) {
        const result = await readTableFile(file, index, { rows: 5001, cols: 129 });
        if ("book" in result) setBook(result.book);
        else load(cardSheetText(result.values), result.name);
      } else {
        if (file.size > 2_000_000) throw Error("table");
        const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
        if (!readCards(text)) throw Error("table");
        load(text, file.name);
      }
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  };
  const config =
    table?.headers.map((h, i) => columns[i] ?? { name: h, mode: "attribute" as const }) ?? [];
  const mapped = config.filter((c, i) => i !== key && c.mode !== "skip");
  const fields = mapped
    .filter((c) => c.mode === "attribute")
    .map((c) => c.name.trim().toLowerCase());
  const badKey = useMemo(() => table && invalidKey(table.rows, key), [table, key]);
  const mapping =
    general && fileName && table ? buildMapping(fileName, table.headers, key, match, config) : null;
  // 视图偏好的单值上限也适用于外部文件中超长的列名。
  const oversized =
    mapping && new TextEncoder().encode(JSON.stringify(mapping)).length > 512 * 1024;
  const invalid =
    !!oversized ||
    !table ||
    !!badKey ||
    !mapped.length ||
    fields.some((n) => !n) ||
    new Set(fields).size !== fields.length ||
    mapped.filter((c) => c.mode === "title").length > 1;
  const update = (i: number, mode: Mode, name: string) => {
    setColumns(config.map((c, index) => (i === index ? { mode, name } : c)));
    fail(false);
  };
  const submit = async () => {
    if (busy || book || !table || invalid || (refresh && !overwrite)) return;
    setBusy(true);
    try {
      const rows = table.rows.map((row) => {
        const title = config.findIndex((c, i) => i !== key && c.mode === "title");
        const fields: Array<[string, string]> = [];
        config.forEach((c, i) => {
          if (i !== key && c.mode === "attribute") fields.push([c.name.trim(), row[i]]);
        });
        return { key: row[key], title: title === -1 ? null : row[title], fields };
      });
      const result = await apply({ kind: "map_cards", property: match || null, rows });
      if (!result || result.page.id !== scene.page.id || result.doc.id !== scene.doc.id) {
        fail(true);
        return;
      }
      if (mapping) saveMapping(mappingKey(scene.doc.id, scene.page.id), mapping);
      close();
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={t(refresh ? "cards.refresh" : "cards.map")}
      onClose={() => {
        if (!busy) close();
      }}
      className="h-dialog-h max-h-full w-dialog-w max-w-full"
    >
      <fieldset
        disabled={busy}
        className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-auto p-4 text-xs"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 break-words">
            {refresh
              ? t("cards.reselect", { file: refresh.file })
              : t(general ? "shapeData.mapHint" : "cards.hint")}
          </span>
          <label className="cursor-pointer rounded-sm border px-2 py-1 hover:bg-menu-hover">
            {t("cards.choose")}
            <input
              className="sr-only"
              type="file"
              accept=".csv,.tsv,.txt,.xlsx"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = "";
                if (file) void openFile(file);
              }}
            />
          </label>
        </div>
        {book && (
          <WorksheetPicker
            file={book.name}
            names={book.names}
            load={(index) => void openFile(book, index)}
            cancel={() => {
              setBook(null);
              setMissing([]);
              fail(false);
            }}
          />
        )}
        {fileName && general && (
          <p className="truncate" title={fileName}>
            {t("cards.source", { file: fileName })}
          </p>
        )}
        {!refresh && (
          <textarea
            aria-label={t("cards.input")}
            value={source}
            onChange={(e) => load(e.target.value)}
            placeholder={t("cards.input")}
            className="h-20 shrink-0 resize-none whitespace-pre rounded-sm border bg-background p-2"
            maxLength={2000000}
          />
        )}
        {table && (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <label>
                {t("cards.column")}{" "}
                <select
                  className={field + " max-w-48"}
                  disabled={!!refresh}
                  value={key}
                  onChange={(e) => choose(Number(e.target.value))}
                >
                  {table.headers.map((h, i) => (
                    <option key={i} value={i}>
                      {h}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                {t("cards.match")}{" "}
                <select
                  className={field + " max-w-48"}
                  disabled={!!refresh}
                  value={match}
                  onChange={(e) => setMatch(e.target.value)}
                >
                  <option value="">{t(general ? "shapeData.shapeTitle" : "cards.title")}</option>
                  {refresh && match && !names.includes(match) && (
                    <option value={match}>{match}</option>
                  )}
                  {names.map((n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </label>
              <span className="ml-auto text-muted-foreground">
                {t("cards.preview", { n: table.rows.length })}
              </span>
            </div>
            <div className="min-h-32 flex-1 overflow-auto rounded-sm border">
              <table className="w-full text-left">
                <thead className="sticky top-0 bg-secondary">
                  <tr>
                    {config.map((c, i) => (
                      <th key={i} className="min-w-36 max-w-60 p-2 align-top font-medium">
                        <div className="mb-1 truncate">{table.headers[i]}</div>
                        {key === i ? (
                          <span className="text-primary">{t("cards.column")}</span>
                        ) : (
                          <>
                            <select
                              className={field + " w-full"}
                              aria-label={table.headers[i]}
                              disabled={!!refresh}
                              value={c.mode}
                              onChange={(e) => update(i, e.target.value as Mode, c.name)}
                            >
                              {["attribute", "title", "skip"].map((m) => (
                                <option key={m} value={m}>
                                  {general && m === "title"
                                    ? t("shapeData.shapeTitle")
                                    : t(`cards.${m}`)}
                                </option>
                              ))}
                            </select>
                            {c.mode === "attribute" && (
                              <input
                                className={field + " mt-1 w-full"}
                                aria-label={t("cards.attribute") + " " + table.headers[i]}
                                readOnly={!!refresh}
                                value={c.name}
                                onChange={(e) => update(i, c.mode, e.target.value)}
                                maxLength={256}
                              />
                            )}
                          </>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {table.rows.slice(0, 5).map((r, i) => (
                    <tr key={i} className="border-t">
                      {r.map((v, j) => (
                        <td className="max-w-60 truncate p-2" key={j} title={v}>
                          {v}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
        {refresh && table && !invalid && (
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={overwrite}
              onChange={(e) => confirmOverwrite(e.target.checked)}
            />
            {t("cards.overwrite")}
          </label>
        )}
        <div className="mt-auto flex items-center justify-end gap-2">
          {(failed || missing.length > 0 || (source && invalid)) && (
            <span className="mr-auto min-w-0 break-words text-destructive" role="alert">
              {missing.length
                ? t("cards.missing", { columns: missing.join(", ") })
                : t(failed ? "cards.failed" : badKey ? "cards.badKey" : "cards.invalid")}
            </span>
          )}
          <Button variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button
            onClick={() => void submit()}
            disabled={invalid || !!book || (!!refresh && !overwrite)}
          >
            {t("common.apply")}
          </Button>
        </div>
      </fieldset>
    </Modal>
  );
}
