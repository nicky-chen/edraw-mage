import { useTranslation } from "react-i18next";
import { chartLabelKey, type ChartKind } from "@/lib/chartSpec";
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
export function ChartShelf({
  matches,
  open,
}: {
  matches: (s: string) => boolean;
  open: (kind: ChartKind) => void;
}) {
  const { t } = useTranslation();
  const groups = families.map((group) =>
    group.filter(
      (k) => matches(t(chartLabelKey(k))) || matches(t(chartLabelKey(group[0]))) || matches(k),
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
              <h3 className="py-2 font-medium">{t(chartLabelKey(families[i][0]))}</h3>
              <div className="grid grid-cols-3 gap-1">
                {group.map((kind) => {
                  const Glyph = chartSamples[kind];
                  const name = t(chartLabelKey(kind));
                  return (
                    <button
                      key={kind}
                      data-material-action=""
                      data-chart-kind={kind}
                      title={name}
                      className="flex min-w-0 flex-col items-center gap-1 rounded-sm p-1 hover:bg-accent"
                      onClick={() => open(kind)}
                    >
                      <Glyph size={28} className="text-primary" aria-hidden />
                      <span className="w-full truncate">{name}</span>
                    </button>
                  );
                })}
              </div>
            </section>
          ),
      )}
    </div>
  );
}
