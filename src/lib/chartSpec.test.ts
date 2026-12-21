import { describe, expect, it } from "vitest";
import { sampleChart, encodeChart, readChart, kinds, chartData, type ChartSpec } from "./chartSpec";

function asset(spec: ChartSpec) {
  return (
    "data:image/svg+xml;base64," +
    btoa('<svg><metadata id="local-chart-v1">' + encodeChart(spec) + "</metadata></svg>")
  );
}

describe("本地图表", () => {
  it.each(kinds)("图表源数据独立往返 %s", (kind) => {
    const chart = { ...sampleChart(kind), names: "第一期", categories: "春,夏,秋,冬" };
    expect(readChart(asset(chart))).toEqual(chart);
  });
  it("只读取可渲染的数据，忽略额外字段和外部图片", () => {
    const spec = sampleChart("line");
    expect(readChart(asset({ ...spec, angle: 91 }))).toBeUndefined();
    expect(readChart(asset({ ...spec, distance: -1 }))).toBeUndefined();
    const withExtra = { ...spec, option: { formatter: "unknown" } };
    expect(readChart(asset(withExtra))).toEqual(spec);
    expect(readChart(asset({ ...spec, colors: ["url(#gradient)"] }))).toBeUndefined();
    expect(readChart(asset({ ...spec, kind: "unknown" as ChartSpec["kind"] }))).toBeUndefined();
    expect(readChart("data:image/svg+xml;base64,%%%")).toBeUndefined();
    expect(readChart("data:image/png;base64,")).toBeUndefined();
  });
  it("长短不一的系列、越界值、过多类别和单系列图的多余数据禁止插入", () => {
    const spec = sampleChart("bar");
    for (const data of [
      "",
      "-1 2",
      "NaN 0",
      "0 0",
      "2 3\n4 5 6",
      "1000000001 3",
      Array(101).fill("1").join(","),
    ]) {
      expect(chartData({ ...spec, data })).toBeNull();
    }
    expect(chartData({ ...spec, kind: "pie", data: "1 2\n3 4" })).toBeNull();
    expect(chartData({ ...spec, data: "1 2", categories: "a,b,c" })).toBeNull();
    expect(chartData({ ...spec, data: "5，10；20\n1 2 3" })?.rows).toEqual([
      [5, 10, 20],
      [1, 2, 3],
    ]);
  });
});

it("排序以第一系列为准，类别和其它系列跟随，原始值不改写", async () => {
  const { defaultDisplay, defaultSeries, changeChartType } = await import("./chartSpec");
  const spec: ChartSpec = {
    ...sampleChart("line"),
    categories: "一,二,三",
    data: "20 15 40\n2 3 4",
    display: {
      ...defaultDisplay,
      order: "descending",
      series: [{ ...defaultSeries, type: "bar", size: 16 }],
    },
  };
  expect(chartData(spec)).toMatchObject({
    categories: ["三", "一", "二"],
    rows: [
      [40, 20, 15],
      [4, 2, 3],
    ],
  });
  expect(readChart(asset(spec))).toEqual(spec);
  expect(changeChartType(spec, "line").display?.series[0].type).toBe("default");
  expect(spec.data).toBe("20 15 40\n2 3 4");
  expect(readChart(asset({ ...spec, display: { ...defaultDisplay, inner: 300 } }))).toBeUndefined();
  expect(
    readChart(
      asset({ ...spec, display: { ...defaultDisplay, series: [{ ...defaultSeries, size: -1 }] } }),
    ),
  ).toBeUndefined();
});
