import { useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import type { ImageContent } from "@/lib/imageAssets";
import { chartSheet, type ChartSpec } from "@/lib/chartSpec";
import { ChartGrid } from "./ChartGrid";
import { chartRenderer } from "./chartRenderer";

export function ChartDataPanel({
  spec,
  save,
  close,
}: {
  spec: ChartSpec;
  save: (image: ImageContent) => Promise<void>;
  close: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [failed, fail] = useState(false);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const name = (index: number) => t("chartEdit.name", { index });
  const initial = chartSheet(spec, t("chartEdit.categories"), name);
  async function finish(next?: ChartSpec) {
    if (!next) return close();
    if (busy) return;
    setBusy(true);
    fail(false);
    try {
      const { renderChart } = await chartRenderer();
      if (mounted.current) await save(renderChart(next, name));
    } catch {
      fail(true);
    } finally {
      setBusy(false);
    }
  }
  if (!initial) return null;
  return (
    <aside
      data-editor-panel="chart"
      className="flex w-right-panel max-w-full shrink-0 flex-col overflow-auto border-l border-border bg-background text-menu"
      aria-label={t("chartEdit.edit")}
    >
      <div className="flex items-center justify-between p-3">
        <h3 className="font-semibold">{t("chartEdit.edit")}</h3>
        <button
          type="button"
          className="rounded-md p-1 hover:bg-accent"
          aria-label={t("common.close")}
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      {failed && (
        <p role="alert" className="px-3 text-destructive">
          {t("insertMenu.failed")}
        </p>
      )}
      <fieldset disabled={busy} className="flex min-w-0 flex-1 flex-col">
        <ChartGrid docked spec={spec} initial={initial} finish={finish} />
      </fieldset>
    </aside>
  );
}
