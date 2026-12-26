import { useTranslation } from "react-i18next";
import { useEffect, useState } from "react";
import { chartRenderer } from "./chartRenderer";
import { draggableMaterial } from "./materialDrag";
import type { Point } from "@/lib/types/bindings/Point";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import { sampleChart, chartLabelKey, type ChartKind } from "@/lib/chartSpec";
import {
  ChartBarStacked,
  Gauge,
  ChartCandlestick,
  ChartNoAxesGantt,
  Grid3X3,
  Workflow,
  Orbit,
  ChartBarIncreasing,
  ChartColumn,
  ChartLine,
  ChartPie,
  ChartScatter,
  ChartArea,
  ChartColumnStacked,
  ChartBar,
  ChartSpline,
  ChartNetwork,
  ChartBarDecreasing,
  Donut,
} from "lucide-react";
export const chartSamples = {
  bar: ChartColumn,
  line: ChartLine,
  pie: ChartPie,
  ring: Donut,
  rose: ChartPie,
  funnel: ChartBarDecreasing,
  area: ChartArea,
  stacked: ChartColumnStacked,
  horizontal: ChartBar,
  smooth: ChartSpline,
  step: ChartLine,
  radar: ChartNetwork,
  stackedHorizontal: ChartBarStacked,
  stepArea: ChartArea,
  outlineRadar: ChartNetwork,
  percentBar: ChartColumnStacked,
  percentHorizontal: ChartBarStacked,
  percentLine: ChartLine,
  percentRadar: ChartNetwork,
  gauge: Gauge,
  boxplot: ChartNoAxesGantt,
  candlestick: ChartCandlestick,
  heatmap: Grid3X3,
  sankey: Workflow,
  sunburst: Orbit,
  waterfall: ChartBarIncreasing,

  bubble: ChartScatter,
  scatter: ChartScatter,
};

const families: ChartKind[][] = [
  ["bar", "stacked", "percentBar"],
  ["horizontal", "stackedHorizontal", "percentHorizontal"],
  ["line", "step", "smooth", "percentLine"],
  ["area", "stepArea"],
  ["scatter", "bubble"],
  ["radar", "outlineRadar", "percentRadar"],
  ["pie", "ring", "rose"],
  ["gauge"],
  ["funnel"],
  ["boxplot"],
  ["candlestick"],
  ["heatmap"],
  ["sankey"],
  ["sunburst"],
  ["waterfall"],
];
export type InsertChart = (image: PickedImage, at?: Point) => void;
function tileKey(kind: ChartKind) {
  return kind === "bar"
    ? "chartEdit.clusterColumn"
    : kind === "horizontal"
      ? "chartEdit.clusterBar"
      : chartLabelKey(kind);
}
function Sample({ kind, insert }: { kind: ChartKind; insert: InsertChart }) {
  const { t } = useTranslation();
  const [image, setImage] = useState<PickedImage>();
  const [failed, fail] = useState(false);
  const name = t(tileKey(kind));
  useEffect(() => {
    let active = true;
    // 延后绘制以便切换页面和搜索时能取消尚未渲染的缩略图。
    const timer = window.setTimeout(() => {
      void chartRenderer()
        .then(({ renderChart }) => {
          if (!active) return;
          const spec = sampleChart(kind);
          if (kind === "bar" || kind === "horizontal") spec.data += "\n15 14 9 17 22 16";
          if (kind === "stacked") {
            spec.data = "55 55 55\n45 45 45\n95 95 95";
            spec.names = "Series1,Series2,Series3";
            spec.categories = "Category1,Category2,Category3";
          }
          setImage(renderChart(spec, (index) => t("chartEdit.name", { index })));
        })
        .catch(() => {
          if (active) fail(true);
        });
    }, 0);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [kind, t]);
  const Glyph = chartSamples[kind];
  return (
    <button
      type="button"
      data-material-action=""
      data-chart-kind={kind}
      data-preview-name={image ? name : undefined}
      aria-label={name}
      aria-busy={!image && !failed}
      disabled={!image}
      className="group flex min-w-0 flex-col gap-1.5 rounded-md text-left focus-visible:ring-1 focus-visible:ring-primary"
      {...(image ? draggableMaterial((at) => insert(image, at)) : {})}
      onClick={() => image && insert(image)}
    >
      <span className="flex h-20 w-full items-center justify-center rounded-md border border-border bg-background p-1 group-hover:border-primary group-hover:bg-accent">
        {image ? (
          <img
            src={image.data_url}
            alt=""
            draggable={false}
            className="h-full w-full object-contain"
          />
        ) : (
          <Glyph size={28} className="text-tertiary" aria-hidden />
        )}
      </span>
      <span className="w-full truncate">{failed ? t("insertMenu.failed") : name}</span>
    </button>
  );
}
export function ChartShelf({
  matches,
  open,
}: {
  matches: (s: string) => boolean;
  open: InsertChart;
}) {
  const { t } = useTranslation();
  const groups = families.map((group) =>
    group.filter(
      (k) =>
        matches(t(tileKey(k))) ||
        matches(t(chartLabelKey(k))) ||
        matches(t(chartLabelKey(group[0]))) ||
        matches(k),
    ),
  );
  if (!groups.some((g) => g.length))
    return (
      <p role="status" className="text-center text-tertiary">
        {t("rail.empty")}
      </p>
    );
  return (
    <div role="group" aria-label={t("insertMenu.chartType")}>
      {groups.map(
        (group, i) =>
          group.length > 0 && (
            <section key={i}>
              <h3 className="py-4 font-semibold">{t(chartLabelKey(families[i][0]))}</h3>
              <div className="grid grid-cols-2 gap-x-2 gap-y-4">
                {group.map((kind) => (
                  <Sample key={kind} kind={kind} insert={open} />
                ))}
              </div>
            </section>
          ),
      )}
    </div>
  );
}
