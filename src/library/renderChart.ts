import { init, use } from "echarts/core";
import { BarChart, LineChart, PieChart } from "echarts/charts";
import { GridComponent } from "echarts/components";
import { SVGRenderer } from "echarts/renderers";
import type { PickedImage } from "@/lib/types/bindings/PickedImage";
import type { ChartKind } from "./EChartForm";

use([BarChart, LineChart, PieChart, GridComponent, SVGRenderer]);

// 仅加载本地图表渲染器，用数值和序号生成静态矢量素材，插入尺寸沿用图片引擎。
export function renderChart(kind: ChartKind, values: number[]): PickedImage {
  const width = 640,
    height = 380;
  const chart = init(null, undefined, { renderer: "svg", ssr: true, width, height });
  try {
    const round = kind === "pie" || kind === "ring";
    chart.setOption({
      animation: false,
      ...(round
        ? {}
        : {
            grid: { left: 64, right: 28, top: 28, bottom: 48 },
            xAxis: { type: "category", data: values.map((_, i) => String(i + 1)) },
            yAxis: { type: "value" },
          }),
      series: [
        round
          ? {
              type: "pie",
              radius: kind === "pie" ? "76%" : ["42%", "76%"],
              label: { formatter: "{d}%" },
              data: values,
            }
          : {
              type: kind === "bar" ? "bar" : "line",
              areaStyle: kind === "area" ? {} : undefined,
              data: values,
            },
      ],
    });
    const svg = chart.renderToSVGString();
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
