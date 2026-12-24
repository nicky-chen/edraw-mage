import { afterEach, vi, it, expect } from "vitest";
import { kinds, templateChart, readChart, chartData, sampleChart } from "@/lib/chartSpec";
afterEach(() => {
  vi.restoreAllMocks();
});
it("统计模板以原始系列启动，甘特图仍保留可编辑的任务条", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const t = (key: string) => key;
  expect(templateChart("chart_gantt", t)).toBeUndefined();
  for (const [id, count] of [
    ["line", 12],
    ["bar", 12],
    ["compare", 4],
    ["pie", 3],
  ] as const) {
    const spec = templateChart("chart_" + id, t)!;
    expect(chartData(spec)?.categories.length).toBe(count);
    expect(readChart(renderChart(spec, String).data_url)).toEqual(spec);
  }
  for (const kind of kinds) {
    const spec = sampleChart(kind);
    expect(readChart(renderChart(spec, String).data_url)).toEqual(spec);
  }
});

it("全目录标签和单位切换不会改写可编辑的源数据", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const { defaultDisplay, isPercent, chartFromSheet, chartSheet } = await import("@/lib/chartSpec");
  for (const kind of kinds) {
    const spec = sampleChart(kind);
    spec.labels = "top";
    spec.display = {
      ...defaultDisplay,
      unit: "元",
      grouping: true,
      decimals: 2,
      order: "descending",
      xTitle: "季度",
      yTitle: "销量",
    };
    if (kind === "gauge") spec.data = "1 20 60 70 80 90";
    const image = renderChart(spec, String);
    expect(readChart(image.data_url), kind).toEqual(spec);
    const svg = atob(image.data_url.split(",")[1]);
    expect(svg, kind).not.toContain("NaN");
    if (isPercent(kind)) expect(svg, kind).toContain("%");
    const cells = chartSheet(spec, "类别", String)!;
    const restored = chartFromSheet(spec, cells)!;
    expect(restored.data, kind).toBe(spec.data);
    expect(restored.display, kind).toEqual(spec.display);
    expect(chartSheet(restored, "类别", String), kind).toEqual(cells);
  }
});
