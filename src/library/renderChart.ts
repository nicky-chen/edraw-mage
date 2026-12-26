import { init, use } from "echarts/core";
import {
  GaugeChart,
  RadarChart,
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  FunnelChart,
} from "echarts/charts";
import { RadarComponent, GridComponent, LegendComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import {
  defaultDisplay,
  chartValue,
  isHorizontal,
  isPercent,
  isRadar,
  chartData,
  encodeChart,
  isSingle,
  type ChartSpec,
} from "@/lib/chartSpec";

use([
  GaugeChart,
  RadarChart,
  RadarComponent,
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  FunnelChart,
  GridComponent,
  LegendComponent,
  SVGRenderer,
]);

export function renderChart(
  spec: ChartSpec,
  seriesName: (index: number) => string,
  highlight?: number,
): PickedImage {
  const parsed = chartData(spec);
  if (!parsed) throw new Error("Invalid data");
  const { rows, names, categories } = parsed;
  const { kind, legend, labels, stacked, display: d = defaultDisplay } = spec;
  const width = 640,
    height = 380;
  const chart = init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    const single = isSingle(kind);
    const left = legend.endsWith("Left");
    const right = legend.endsWith("Right");
    const centerX = left ? "60%" : right ? "40%" : "50%";
    const top = legend === "topCenter";
    const bottom = legend === "bottomCenter";
    const horizontal = isHorizontal(kind);
    const percent = isPercent(kind);
    const axis = {
      type: "category",
      data: categories,
      axisLine: { show: d.axisLine },
      axisTick: { show: d.axisLine },
      axisLabel: { show: d.axisLabels, hideOverlap: true },
    };
    const values = {
      type: "value",
      max: percent ? 100 : d.maximum || undefined,
      axisLine: { show: spec.display ? d.axisLine : false },
      splitLine: { show: d.grid },
      axisLabel: { show: d.axisLabels, formatter: (value: number) => chartValue(spec, value) },
    };
    const maximum = Math.max(...rows.flat());
    const gauges = () => {
      const row = rows[0];
      const cols = Math.min(row.length, 3);
      const count = Math.ceil(row.length / cols);
      return row.map((value, index) => ({
        type: "gauge",
        max: d.maximum || Math.max(100, maximum),
        center: [
          (((index % cols) + 0.5) * width) / cols,
          ((Math.floor(index / cols) + 0.5) * height) / count,
        ],
        radius: Math.min(width / cols, height / count) * 0.42,
        axisLine: { lineStyle: { width: 8 } },
        progress: { show: true, width: 8 },
        axisTick: { show: false },
        splitLine: { length: 5 },
        axisLabel: { show: row.length < 3, distance: 10 },
        itemStyle: { color: spec.colors[index] },
        pointer: { width: 4 },
        title: {
          offsetCenter: [0, "82%"],
          width: width / cols - 16,
          overflow: "truncate",
          fontSize: 14,
        },
        detail: {
          offsetCenter: [0, "49%"],
          formatter: (v: number) => chartValue(spec, v),
          fontSize: 16,
        },
        data: [{ value, name: categories[index] }],
      }));
    };
    const series = rows.map((row, i) => {
      const overrides = d.series[i];
      const markers = overrides ? { symbol: overrides.symbol, symbolSize: overrides.size } : {};
      const name = names[i] || seriesName(i + 1);
      const label = {
        show: labels !== "hidden",
        ...(percent || d.unit || d.grouping || (d.decimals ?? -1) >= 0
          ? { formatter: (p: { value: number }) => chartValue(spec, p.value) }
          : {}),
        position: single
          ? labels === "inside"
            ? "inside"
            : "outside"
          : labels === "hidden"
            ? "top"
            : labels,
        rotate: spec.angle,
        distance: spec.distance,
      };
      if (isRadar(kind))
        return {
          type: "radar",
          ...markers,
          name,
          label,
          data: [{ name, value: row }],
          areaStyle: kind === "outlineRadar" ? undefined : { opacity: 0.15 },
        };
      if (kind === "bubble")
        return {
          type: "scatter",
          symbol: overrides?.symbol ?? "circle",
          name,
          label,
          data: row.map((value) => ({
            value,
            symbolSize: Math.sqrt(value / maximum) * (overrides?.size ?? 42),
          })),
        };
      if (single) {
        const data = row.map((value, index) => ({ value, name: categories[index] }));
        if (kind === "funnel")
          return {
            type: "funnel",
            sort: "none",
            name,
            data,
            label,
            top: top ? 46 : 20,
            ...(left ? { left: 145 } : {}),
            right: right ? 145 : 55,
            bottom: bottom ? 50 : 20,
          };
        return {
          type: "pie",
          name,
          data,
          label: { ...label, formatter: "{b}: {d}%" },
          center: [centerX, bottom ? "44%" : top ? "56%" : "50%"],
          radius: kind === "ring" ? [String((72 * d.inner) / 100) + "%", "72%"] : "72%",
          roseType: kind === "rose" ? "area" : undefined,
        };
      }
      const actual =
        overrides && overrides.type !== "default" && !horizontal && !percent
          ? overrides.type
          : kind;
      const type =
        horizontal || ["bar", "stacked", "percentBar"].includes(actual)
          ? "bar"
          : actual === "scatter"
            ? "scatter"
            : "line";
      return {
        type,
        name,
        label,
        data: row,
        ...(type === "bar" ? { itemStyle: { borderRadius: d.round } } : markers),
        stack: (percent || stacked) && type !== "scatter" ? "total" : undefined,
        smooth: actual === "smooth",
        step: actual === "step" || actual === "stepArea" ? "middle" : undefined,
        areaStyle: actual === "area" || actual === "stepArea" ? {} : undefined,
      };
    });
    chart.setOption({
      animation: false,
      color: spec.colors,
      legend: {
        show: legend !== "hidden" && kind !== "gauge",
        orient: left || right ? "vertical" : "horizontal",
        ...(left || right
          ? {
              ...(left ? { left: 6 } : { right: 6 }),
              ...(legend.startsWith("bottom")
                ? { bottom: 6 }
                : { top: legend.startsWith("middle") ? "middle" : 6 }),
            }
          : top
            ? { left: "center", top: 4 }
            : { left: "center", bottom: 2 }),
      },
      ...(isRadar(kind)
        ? {
            radar: {
              shape: d.radarShape ? "circle" : "polygon",
              splitLine: { show: d.grid },
              splitArea: { show: d.grid },
              axisName: { show: d.axisLabels },
              axisLine: { show: d.axisLine },
              indicator: categories.map((name) => ({
                name,
                max: percent ? 100 : d.maximum || maximum * 1.1,
              })),
              center: [centerX, bottom ? "46%" : top ? "54%" : "50%"],
              radius: "66%",
            },
          }
        : single
          ? {}
          : {
              grid: {
                left: (d.yTitle ? 84 : 64) + (left ? 104 : 0),
                right: right ? 140 : 36,
                top: top ? 62 : 28,
                bottom: (bottom ? 68 : 42) + (d.xTitle ? 20 : 0),
                containLabel: true,
              },
              xAxis: {
                ...(horizontal ? values : axis),
                name: d.xTitle,
                nameLocation: "middle",
                nameGap: 32,
              },
              yAxis: {
                ...(horizontal ? axis : values),
                name: d.yTitle,
                nameLocation: "middle",
                nameGap: 55,
              },
            }),
      series:
        kind === "gauge"
          ? gauges()
          : highlight === undefined
            ? series
            : series.map((item, index) =>
                index === highlight
                  ? item
                  : {
                      ...item,
                      itemStyle: { ...("itemStyle" in item ? item.itemStyle : {}), opacity: 0.18 },
                      lineStyle: { opacity: 0.18 },
                      areaStyle:
                        "areaStyle" in item && item.areaStyle ? { opacity: 0.04 } : undefined,
                      label: { ...item.label, show: false },
                    },
              ),
    });
    const svg = chart
      .renderToSVGString()
      .replace(
        "</svg>",
        '<metadata id="local-chart-v1">' + encodeChart(spec) + "</metadata></svg>",
      );
    const bytes = new TextEncoder().encode(svg);
    return {
      name: kind + ".svg",
      mime: "image/svg+xml",
      width,
      height,
      data_url:
        "data:image/svg+xml;base64," +
        btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join("")),
    };
  } finally {
    chart.dispose();
  }
}
