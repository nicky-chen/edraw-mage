import { useTranslation } from "react-i18next";
import { useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useImageAsset } from "@/lib/imageSources";
import {
  readChart,
  specialized,
  chartData,
  isRadar,
  chartValue,
  chartSeriesLabels,
  isSingle,
} from "@/lib/chartSpec";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { itemTransform } from "@/rendering/SvgScene";

// 仅复用图表渲染器已写入的点轮廓和行列序号，绝不挂载原 SVG 或它的属性集合。
function pointShapes(url: string | undefined, fallback: (index: number) => string) {
  const spec = readChart(url);
  if (!url || !spec || specialized(spec.kind)) return [];
  const data = chartData(spec);
  if (!data) return [];
  const xml = atob(url.slice(url.indexOf(",") + 1));
  if (/<!doctype|<!entity/i.test(xml)) return [];
  const svg = new DOMParser().parseFromString(xml, "image/svg+xml");
  const names = chartSeriesLabels(data.names, data.rows.length, fallback);
  const categories = isSingle(spec.kind)
    ? chartSeriesLabels(data.categories, data.categories.length, String)
    : data.categories;
  const counters = new Map<number, number>();
  const shapes = [];
  for (const node of svg.querySelectorAll("path[ecmeta_data_index],polygon[ecmeta_data_index]")) {
    if (node.getAttribute("ecmeta_ssr_type") !== "chart" || shapes.length >= 2048) continue;
    const renderedSeries = Number(node.getAttribute("ecmeta_series_index"));
    const series: number = spec.kind === "gauge" ? 0 : renderedSeries;
    const index =
      spec.kind === "gauge"
        ? renderedSeries
        : isRadar(spec.kind)
          ? (counters.get(series) ?? 0)
          : Number(node.getAttribute("ecmeta_data_index"));
    counters.set(series, index + 1);
    const val = data.rows[series]?.[index];
    if (!Number.isFinite(val)) continue;
    const d = node.getAttribute("d");
    const points = node.getAttribute("points");
    const transform = node.getAttribute("transform") ?? undefined;
    if (transform && !/^matrix\([0-9eE.,+\s-]+\)$/.test(transform)) continue;
    if (!(d || points) || (d ?? points ?? "").length > 8192) continue;
    const label = [
      data.rows.length > 1 ? names[series] : data.names[series],
      categories[index],
      chartValue(spec, val, series),
    ]
      .filter(Boolean)
      .join(" · ");
    shapes.push({ d, points, transform, label });
  }
  return shapes;
}

export function ChartPoints({ item }: { item: RenderItem }) {
  const asset = useImageAsset(item.href);
  const { t } = useTranslation();
  const shapes = useMemo(
    () => pointShapes(asset?.data_url, (index) => t("chartEdit.name", { index })),
    [asset, t],
  );
  const [tip, setTip] = useState<{ x: number; y: number; label: string }>();
  if (!shapes.length) return null;
  return (
    <g
      transform={itemTransform(item, true)}
      data-canvas="chart-points"
      onPointerLeave={() => setTip(undefined)}
    >
      <svg width={item.width} height={item.height} viewBox="0 0 640 380" preserveAspectRatio="none">
        {shapes.map(({ d, points, transform, label }, i) => {
          const show = (e: React.PointerEvent) => setTip({ x: e.clientX, y: e.clientY, label });
          const attrs = {
            "data-element-id": item.id,
            "aria-label": label,
            transform,
            strokeWidth: 5,
            vectorEffect: "non-scaling-stroke",
            className:
              "fill-transparent stroke-transparent hover:fill-primary/20 hover:stroke-primary/50",
            onPointerMove: show,
            onPointerEnter: show,
          };
          return d ? (
            <path key={i} d={d} {...attrs} />
          ) : (
            <polygon key={i} points={points ?? ""} {...attrs} />
          );
        })}
      </svg>
      {tip &&
        createPortal(
          <span
            role="tooltip"
            className="pointer-events-none fixed z-50 max-w-56 select-none truncate rounded-md border bg-background px-3 py-2 text-xs"
            style={{
              left: Math.max(4, Math.min(window.innerWidth - 230, tip.x + 12)),
              top: Math.max(4, tip.y - 42),
            }}
          >
            {tip.label}
          </span>,
          document.body,
        )}
    </g>
  );
}
