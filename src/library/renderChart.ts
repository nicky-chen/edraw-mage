import { specialOptions } from "./specialCharts";
import { init, use } from "echarts/core";
import {
  GaugeChart,
  BoxplotChart,
  CandlestickChart,
  HeatmapChart,
  SankeyChart,
  SunburstChart,
  RadarChart,
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  FunnelChart,
} from "echarts/charts";
import {
  VisualMapComponent,
  TitleComponent,
  RadarComponent,
  GridComponent,
  LegendComponent,
} from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import {
  defaultDisplay,
  specialized,
  chartValue,
  chartSeriesLabels,
  chartColor,
  usesRightAxis,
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
  BoxplotChart,
  CandlestickChart,
  HeatmapChart,
  SankeyChart,
  SunburstChart,
  RadarChart,
  RadarComponent,
  VisualMapComponent,
  BarChart,
  LineChart,
  PieChart,
  ScatterChart,
  FunnelChart,
  GridComponent,
  TitleComponent,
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
    const seriesLabels = chartSeriesLabels(names, rows.length, seriesName);
    const categoryLabels = single
      ? chartSeriesLabels(categories, categories.length, String)
      : categories;
    const left = legend.endsWith("Left");
    const right = legend.endsWith("Right");
    const centerX = left ? "60%" : right ? "40%" : "50%";
    const top = legend === "topCenter";
    const bottom = legend === "bottomCenter";
    const horizontal = isHorizontal(kind);
    const percent = isPercent(kind);
    const header = d.title?.trim() ? 34 : 0;
    const plotHeight = height - header;
    const centerY = (ratio: number) => header + plotHeight * ratio;
    const maximum = Math.max(...rows.flat());
    const divisions = d.splits ? { splitNumber: d.splits } : {};
    const rightIndex = rows.findIndex((_, i) => usesRightAxis(spec, i));
    const hasLeft = rows.some((_, i) => !usesRightAxis(spec, i));
    const min = percent ? 0 : (d.minimum ?? 0);
    const max = percent ? 100 : d.maximum || (min >= maximum ? min + 1 : undefined);
    const axis = {
      type: "category",
      data: categories,
      axisLine: { show: d.axisLine },
      axisTick: { show: d.ticks ?? d.axisLine },
      axisLabel: { show: d.axisLabels, hideOverlap: true },
    };
    function valueAxis(secondary: boolean) {
      const low = secondary ? (d.rightMinimum ?? 0) : min;
      const high = secondary ? d.rightMaximum : percent ? 100 : d.maximum;
      const data = rows.filter((_, index) => usesRightAxis(spec, index) === secondary);
      // 手动抬高下限时，自动上限仍须容纳叠加后的总值。
      const peak =
        stacked && data.length
          ? Math.max(...data[0].map((_, i) => data.reduce((sum, row) => sum + row[i], 0)))
          : Math.max(...data.flat());
      const ceiling = high || (low >= peak ? low + 1 : undefined);
      return {
        type: "value",
        min: low,
        max: ceiling,
        ...divisions,
        ...(ceiling && d.splits ? { interval: (ceiling - low) / d.splits } : {}),
        ...(d.ticks !== undefined ? { axisTick: { show: d.ticks } } : {}),
        axisLine: { show: spec.display ? d.axisLine : false },
        splitLine: { show: d.grid && (!secondary || !hasLeft) },
        axisLabel: {
          show: d.axisLabels,
          formatter: (value: number) => chartValue(spec, value, secondary ? rightIndex : undefined),
        },
      };
    }
    const values = valueAxis(false);
    const primaryY = {
      ...(horizontal ? axis : values),
      name: d.yTitle,
      nameLocation: "middle",
      nameGap: 55,
    };
    const yAxis =
      rightIndex < 0
        ? primaryY
        : [
            ...(hasLeft ? [{ ...primaryY, position: "left" }] : []),
            {
              ...valueAxis(true),
              position: "right",
              name: d.rightTitle ?? "",
              nameLocation: "middle",
              nameGap: 55,
            },
          ];
    const gauges = () => {
      const row = rows[0];
      const cols = Math.min(row.length, 3);
      const count = Math.ceil(row.length / cols);
      return row.map((value, index) => ({
        type: "gauge",
        min,
        max: d.maximum || Math.max(100, maximum, min + 1),
        ...divisions,
        center: [
          (((index % cols) + 0.5) * width) / cols,
          centerY((Math.floor(index / cols) + 0.5) / count),
        ],
        radius: Math.min(width / cols, plotHeight / count) * 0.42,
        axisLine: { lineStyle: { width: 8 } },
        progress: { show: true, width: 8 },
        axisTick: { show: false },
        splitLine: { length: 5 },
        axisLabel: { show: row.length < 3, distance: 10 },
        itemStyle: { color: chartColor(spec, parsed.indices[index]) },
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
        data: [{ value, name: categoryLabels[index] }],
      }));
    };
    const series = rows.map((row, i) => {
      const overrides = d.series[i];
      const lineStyle = {
        ...(overrides?.lineWidth ? { width: overrides.lineWidth } : {}),
        ...(overrides?.lineStyle ? { type: overrides.lineStyle } : {}),
      };
      const secondary = usesRightAxis(spec, i);
      const yAxisIndex = secondary && hasLeft ? 1 : 0;
      const markers = overrides ? { symbol: overrides.symbol, symbolSize: overrides.size } : {};
      const name = seriesLabels[i];
      const label = {
        show: labels !== "hidden",
        ...(percent || d.unit || d.rightUnit || d.grouping || (d.decimals ?? -1) >= 0
          ? { formatter: (p: { value: number }) => chartValue(spec, p.value, i) }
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
          lineStyle,
          ...markers,
          name,
          label,
          data: [{ name, value: row }],
          areaStyle: kind === "outlineRadar" ? undefined : { opacity: 0.15 },
        };
      if (kind === "bubble")
        return {
          type: "scatter",
          yAxisIndex,
          symbol: overrides?.symbol ?? "circle",
          name,
          label,
          data: row.map((value) => ({
            value,
            symbolSize: Math.sqrt(value / maximum) * (overrides?.size ?? 42),
          })),
        };
      if (single) {
        const data = row.map((value, index) => ({
          value,
          name: categoryLabels[index],
          itemStyle: { color: chartColor(spec, parsed.indices[index]) },
        }));
        if (kind === "funnel")
          return {
            type: "funnel",
            sort: "none",
            name,
            data,
            label,
            top: header + (top ? 46 : 20),
            ...(left ? { left: 145 } : {}),
            right: right ? 145 : 55,
            bottom: bottom ? 50 : 20,
          };
        return {
          type: "pie",
          name,
          data,
          label: {
            ...label,
            formatter: ({
              name,
              value,
              percent,
            }: {
              name: string;
              value: number;
              percent: number;
            }) => {
              const formatted = chartValue(spec, value);
              const share = String(percent) + "%";
              switch (d.sliceLabel) {
                case "category":
                  return name;
                case "value":
                  return formatted;
                case "nameValue":
                  return name + ": " + formatted;
                case "share":
                  return share;
                default:
                  return name + ": " + share;
              }
            },
          },
          center: [centerX, centerY(bottom ? 0.44 : top ? 0.56 : 0.5)],
          radius:
            kind === "ring"
              ? [(plotHeight * 0.36 * d.inner) / 100, plotHeight * 0.36]
              : plotHeight * 0.36,
          roseType: kind === "rose" ? (d.roseType ?? "area") : undefined,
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
        yAxisIndex,
        name,
        label,
        data: row,
        ...(type === "bar"
          ? {
              itemStyle: { borderRadius: d.round },
              ...(d.categoryGap !== undefined && { barCategoryGap: d.categoryGap + "%" }),
              ...(d.seriesGap !== undefined && { barGap: d.seriesGap + "%" }),
            }
          : markers),
        ...(type === "line" && { lineStyle }),
        stack:
          (percent || stacked) && type !== "scatter" ? (secondary ? "right" : "total") : undefined,
        smooth: actual === "smooth",
        step: actual === "step" || actual === "stepArea" ? "middle" : undefined,
        areaStyle: actual === "area" || actual === "stepArea" ? {} : undefined,
      };
    });
    const base = {
      animation: false,
      color: spec.colors,
      backgroundColor: d.background,
      ...(header && {
        title: {
          text: d.title,
          left: "center",
          top: 2,
          textStyle: { width: width - 32, overflow: "truncate", fontSize: 18, color: d.titleColor },
        },
      }),
    };
    if (specialized(kind)) {
      chart.setOption({ ...base, ...specialOptions(spec, rows, categories, seriesLabels, header) });
    } else
      chart.setOption({
        ...base,
        legend: {
          show: legend !== "hidden" && kind !== "gauge",
          orient: left || right ? "vertical" : "horizontal",
          ...(left || right
            ? {
                ...(left ? { left: 6 } : { right: 6 }),
                ...(legend.startsWith("bottom")
                  ? { bottom: 6 }
                  : { top: legend.startsWith("middle") ? "middle" : header + 6 }),
              }
            : top
              ? { left: "center", top: header + 4 }
              : { left: "center", bottom: 2 }),
        },
        ...(isRadar(kind)
          ? {
              radar: {
                ...divisions,
                shape: d.radarShape ? "circle" : "polygon",
                splitLine: { show: d.grid },
                splitArea: { show: d.grid },
                axisName: { show: d.axisLabels },
                axisLine: { show: d.axisLine },
                indicator: categories.map((name) => ({
                  name,
                  min,
                  max: max ?? maximum * 1.1,
                })),
                center: [centerX, centerY(bottom ? 0.46 : top ? 0.54 : 0.5)],
                radius: plotHeight * 0.33,
              },
            }
          : single
            ? {}
            : {
                grid: {
                  left: (d.yTitle ? 84 : 64) + (left ? 104 : 0),
                  right: (right ? 140 : 36) + (rightIndex >= 0 && d.rightTitle ? 40 : 0),
                  top: header + (top ? 62 : 28),
                  bottom: (bottom ? 68 : 42) + (d.xTitle ? 20 : 0),
                  containLabel: true,
                },
                xAxis: {
                  ...(horizontal ? values : axis),
                  name: d.xTitle,
                  nameLocation: "middle",
                  nameGap: 32,
                },
                yAxis,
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
                        itemStyle: {
                          ...("itemStyle" in item ? item.itemStyle : {}),
                          opacity: 0.18,
                        },
                        lineStyle: {
                          ...("lineStyle" in item ? item.lineStyle : {}),
                          opacity: 0.18,
                        },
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
