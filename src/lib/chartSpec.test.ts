import { describe, expect, it } from "vitest";
import {
  chartSheet,
  changeChartType,
  chartValue,
  chartFromSheet,
  defaultDisplay,
  sampleChart,
  encodeChart,
  readChart,
  kinds,
  chartData,
  type ChartSpec,
} from "./chartSpec";

function asset(spec: ChartSpec) {
  return (
    "data:image/svg+xml;base64," +
    btoa('<svg><metadata id="local-chart-v1">' + encodeChart(spec) + "</metadata></svg>")
  );
}

describe("本地图表", () => {
  it.each(kinds)("图表源数据独立往返 %s", (kind) => {
    const chart = {
      ...sampleChart(kind),
      names: "第一期",
      categories: kind === "gauge" ? "进度" : "春,夏,秋,冬",
    };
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
  expect(changeChartType(spec, "line")).toBe(spec);
  expect(changeChartType(spec, "area").display?.series[0].type).toBe("default");
  expect(spec.data).toBe("20 15 40\n2 3 4");
  expect(readChart(asset({ ...spec, display: { ...defaultDisplay, inner: 300 } }))).toBeUndefined();
  expect(
    readChart(
      asset({ ...spec, display: { ...defaultDisplay, series: [{ ...defaultSeries, size: -1 }] } }),
    ),
  ).toBeUndefined();
});

it("图表导出采用源顺序，导入不覆盖图种、排序和配色", () => {
  const spec: ChartSpec = {
    ...sampleChart("line"),
    display: { ...defaultDisplay, order: "descending" },
    data: "1 3 2\n8 7 6",
    names: "甲,乙",
    categories: "001,002,003",
  };
  const sheet = chartSheet(spec, "季度", String)!;
  expect(sheet).toEqual([
    ["季度", "甲", "乙"],
    ["001", "1", "8"],
    ["002", "3", "7"],
    ["003", "2", "6"],
  ]);
  expect(chartFromSheet(spec, sheet)).toEqual(spec);
  expect(chartFromSheet({ ...spec, kind: "pie" }, sheet)).toBeNull();
  for (const bad of ["", "a", "-1", "Infinity", "=1+1", "1 2", "1,3"])
    expect(
      chartFromSheet(spec, [
        ["", "A"],
        ["一", bad],
        ["二", "5"],
      ]),
    ).toBeNull();
  expect(
    chartFromSheet(spec, [
      ["", "A"],
      ["一\n二", "1"],
      ["三", "2"],
    ]),
  ).toBeNull();
  expect(chartFromSheet(spec, [["", "A"], ["一"], ["二", "1"]])).toBeNull();
  expect(
    chartFromSheet(spec, [
      ["", "A"],
      ...Array.from({ length: 100 }, () => ["月", "1"]),
    ])?.data.split(" "),
  ).toHaveLength(100);
});

it("带引号与中英文逗号的名称及小数精度可跨表格与 SVG 往返", () => {
  const values = [
    ["季度", 'A,"线上"', "B，门店"],
    ["001,甲", "1.00", "3e0"],
    ["002，乙", "000.2", "10"],
    ['"003"', "0", "0"],
  ];
  const spec = chartFromSheet(sampleChart("percentBar"), values)!;
  expect(chartSheet(readChart(asset(spec))!, "季度", String)).toEqual(values);
  expect(chartData({ ...spec, names: '"A,B' })).toBeNull();
  expect(chartData({ ...spec, data: "1,,3" })).toBeNull();
  expect(chartData({ ...spec, data: "1, 2， 3\n3 ; 2 1" })?.rows[0]).toEqual([25, 50, 75]);
  const old = { ...sampleChart("line"), names: '"甲"' };
  const legacy =
    "data:image/svg+xml;base64," +
    btoa(
      '<metadata id="local-chart-v1">' +
        btoa(
          Array.from(new TextEncoder().encode(JSON.stringify(old)), (c) =>
            String.fromCharCode(c),
          ).join(""),
        ) +
        "</metadata>",
    );
  expect(chartData(readChart(legacy)!)?.names).toEqual(['"甲"']);
});

it.each(["percentBar", "percentLine", "percentHorizontal", "percentRadar"] as const)(
  "按类别计算占比，排序、换图与零分母保留原值 %s",
  (kind) => {
    const spec: ChartSpec = {
      ...sampleChart(kind),
      data: "1 3 0\n2 1 0",
      display: { ...defaultDisplay, order: "descending", unit: "元", maximum: 20 },
    };
    const view = chartData(spec)!;
    expect(view.categories).toEqual(["2", "1", "3"]);
    expect(view.rows[0][0]).toBe(75);
    expect(view.rows[1][2]).toBe(0);
    expect(chartValue(spec, view.rows[0][1])).toBe("33.33%");
    const line = changeChartType(spec, "line");
    expect(chartData(line)?.rows).toEqual([
      [3, 1, 0],
      [1, 2, 0],
    ]);
    expect(chartValue(line, 3)).toBe("3元");
    expect(chartSheet(spec, "类别", String)).toEqual(chartSheet(line, "类别", String));
  },
);

it("仪表图接受一个零值，拒绝过多类别和多列系列", () => {
  const spec = sampleChart("gauge");
  expect(
    chartFromSheet(spec, [
      ["类别", "完成率"],
      ["一", "0"],
    ])?.data,
  ).toBe("0");
  expect(chartData({ ...spec, data: "1 2 3 4 5 6 7" })).toBeNull();
  expect(chartData({ ...spec, data: "1 2\n2 3" })).toBeNull();
});

it("标签格式保留于图表，表格导出不做数字格式化", () => {
  const spec = {
    ...sampleChart("bar"),
    data: "12345.6 100",
    display: { ...defaultDisplay, unit: "元", decimals: 2, grouping: true },
  };
  expect(chartValue(readChart(asset(spec))!, 12345.6)).toBe("12,345.60元");
  expect(chartSheet(spec, "类别", String)?.[1][1]).toBe("12345.6");
  expect(readChart(asset({ ...spec, display: { ...spec.display, decimals: 99 } }))).toBeUndefined();
});

it("逐类排除当前转换目标，仅展示可调设置", async () => {
  const { chartSettings, chartVariants, specialized } = await import("./chartSpec");
  for (const kind of kinds) {
    const variants = chartVariants(kind);
    expect(variants).not.toContain(kind);
    expect(new Set(variants).size).toBe(variants.length);
    const options = chartSettings(kind);
    if (specialized(kind)) {
      expect(options).toEqual(["heading"]);
      continue;
    }
    expect(options.includes("axes")).toBe(!["pie", "ring", "rose", "funnel"].includes(kind));
    expect(options.includes("labels")).toBe(kind !== "gauge");
    expect(options.includes("legend")).toBe(kind !== "gauge");
  }
});

it("回编只接收合法标题、刻度、范围、间距、标签与线型", async () => {
  const { defaultSeries } = await import("./chartSpec");
  const valid: ChartSpec = {
    ...sampleChart("line"),
    display: {
      ...defaultDisplay,
      title: "Sales",
      titleColor: "#ace012",
      minimum: 10,
      maximum: 50,
      splits: 4,
      ticks: false,
      categoryGap: 0,
      seriesGap: 200,
      sliceLabel: "nameValue",
      series: [{ ...defaultSeries, lineWidth: 12, lineStyle: "dashed" }],
    },
  };
  expect(readChart(asset(valid))).toEqual(valid);
  const amend = (patch: object) =>
    readChart(asset({ ...valid, display: { ...valid.display!, ...patch } }));
  for (const patch of [
    { title: "a".repeat(81) },
    { title: "a\nb" },
    { titleColor: "url(x)" },
    { minimum: 50 },
    { minimum: -1 },
    { splits: 21 },
    { splits: 1.5 },
    { ticks: 0 },
    { categoryGap: 91 },
    { seriesGap: -1 },
    { sliceLabel: "custom" },
    ...[{ lineWidth: 0 }, { lineWidth: 13 }, { lineStyle: "xyz" }].map((extra) => ({
      series: [{ ...defaultSeries, ...extra }],
    })),
  ])
    expect(amend(patch)).toBeUndefined();
  expect(amend({ extra: 1, series: [{ ...valid.display!.series[0], extra: true }] })).toEqual(
    valid,
  );
});

it("双轴和玫瑰图设置不读取非法枚举、倒置范围或外部背景", async () => {
  const { defaultSeries } = await import("./chartSpec");
  const spec = sampleChart("bar");
  for (const patch of [
    { background: "url(file)" },
    { rightTitle: "x".repeat(49) },
    { rightUnit: 5 },
    { rightMinimum: -1 },
    { rightMaximum: 1e10 },
    { rightMinimum: 10, rightMaximum: 10 },
    { roseType: "other" },
    { series: [{ ...defaultSeries, rightAxis: "true" }] },
  ]) {
    const display = { ...defaultDisplay, ...patch } as typeof defaultDisplay;
    expect(readChart(asset({ ...spec, display }))).toBeUndefined();
  }
});

it("图例重名编号避开已有名称，原始系列名和文件表头保持原样", async () => {
  const { chartSeriesLabels } = await import("./chartSpec");
  const names = ["North", "North", "North (2)", "North", "5", ""];
  expect(chartSeriesLabels(names, 6, String)).toEqual([
    "North",
    "North (3)",
    "North (2)",
    "North (4)",
    "5",
    "6",
  ]);
  const spec = { ...sampleChart("line"), names: "A,A", data: "1 2\n3 4" };
  expect(chartSheet(spec, "x", String)?.[0]).toEqual(["x", "A", "A"]);
  expect(readChart(asset(spec))).toEqual(spec);
});

it("专用图表拒绝错误行数、乱序五数、越界开收盘和负流量", () => {
  for (const [kind, data] of [
    ["boxplot", "1 2\n3 4"],
    ["boxplot", "1 1\n2 2\n3 1\n4 4\n5 5"],
    ["candlestick", "3 4\n4 3\n1 1"],
    ["candlestick", "3 4\n4 3\n1 4\n5 5"],
    ["candlestick", "3 4\n4 3\n1 2\n3 5"],
    ["waterfall", "1 2\n2 3"],
    ["sankey", "1 -2"],
    ["sunburst", "-2 1"],
  ] as const)
    expect(chartData({ ...sampleChart(kind), data }), kind).toBeNull();
  for (const kind of ["heatmap", "waterfall"] as const) {
    const spec = {
      ...sampleChart(kind),
      data: "-3 -7 -1",
      display: { ...defaultDisplay, order: "ascending" as const },
    };
    expect(chartData(spec)?.rows).toEqual([[-3, -7, -1]]);
    expect(chartFromSheet(spec, chartSheet(spec, "x", String)!)?.data).toEqual(spec.data);
  }
});
