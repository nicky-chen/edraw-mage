import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { createFileSink, fileStem, inlineAssetImages, rasterizePage } from "@/lib/export";
import { exportSvg, pagesRender } from "@/lib/ipc";
import { delimitedData, propertyTable, type DataScope } from "@/lib/shapeData";
import type { ShapeProperty } from "@/lib/types/bindings/ShapeProperty";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

const input = "h-8 min-w-0 flex-1 rounded-sm border border-border bg-background px-2";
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
  const [merge, setMerge] = useState(false);
  const [pictures, setPictures] = useState(false);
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
        const images: Uint8Array[] = [];
        if (pictures) {
          headers.push(d("picture"));
          for (const { item, page } of rows) {
            const svg = await exportSvg({ page, transparent: true, thumbnail: item.id });
            images.push(
              await rasterizePage(await inlineAssetImages(new TextDecoder().decode(svg)), 1),
            );
          }
        }
        const { officePackage } = await import("@/lib/officePackage");
        const xlsx = officePackage("xlsx", headers);
        xlsx.addTable(d("title"), values, images, Number(start));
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
    } catch {
      setError(d("failed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={d("export")} onClose={cancel} className="w-sheet-dialog max-h-full max-w-full">
      <form
        className="overflow-auto text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <fieldset className="space-y-4 p-5" disabled={busy}>
          <div className="flex flex-wrap items-center gap-4">
            <span>{d("scope")}</span>
            {(["selected", "page", "document"] as const).map((key) => (
              <label className="flex items-center gap-1" key={key}>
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
          <label className="flex items-center gap-3">
            {d("format")}
            <select
              className={input}
              value={extension}
              onChange={(e) => setExtension(e.target.value)}
            >
              <option value="xlsx">Excel (*.xlsx)</option>
              <option value="csv">CSV (*.csv)</option>
              <option value="txt">TXT (*.txt)</option>
            </select>
          </label>
          {book && (
            <>
              <div className="flex gap-5">
                {[false, true].map((v) => (
                  <label key={String(v)} className="flex items-center gap-2">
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
              <label className="flex items-center gap-3">
                {d("header")}
                <input
                  className={input}
                  type="number"
                  required
                  min="1"
                  max="1048575"
                  value={start}
                  onChange={(e) => setStart(e.target.value)}
                />
              </label>
            </>
          )}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={merge} onChange={(e) => setMerge(e.target.checked)} />
            {d("merge")}
          </label>
          {error && (
            <p role="alert" className="text-destructive">
              {error}
            </p>
          )}
        </fieldset>
        <footer className="flex justify-end gap-3 border-t border-border px-5 py-3">
          <Button type="submit" disabled={busy}>
            {busy ? d("busy") : t("common.confirm")}
          </Button>
          <Button variant="outline" disabled={busy} onClick={cancel}>
            {t("common.cancel")}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}
