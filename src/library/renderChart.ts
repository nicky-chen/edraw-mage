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
import { chartData, encodeChart, isSingle, type ChartSpec } from "@/lib/chartSpec";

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

export function renderChart(spec: ChartSpec, seriesName: (index: number) => string): PickedImage {
  const parsed = chartData(spec);
  if (!parsed) throw new Error("Invalid data");
  const { rows, names, categories } = parsed;
  const { kind, legend, labels, stacked } = spec;
  const width = 640,
    height = 380;
  const chart = init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    const single = isSingle(kind);
    const side = legend === "topRight" || legend === "middleRight";
    const top = legend === "topCenter";
    const bottom = legend === "bottomCenter";
    const horizontal = kind === "horizontal";
    const axis = { type: "category", data: categories, axisLabel: { hideOverlap: true } };
    const maximum = Math.max(...rows.flat());
    const series = rows.map((row, i) => {
      const name = names[i] || seriesName(i + 1);
      const label = {
        show: labels !== "hidden",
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
          name,
          label,
          data: [{ name, value: row }],
          areaStyle: { opacity: 0.15 },
        };
      if (kind === "bubble")
        return {
          type: "scatter",
          name,
          label,
          data: row.map((value) => ({ value, symbolSize: Math.sqrt(value / maximum) * 42 })),
        };
      if (single) {
        const data = row.map((value, index) => ({ value, name: categories[index] }));
        if (kind === "funnel")
          return {
            type: "funnel",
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
          radius: kind === "ring" ? ["40%", "72%"] : "72%",
          roseType: kind === "rose" ? "area" : undefined,
        };
      }
      const type = ["bar", "horizontal", "stacked"].includes(kind)
        ? "bar"
        : kind === "scatter"
          ? "scatter"
          : "line";
      return {
        type,
        name,
        label,
        data: row,
        stack: stacked && type !== "scatter" ? "total" : undefined,
        smooth: kind === "smooth",
        step: kind === "step" ? "middle" : undefined,
        areaStyle: kind === "area" ? {} : undefined,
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
              indicator: categories.map((name) => ({ name, max: maximum * 1.1 })),
              center: [side ? "40%" : "50%", bottom ? "46%" : top ? "54%" : "50%"],
              radius: "66%",
            },
          }
        : single
          ? {}
          : {
              grid: {
                left: 64,
                right: side ? 140 : 36,
                top: top ? 62 : 28,
                bottom: bottom ? 68 : 42,
                containLabel: true,
              },
              xAxis: horizontal ? { type: "value" } : axis,
              yAxis: horizontal ? axis : { type: "value" },
            }),
      series,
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
