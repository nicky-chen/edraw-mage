import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { useEditorActions } from "@/lib/editorActions";
import type { PageStats } from "@/lib/types/bindings/PageStats";

import { BigButton } from "./RibbonControls";
import { createPortal } from "react-dom";
import { ChevronDown, Type as SquareT, Image as ImageIcon, MoveUpRight } from "lucide-react";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { selectionCaps } from "@/lib/selectionCaps";
import { groupStatistics } from "@/lib/shapeStats";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

const EMPTY_TOTAL = { shapes: 0, connectors: 0, texts: 0, images: 0 };

/** 合计行：各页的图形 / 连接线 / 文本框 / 图片个数加起来。 */
function totalOf(stats: PageStats[]) {
  return stats.reduce(
    (total, page) => ({
      shapes: total.shapes + page.shapes,
      connectors: total.connectors + page.connectors,
      texts: total.texts + page.texts,
      images: total.images + page.images,
    }),
    EMPTY_TOTAL,
  );
}

function Detail({ items }: { items: RenderItem[] }) {
  const { t } = useTranslation();
  const [folded, setFolded] = useState<string[]>([]);
  const groups = groupStatistics(items);
  return (
    <div className="min-h-0 flex-1 space-y-2 overflow-auto rounded-lg bg-muted p-2">
      {groups.map(({ name, count, rows }) => {
        const open = !folded.includes(name);
        return (
          <div key={name} className="rounded-md bg-background px-4 py-1.5">
            <button
              type="button"
              className="flex h-8 w-full items-center gap-1 disabled:text-disabled"
              aria-expanded={open}
              disabled={!count}
              onClick={() => setFolded(open ? [...folded, name] : folded.filter((k) => k !== name))}
            >
              <ChevronDown size={12} className={open ? "" : "-rotate-90"} />
              {t(`shapeData.${name}`)}
              <span className="ml-auto">{t("shapeData.total", { n: count })}</span>
            </button>
            {open &&
              rows.map(({ item, n }) => (
                <div
                  key={item.id}
                  className="flex h-8 items-center justify-between pl-3"
                  title={item.shape ? t(`shape.${item.shape}`) : (item.stencil ?? undefined)}
                >
                  {item.kind === "text" ? (
                    <SquareT size={18} />
                  ) : item.kind === "image" ? (
                    <ImageIcon size={18} />
                  ) : item.kind === "connector" ? (
                    <MoveUpRight size={17} />
                  ) : (
                    <svg
                      aria-hidden
                      width="18"
                      height="18"
                      viewBox={`0 0 ${item.width} ${item.height}`}
                      className="overflow-visible"
                    >
                      <path
                        d={item.path ?? ""}
                        fill={item.fill ?? "none"}
                        stroke={item.stroke}
                        vectorEffect="non-scaling-stroke"
                      />
                      <path
                        d={item.detail_path ?? ""}
                        fill="none"
                        stroke={item.stroke}
                        vectorEffect="non-scaling-stroke"
                      />
                    </svg>
                  )}
                  <span>{n}</span>
                </div>
              ))}
          </div>
        );
      })}
    </div>
  );
}

export function ShapeStatsMenu() {
  const { t } = useTranslation();
  const { pageStats, scene } = useEditorActions();
  const [stats, setStats] = useState<PageStats[] | "loading" | "failed">("loading");
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState(false);
  const request = useRef(0);
  const selected = selectionCaps(scene).items;
  const items = selected.length ? selected : (scene?.items ?? []);
  const s = (id: string) => t(`ribbon.stats.${id}`);
  const total = totalOf(Array.isArray(stats) ? stats : []);
  const load = () => {
    setStats("loading");
    const seq = ++request.current;
    void pageStats().then(
      (next) => {
        if (seq === request.current) setStats(next);
      },
      () => {
        if (seq === request.current) setStats("failed");
      },
    );
  };
  const cell = "px-2 py-1 text-right tabular-nums";
  const close = () => {
    request.current++;
    setOpen(false);
  };
  return (
    <>
      <BigButton
        icon="statistics"
        searchCommand="advanced.shapeStats"
        label={t("ribbon.shapeStats")}
        onClick={(event) => {
          // WebKit 鼠标点击按钮不会自动聚焦，窗口关闭时仍应回到入口。
          event.currentTarget.focus({ preventScroll: true });
          setOpen(true);
          setSummary(false);
          load();
        }}
      />
      {open &&
        createPortal(
          <Modal
            centeredTitle
            title={t("shapeData.stats")}
            onClose={close}
            className="w-statistics-width h-dialog-h max-h-full max-w-full text-xs"
          >
            <div className="flex min-h-0 flex-1 flex-col px-6 pb-6">
              <div className="flex h-10 shrink-0 items-center">
                {summary
                  ? t("shapeData.summary")
                  : t(selected.length ? "shapeData.selectionTotal" : "shapeData.pageTotal", {
                      n: items.length,
                    })}
              </div>
              {!summary ? (
                <Detail items={items} />
              ) : stats === "loading" ? (
                <div
                  role="status"
                  className="flex flex-1 items-center justify-center text-muted-foreground"
                >
                  {t("shapeData.statsLoading")}
                </div>
              ) : stats === "failed" ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-3">
                  <span role="alert">{t("shapeData.statsFailed")}</span>
                  <Button size="sm" variant="outline" onClick={load}>
                    {t("shapeData.statsRetry")}
                  </Button>
                </div>
              ) : (
                <div className="min-h-0 flex-1 overflow-auto">
                  <table className="w-full border-collapse text-xs text-foreground">
                    <thead>
                      <tr>
                        {(["page", "shapes", "connectors", "texts"] as const).map((id) => (
                          <th
                            key={id}
                            scope="col"
                            className="px-2 py-1 text-right font-normal text-tertiary first:text-left"
                          >
                            {s(id)}
                          </th>
                        ))}
                        <th scope="col" className="px-2 py-1 text-right font-normal text-tertiary">
                          {t("image.stats")}
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {stats.map((page) => (
                        <tr key={page.index}>
                          <th scope="row" className="px-2 py-1 text-left font-normal">
                            {page.name}
                          </th>
                          <td className={cell}>{page.shapes}</td>
                          <td className={cell}>{page.connectors}</td>
                          <td className={cell}>{page.texts}</td>
                          <td className={cell}>{page.images}</td>
                        </tr>
                      ))}
                      <tr className="border-t border-border">
                        <th scope="row" className="px-2 py-1 text-left font-normal text-tertiary">
                          {s("total")}
                        </th>
                        <td className={cell}>{total.shapes}</td>
                        <td className={cell}>{total.connectors}</td>
                        <td className={cell}>{total.texts}</td>
                        <td className={cell}>{total.images}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              )}
              <footer className="mt-6 flex items-center justify-between">
                <Button variant="link" size="sm" onClick={() => setSummary(!summary)}>
                  {t(summary ? "shapeData.detail" : "shapeData.summary")}
                </Button>
                <Button size="sm" className="w-selection-action" onClick={close}>
                  {t("common.close")}
                </Button>
              </footer>
            </div>
          </Modal>,
          document.body,
        )}
    </>
  );
}
