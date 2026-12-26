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

it("非仪表图逐项验证八方图例、隐藏、导出坐标与源数据回读", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const { legendPositions } = await import("@/lib/chartSpec");
  for (const kind of kinds.filter((k) => k !== "gauge")) {
    for (const legend of legendPositions) {
      const spec = { ...sampleChart(kind), legend, names: "Series", categories: "A,B,C,D,E,F" };
      const image = renderChart(spec, String);
      expect(readChart(image.data_url), kind + legend).toEqual(spec);
      const svg = atob(image.data_url.split(",")[1]);
      expect(svg).not.toMatch(/NaN|Infinity/);
      // 读取实际 SVG 图例的命中区，避免只写了 metadata 而呈现仍是旧方位。
      const hit = svg.match(/<path [^>]*pointer-events="visible"[^>]*ecmeta_ssr_type="legend"[^>]*>/)?.[0];
      if (legend === "hidden") {
        expect(hit).toBeUndefined();
        continue;
      }
      const point = hit?.match(/translate\(([\d.]+) ([\d.]+)\)/);
      expect(point, kind + legend).toBeDefined();
      const x = Number(point![1]), y = Number(point![2]);
      if (legend.endsWith("Left")) expect(x).toBeLessThan(20);
      if (legend.endsWith("Right")) expect(x).toBeGreaterThan(500);
      if (legend.endsWith("Center")) expect(x > 100 && x < 320).toBe(true);
      if (legend.startsWith("top")) expect(y).toBeLessThan(20);
      if (legend.startsWith("bottom")) expect(y).toBeGreaterThan(205);
      if (legend.startsWith("middle")) expect(y > 90 && y < 190).toBe(true);
    }
  }
});
