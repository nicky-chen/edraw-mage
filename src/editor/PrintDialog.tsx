import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronLeft, ChevronRight, Printer } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { pagesRender, exportSvg } from "@/lib/ipc";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import { PrintedPage, PrintSheet, type PrintPage } from "./PrintSheet";

type Scope = "all" | "current" | "pages" | "selection";
type Current = Pick<PageSummary, "id" | "index">;

// 直接使用引擎计算的选区墨迹边界。保留完整渲染项，连接到未选图形的线仍沿原路线。
async function selectionPage(page: PrintPage, ids: string[]): Promise<PrintPage> {
  const bytes = await exportSvg({ page: page.index, selection: ids, transparent: true });
  const root = new DOMParser().parseFromString(
    new TextDecoder().decode(bytes),
    "image/svg+xml",
  ).documentElement;
  const crop = root.getAttribute("viewBox");
  const width = Number(root.getAttribute("width"));
  const height = Number(root.getAttribute("height"));
  const selected = new Set(ids);
  const items = page.items.filter((item) => selected.has(item.id));
  if (!crop || !(width > 0 && height > 0) || items.length !== ids.length || !items.length)
    throw new Error();
  return {
    id: page.id,
    name: page.name,
    index: page.index,
    width,
    height,
    crop,
    items,
    background: null,
    decorations: [],
    steps: [],
  };
}

export function PrintDialog({
  current,
  selection,
  onClose,
}: {
  current: Current;
  selection?: string[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [scope, setScope] = useState<Scope>("all");
  const [picked, setPicked] = useState([current.id]);
  const [offset, setOffset] = useState(0);
  const [pages, setPages] = useState<PrintPage[]>();
  const [crop, setCrop] = useState<PrintPage>();
  const [error, setError] = useState("");
  const [job, setJob] = useState<PrintPage[]>();
  const [originalIds] = useState(() => selection?.slice() ?? []);

  useEffect(() => {
    let active = true;
    void pagesRender(true)
      .then((result) => {
        if (!active) return;
        if (result[current.index]?.id !== current.id) throw new Error(t("export.printChanged"));
        setPages(result);
      })
      .catch((reason: unknown) => {
        if (active) setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => {
      active = false;
    };
  }, [current.id, current.index, t]);

  const here = pages?.[current.index];
  // 只将引擎允许打印的图元交给选区裁切，避免被排除的图层撑大纸张。
  const ids = useMemo(() => {
    if (!originalIds.length || !here) return [];
    const printable = new Set(here.items.map((item) => item.id));
    return originalIds.filter((id) => printable.has(id));
  }, [originalIds, here]);
  useEffect(() => {
    if (scope !== "selection" || !here || crop) return;
    let active = true;
    void selectionPage(here, ids)
      .then((page) => {
        if (active) setCrop(page);
      })
      .catch(() => {
        if (active) setError(t("export.printChanged"));
      });
    return () => {
      active = false;
    };
  }, [scope, here, crop, ids, t]);

  const targets =
    scope === "selection"
      ? crop
        ? [crop]
        : []
      : scope === "current"
        ? here
          ? [here]
          : []
        : scope === "pages"
          ? (pages ?? []).filter((page) => picked.includes(page.id))
          : (pages ?? []);
  const preview = targets[offset];
  const options = [
    ["all", "export.scopeAll"],
    ["current", "export.scopeCurrent"],
    ["pages", "export.scopePages"],
    ["selection", "export.scopeSelection"],
  ] as const;

  return (
    <>
      <Modal
        title={t("qat.fileMenu.print")}
        onClose={onClose}
        className="w-dialog-w max-w-full max-h-full"
      >
        <div className="flex min-h-0 overflow-auto">
          <fieldset disabled={!!job || !pages} className="flex w-64 shrink-0 flex-col gap-1 p-4">
            <legend className="float-left mb-2 text-sm font-medium">{t("export.scope")}</legend>
            {options.map(([value, label]) => (
              <label
                key={value}
                className="flex min-h-8 items-center gap-2 rounded-md px-2 text-sm hover:bg-secondary has-[:checked]:bg-accent has-[:disabled]:text-disabled"
              >
                <input
                  type="radio"
                  name="print-scope"
                  className="accent-primary"
                  checked={scope === value}
                  disabled={value === "selection" && !ids.length}
                  onChange={() => {
                    setScope(value);
                    setOffset(0);
                    setError("");
                  }}
                />
                {t(label)}
              </label>
            ))}
            {scope === "pages" && (
              <div
                role="group"
                aria-label={t("export.scopePages")}
                className="mt-2 max-h-40 overflow-auto rounded-md border border-border p-1"
              >
                {pages?.map((page) => (
                  <label
                    key={page.id}
                    className="flex items-center gap-2 rounded-sm px-2 py-1 text-xs hover:bg-secondary"
                  >
                    <input
                      type="checkbox"
                      className="accent-primary"
                      checked={picked.includes(page.id)}
                      onChange={(event) => {
                        const on = event.currentTarget.checked;
                        setPicked((old) =>
                          on ? [...old, page.id] : old.filter((id) => id !== page.id),
                        );
                        setOffset(0);
                        setError("");
                      }}
                    />
                    <span className="truncate">
                      {page.index + 1} · {page.name}
                    </span>
                  </label>
                ))}
              </div>
            )}
          </fieldset>
          <div className="flex min-h-80 min-w-0 flex-1 flex-col items-center justify-center gap-3 bg-secondary p-4">
            {job ? (
              <span role="status">{t("rail.loading")}</span>
            ) : preview ? (
              <>
                <div className="flex h-64 w-full items-center justify-center">
                  <div
                    role="img"
                    aria-label={t("export.printPreview")}
                    className="max-h-full max-w-full bg-white outline outline-1 outline-border"
                    style={{
                      aspectRatio: preview.width / preview.height,
                      width: `min(100%, ${(preview.width / preview.height) * 16}rem)`,
                    }}
                  >
                    <PrintedPage key={preview.id} page={preview} />
                  </div>
                </div>
                <div className="flex max-w-full items-center justify-center gap-2">
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("editor.slideshow.prev")}
                    disabled={!offset}
                    onClick={() => setOffset(offset - 1)}
                  >
                    <ChevronLeft size={16} />
                  </Button>
                  <span className="truncate text-xs" aria-live="polite">
                    {scope === "selection" ? t("export.scopeSelection") : preview.name} ·{" "}
                    {offset + 1} / {targets.length}
                  </span>
                  <Button
                    variant="ghost"
                    size="icon"
                    aria-label={t("editor.slideshow.next")}
                    disabled={offset + 1 >= targets.length}
                    onClick={() => setOffset(offset + 1)}
                  >
                    <ChevronRight size={16} />
                  </Button>
                </div>
              </>
            ) : (
              !error && (
                <span role="status" className="text-sm">
                  {t(scope === "pages" ? "export.choosePages" : "rail.loading")}
                </span>
              )
            )}
          </div>
        </div>
        <div className="flex min-h-12 items-center justify-end gap-2 border-t border-border px-4 py-2">
          {error && (
            <span role="alert" className="mr-auto break-all text-xs text-destructive">
              {error}
            </span>
          )}
          <Button variant="secondary" onClick={onClose}>
            {t("common.cancel")}
          </Button>
          <Button
            disabled={!preview || !!job}
            onClick={() => {
              setError("");
              setJob(targets);
            }}
          >
            <Printer size={16} />
            {t("qat.fileMenu.print")}
          </Button>
        </div>
      </Modal>
      {job && (
        <PrintSheet
          pages={job}
          onClose={onClose}
          onError={(message) => {
            setJob(undefined);
            setError(message);
          }}
        />
      )}
    </>
  );
}
