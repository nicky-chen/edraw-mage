import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { createFileSink, ExportError, exportErrorMessage, fileStem, inlineAssetImages, rasterizePage } from "@/lib/export";
import { exportSvg, pagesRender } from "@/lib/ipc";
import { delimitedData, propertyTable, type DataScope } from "@/lib/shapeData";
import type { ShapeProperty } from "@/lib/types/bindings/ShapeProperty";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

const line = "flex h-8 items-center gap-2";
export function PropertyExport({
  scene,
  display,
  close,
}: {
  scene: SceneDto;
  display: (v: ShapeProperty) => string;
  close: () => void;
}) {
  const { t } = useTranslation();
  const d = (key: string) => t(`shapeData.${key}`);
  const ids = scene.selection?.ids ?? [];
  const [scope, setScope] = useState<DataScope>(ids.length ? "selected" : "page");
  const [extension, setExtension] = useState("xlsx");
  const [merge, setMerge] = useState(true);
  const [pictures, setPictures] = useState(true);
  const [custom, setCustom] = useState(false);
  const [file, setFile] = useState<File>();
  const [start, setStart] = useState("1");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const book = extension === "xlsx";
  const cancel = () => {
    if (!busy) close();
  };
  const submit = async () => {
    setError("");
    setBusy(true);
    try {
      const { headers, rows } = propertyTable(
        await pagesRender(),
        scene.page.id,
        ids,
        scope,
        merge,
        d,
        display,
      );
      if (!rows.length) {
        setError(d("noData"));
        return;
      }
      const values = rows.map((r) => r.cells);
      let data: Uint8Array<ArrayBuffer>;
      if (book) {
        if (custom && (!file || file.size > 5 * 1024 * 1024)) {
          setError(d("upload"));
          return;
        }
        const { officePackage, readPropertyTemplate } = await import("@/lib/officePackage");
        const table =
          custom && file
            ? await readPropertyTemplate(await file.arrayBuffer(), Number(start), headers, values)
            : { headers, values, prefix: [] };
        const images: Uint8Array[] = [];
        if (pictures) {
          table.headers.push(d("picture"));
          for (const { item, page } of rows) {
            const svg = await exportSvg({ page, transparent: true, thumbnail: item.id });
            images.push(
              await rasterizePage(await inlineAssetImages(new TextDecoder().decode(svg), page), 1),
            );
          }
        }
        const xlsx = officePackage("xlsx", table.headers);
        xlsx.addTable(d("title"), table.values, images, custom ? Number(start) : 1, table.prefix);
        data = await xlsx.finish();
      } else data = delimitedData([headers, ...values], extension === "csv" ? "," : "\t");
      const untitled = d("title");
      const sink = createFileSink({ untitled, filterName: (ext) => ext.toUpperCase() });
      if (
        await sink.open({
          stem: fileStem(scene.doc.title, untitled) + "-" + untitled,
          extension,
          data,
          number: null,
        })
      )
        close();
    } catch (error) {
      setError(error instanceof ExportError ? exportErrorMessage(error, (key) => t(key)) : d("failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      centeredTitle
      title={d("download")}
      onClose={cancel}
      className="w-statistics-width max-h-full max-w-full"
    >
      <form
        className="flex min-h-0 flex-col text-xs"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset
          disabled={busy}
          className="min-h-0 space-y-2 overflow-auto px-6"
          onChange={() => setError("")}
        >
          <div>
            <div className="flex h-8 items-center justify-between">
              {d("scope")}
              <select
                className="h-6 rounded-sm border border-border bg-background px-2"
                aria-label={d("format")}
                value={extension}
                onChange={(e) => setExtension(e.target.value)}
              >
                <option value="xlsx">Excel (*.xlsx)</option>
                <option value="csv">CSV (*.csv)</option>
                <option value="txt">TXT (*.txt)</option>
              </select>
            </div>
            {(["selected", "page", "document"] as const).map((key) => (
              <label className={line} key={key}>
                <input
                  type="radio"
                  disabled={key === "selected" && !ids.length}
                  checked={scope === key}
                  name="scope"
                  onChange={() => setScope(key)}
                />
                {d(key)}
              </label>
            ))}
          </div>
          {book && (
            <div>
              <div className={line}>{d("options")}</div>
              {[true, false].map((v) => (
                <label key={String(v)} className={line}>
                  <input
                    type="radio"
                    name="pictures"
                    checked={pictures === v}
                    onChange={() => setPictures(v)}
                  />
                  {d(v ? "pictures" : "plain")}
                </label>
              ))}
            </div>
          )}
          <div>
            <div className={line}>{d("combine")}</div>
            {[true, false].map((v) => (
              <label key={String(v)} className={line}>
                <input
                  type="radio"
                  name="merge"
                  checked={merge === v}
                  onChange={() => setMerge(v)}
                />
                {d(v ? "merge" : "no")}
              </label>
            ))}
          </div>
          {book && (
            <div>
              <div className={line}>{d("template")}</div>
              {[false, true].map((v) => (
                <label key={String(v)} className={line}>
                  <input
                    type="radio"
                    name="template"
                    checked={custom === v}
                    onChange={() => setCustom(v)}
                  />
                  {d(v ? "custom" : "default")}
                </label>
              ))}
              {custom && (
                <>
                  <div className="flex items-center justify-between gap-3 py-2">
                    <label className="min-w-0 flex-1 cursor-pointer truncate text-primary">
                      {file?.name ?? d("upload")}
                      <input
                        className="sr-only"
                        type="file"
                        accept=".xlsx"
                        aria-label={d("upload")}
                        onChange={(e) => setFile(e.target.files?.[0])}
                      />
                    </label>
                    <label className={line}>
                      {d("header")}
                      <input
                        className="h-7 w-16 rounded-sm border border-border bg-background px-2"
                        type="number"
                        required
                        min="1"
                        max="1000"
                        value={start}
                        onChange={(e) => setStart(e.target.value)}
                      />
                    </label>
                  </div>
                  <p className="text-muted-foreground">{d("hint")}</p>
                </>
              )}
            </div>
          )}
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </fieldset>
        <footer className="flex justify-end gap-4 px-6 pb-6 pt-4">
          <Button
            size="sm"
            variant="secondary"
            className="w-selection-action"
            disabled={busy}
            onClick={cancel}
          >
            {t("common.cancel")}
          </Button>
          <Button size="sm" className="min-w-selection-action" type="submit" disabled={busy}>
            {busy ? d("busy") : t("common.confirm")}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
