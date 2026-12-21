import { afterEach, vi, it, expect } from "vitest";
import { templateChart, readChart, chartData, sampleChart } from "@/lib/chartSpec";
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
  for (const kind of ["radar", "bubble"] as const) {
    const spec = sampleChart(kind);
    expect(readChart(renderChart(spec, String).data_url)).toEqual(spec);
  }
});
