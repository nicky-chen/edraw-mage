import { init, use } from "echarts/core";
import {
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
import { defaultDisplay, chartData, encodeChart, isSingle, type ChartSpec } from "@/lib/chartSpec";

use([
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
    const side = legend === "topRight" || legend === "middleRight";
    const top = legend === "topCenter";
    const bottom = legend === "bottomCenter";
    const horizontal = kind === "horizontal";
    const axis = {
      type: "category",
      data: categories,
      axisLine: { show: d.axisLine },
      axisTick: { show: d.axisLine },
      axisLabel: { show: d.axisLabels, hideOverlap: true },
    };
    const values = {
      type: "value",
      max: d.maximum || undefined,
      axisLine: { show: spec.display ? d.axisLine : false },
      splitLine: { show: d.grid },
      axisLabel: { show: d.axisLabels, formatter: (value: number) => String(value) + d.unit },
    };
    const maximum = Math.max(...rows.flat());
    const series = rows.map((row, i) => {
      const overrides = d.series[i];
      const markers = overrides ? { symbol: overrides.symbol, symbolSize: overrides.size } : {};
      const name = names[i] || seriesName(i + 1);
      const label = {
        show: labels !== "hidden",
        ...(d.unit ? { formatter: (p: { value: number }) => String(p.value) + d.unit } : {}),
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
      if (kind === "radar")
        return {
          type: "radar",
          ...markers,
          name,
          label,
          data: [{ name, value: row }],
          areaStyle: { opacity: 0.15 },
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
            right: side ? 145 : 55,
            bottom: bottom ? 50 : 20,
          };
        return {
          type: "pie",
          name,
          data,
          label: { ...label, formatter: "{b}: {d}%" },
          center: [side ? "40%" : "50%", bottom ? "44%" : top ? "56%" : "50%"],
          radius: kind === "ring" ? [String((72 * d.inner) / 100) + "%", "72%"] : "72%",
          roseType: kind === "rose" ? "area" : undefined,
        };
      }
      const actual =
        overrides && overrides.type !== "default" && !horizontal ? overrides.type : kind;
      const type = ["bar", "horizontal", "stacked"].includes(actual)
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
        stack: stacked && type !== "scatter" ? "total" : undefined,
        smooth: actual === "smooth",
        step: actual === "step" ? "middle" : undefined,
        areaStyle: actual === "area" ? {} : undefined,
      };
    });
    chart.setOption({
      animation: false,
      color: spec.colors,
      legend: {
        show: legend !== "hidden",
        orient: side ? "vertical" : "horizontal",
        ...(side
          ? { right: 6, top: legend === "middleRight" ? "middle" : 6 }
          : top
            ? { left: "center", top: 4 }
            : { left: "center", bottom: 2 }),
      },
      ...(kind === "radar"
        ? {
            radar: {
              shape: d.radarShape ? "circle" : "polygon",
              splitLine: { show: d.grid },
              splitArea: { show: d.grid },
              axisName: { show: d.axisLabels },
              axisLine: { show: d.axisLine },
              indicator: categories.map((name) => ({ name, max: d.maximum || maximum * 1.1 })),
              center: [side ? "40%" : "50%", bottom ? "46%" : top ? "54%" : "50%"],
              radius: "66%",
            },
          }
        : single
          ? {}
          : {
              grid: {
                left: d.yTitle ? 84 : 64,
                right: side ? 140 : 36,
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
        highlight === undefined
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
