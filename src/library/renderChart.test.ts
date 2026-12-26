import { afterEach, vi, it, expect } from "vitest";
import {
  specialized,
  chartSettings,
  kinds,
  templateChart,
  readChart,
  chartData,
  sampleChart,
} from "@/lib/chartSpec";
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

it("带图例的图种逐项验证八方图例、隐藏、导出坐标与源数据回读", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const { legendPositions } = await import("@/lib/chartSpec");
  for (const kind of kinds.filter((k) => chartSettings(k).includes("legend"))) {
    for (const legend of legendPositions) {
      const spec = { ...sampleChart(kind), legend, names: "Series", categories: "A,B,C,D,E,F" };
      const image = renderChart(spec, String);
      expect(readChart(image.data_url), kind + legend).toEqual(spec);
      const svg = atob(image.data_url.split(",")[1]);
      expect(svg).not.toMatch(/NaN|Infinity/);
      // 读取实际 SVG 图例的命中区，避免只写了 metadata 而呈现仍是旧方位。
      const hit = svg.match(
        /<path [^>]*pointer-events="visible"[^>]*ecmeta_ssr_type="legend"[^>]*>/,
      )?.[0];
      if (legend === "hidden") {
        expect(hit).toBeUndefined();
        continue;
      }
      const point = hit?.match(/translate\(([\d.]+) ([\d.]+)\)/);
      expect(point, kind + legend).toBeDefined();
      const x = Number(point![1]),
        y = Number(point![2]);
      if (legend.endsWith("Left")) expect(x).toBeLessThan(20);
      if (legend.endsWith("Right")) expect(x).toBeGreaterThan(500);
      if (legend.endsWith("Center")) expect(x > 100 && x < 320).toBe(true);
      if (legend.startsWith("top")) expect(y).toBeLessThan(20);
      if (legend.startsWith("bottom")) expect(y).toBeGreaterThan(205);
      if (legend.startsWith("middle")) expect(y > 90 && y < 190).toBe(true);
    }
  }
});

it("图种逐一校验标题与范围，轴刻度、分组间距、系列线型和扇区标签实际改变 SVG", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const { defaultDisplay, defaultSeries, isSlice, sliceLabels } = await import("@/lib/chartSpec");
  const svgOf = (spec: ReturnType<typeof sampleChart>, highlight?: number) => {
    const url = renderChart(spec, String, highlight).data_url;
    expect(readChart(url)).toEqual(spec);
    return atob(url.split(",")[1]).split("<metadata")[0];
  };
  const display = {
    ...defaultDisplay,
    title: "A & B",
    titleColor: "#ae0219",
    minimum: 5,
    maximum: 65,
    splits: 4,
    ticks: true,
  };
  for (const kind of kinds) {
    const spec = { ...sampleChart(kind), display, legend: "topCenter" as const };
    const svg = svgOf(spec);
    expect(svg, kind).toContain("A &amp; B");
    expect(svg, kind).toContain("#ae0219");
    expect(svg, kind).not.toMatch(/NaN|Infinity/);
    if (isSlice(kind)) {
      for (const sliceLabel of sliceLabels) {
        const text = svgOf({
          ...spec,
          categories: "Alpha,Beta",
          data: "10 30",
          labels: "inside",
          display: { ...display, sliceLabel },
        });
        expect(text).toContain(
          ">" +
            {
              namePercent: "Alpha: 25%",
              nameValue: "Alpha: 10",
              category: "Alpha",
              value: "10",
              share: "25%",
            }[sliceLabel] +
            "<",
        );
      }
    }
  }
  const line = {
    ...sampleChart("line"),
    data: "10 20 25\n20 30 40",
    display: {
      ...display,
      series: [{ ...defaultSeries, lineWidth: 7, lineStyle: "dashed" as const }, defaultSeries],
    },
  };
  const svg = svgOf(line);
  for (const n of [5, 20, 35, 50, 65]) expect(svg).toContain(">" + n + "<");
  const paths = (s: string) => s.match(/<path [^>]+>/g);
  expect(paths(svg)).not.toEqual(
    paths(svgOf({ ...line, display: { ...line.display, ticks: false } })),
  );
  for (const mode of [undefined, 1]) {
    const stroke = paths(svgOf(line, mode))?.find((path) => path.includes('stroke-width="7"'));
    expect(stroke).toContain("stroke-dasharray");
  }
  const bar = { ...sampleChart("bar"), data: line.data, display };
  const bars = paths(svgOf(bar));
  for (const patch of [{ categoryGap: 55 }, { seriesGap: 70 }]) {
    expect(paths(svgOf({ ...bar, display: { ...display, ...patch } }))).not.toEqual(bars);
  }
});

it("不同量级系列独立绘制、标签按轴取单位，转为百分比或横向时停用右轴", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const {
    defaultDisplay,
    defaultSeries,
    chartValue,
    changeChartType,
    chartSheet,
    supportsRightAxis,
  } = await import("@/lib/chartSpec");
  const spec = {
    ...sampleChart("stacked"),
    data: "3000 5000\n30 70",
    labels: "top" as const,
    display: {
      ...defaultDisplay,
      maximum: 6000,
      unit: "kg",
      yTitle: "Mass",
      rightTitle: "Rate",
      rightUnit: "%",
      rightMinimum: 10,
      rightMaximum: 90,
      splits: 4,
      background: "#defabc",
      series: [defaultSeries, { ...defaultSeries, rightAxis: true, type: "line" as const }],
    },
  };
  const svgOf = (s: typeof spec | ReturnType<typeof sampleChart>) => {
    const image = renderChart(s, String);
    expect(readChart(image.data_url)).toEqual(s);
    return atob(image.data_url.split(",")[1]).split("<metadata")[0];
  };
  const svg = svgOf(spec);
  expect(svg).not.toMatch(/NaN|Infinity/);
  for (const text of ["Mass", "Rate", "3000kg", "5000kg", "6000kg", "10%", "30%", "70%", "90%"])
    expect(svg).toContain(">" + text + "<");
  expect(svg).toContain("#defabc");
  expect(chartValue(spec, 30, 1)).toBe("30%");
  expect(chartSheet(spec, "x", String)?.[1]).toEqual(["1", "3000", "30"]);
  for (const kind of kinds.filter(
    (k) =>
      !specialized(k) &&
      !["pie", "rose", "ring", "gauge", "funnel", "radar", "outlineRadar", "percentRadar"].includes(
        k,
      ),
  )) {
    const next = changeChartType(spec, kind);
    const svg = svgOf(next);
    expect(svg.includes(">Rate<"), kind).toBe(supportsRightAxis(kind));
    expect(svg, kind).not.toMatch(/NaN|Infinity/);
  }
  const only = svgOf({
    ...spec,
    display: {
      ...spec.display,
      series: spec.display.series.map((s) => ({ ...s, rightAxis: true })),
    },
  });
  expect(only).not.toContain(">Mass<");
  expect(only).toContain(">Rate<");
  const rose = sampleChart("rose");
  const paths = (text: string) => text.match(/<path d="[^"]+"/g);
  expect(paths(svgOf(rose))).not.toEqual(
    paths(svgOf({ ...rose, display: { ...defaultDisplay, roseType: "radius" } })),
  );
});

it("单系列图显示排序按源类别取色，超过八项的自定义配色可回编", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  const { defaultDisplay } = await import("@/lib/chartSpec");
  for (const kind of ["pie", "ring", "rose", "funnel", "gauge"] as const) {
    const gauge = kind === "gauge";
    const base = sampleChart(kind);
    const spec = {
      ...base,
      data: gauge ? "1 2 3" : "1 2 3 4 5 6 7 8 9",
      colors: gauge ? base.colors : [...base.colors, "#bb1122"],
      display: { ...defaultDisplay, order: "descending" as const },
    };
    const url = renderChart(spec, String).data_url;
    expect(readChart(url)).toEqual(spec);
    const svg = atob(url.split(",")[1]);
    const paths = svg.match(/<(?:path|polygon) [^>]+>/g)!;
    const first = paths.find(
      (p) =>
        p.includes('ecmeta_data_index="0"') &&
        p.includes('ecmeta_series_index="0"') &&
        p.includes('fill="#'),
    );
    expect(first, kind).toContain(gauge ? spec.colors[2] : "#bb1122");
    expect(
      readChart(renderChart({ ...spec, colors: Array(101).fill("#cc0044") }, String).data_url),
    ).toBeUndefined();
  }
});

it("重名系列各用自身颜色，预览和正常渲染一致", async () => {
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const { renderChart } = await import("./renderChart");
  for (const kind of ["bar", "line", "area", "bubble", "radar", "scatter"] as const) {
    const spec = { ...sampleChart(kind), data: "12 23 14\n17 18 11", names: "A,A" };
    for (const highlight of [undefined, 1]) {
      const svg = atob(renderChart(spec, String, highlight).data_url.split(",")[1]).split(
        "<metadata",
      )[0];
      for (const color of spec.colors.slice(0, 2))
        expect(svg.includes(color), kind + " " + color).toBe(true);
    }
  }
});
