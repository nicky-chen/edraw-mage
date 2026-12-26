import { expect, it } from "vitest";
import {
  chartColor,
  chartData,
  chartSheet,
  defaultDisplay,
  defaultSeries,
  isSingle,
  kinds,
  sampleChart,
  type ChartSpec,
} from "./chartSpec";
import {
  editGrid,
  gridActions,
  gridResult,
  importChartSheet,
  resetGrid,
  setGridColor,
  writeGrid,
  type GridDraft,
} from "./chartGridDraft";

function sheet(spec: ChartSpec) {
  return { spec, cells: chartSheet(spec, "x", String)! };
}

it("系列同名时按原列保留颜色、轴侧、标记和线型，删除后不复用", () => {
  const custom = {
    ...defaultSeries,
    type: "line" as const,
    rightAxis: true,
    lineWidth: 7,
    symbol: "triangle" as const,
  };
  const initial = sheet({
    ...sampleChart("bar"),
    names: "A,A,A",
    data: "1 2\n3 4\n5 6",
    display: { ...defaultDisplay, series: [defaultSeries, custom] },
  });
  const { draft, focus } = editGrid(initial, { row: 2, col: 2 }, "seriesLeft", String)!;
  expect(focus).toEqual({ row: 2, col: 1 });
  expect(gridResult(draft)?.data).toBe("3 4\n1 2\n5 6");
  expect(draft.spec.colors.slice(0, 2)).toEqual(initial.spec.colors.slice(0, 2).reverse());
  expect(draft.spec.display?.series[0]).toEqual(custom);
  const more = editGrid(draft, focus, "addSeries", String)!;
  expect(more.draft.cells[1]).toEqual(["1", "3", "0", "1", "5"]);
  expect(more.draft.spec.display?.series[1]).toEqual(defaultSeries);
  const dropped = editGrid(draft, focus, "dropSeries", String)!;
  expect(dropped.draft.spec.display?.series).toEqual([defaultSeries]);
  const fresh = editGrid(dropped.draft, dropped.focus, "addSeries", String)!;
  expect(fresh.draft.spec.display?.series[1]).toBeUndefined();
  expect(initial.spec.display?.series[1]).toEqual(custom);
  expect(initial.cells[1][2]).toBe("3");
});

it.each(kinds)("%s 全行列交换及增删保持类别、格式、源顺序与边界", (kind) => {
  const spec = sampleChart(kind);
  const data = kind === "gauge" ? "10 20 30 40 50 60" : spec.data;
  const initial = sheet({ ...spec, data, display: { ...defaultDisplay, order: "descending" } });
  const count = initial.cells.length;
  for (let row = 1; row < count; row++) {
    const at = { row, col: 1 };
    expect(gridActions(initial, at).categoryUp).toBe(row > 1);
    expect(gridActions(initial, at).categoryDown).toBe(row < count - 1);
    if (row > 1) {
      const moved = editGrid(initial, at, "categoryUp", String)!;
      expect(moved.draft.cells[row - 1]).toEqual(initial.cells[row]);
      expect(chartColor(moved.draft.spec, row - 2)).toBe(
        chartColor(initial.spec, isSingle(kind) && kind !== "waterfall" ? row - 1 : row - 2),
      );
      expect(editGrid(moved.draft, moved.focus, "categoryDown", String)!.draft.cells).toEqual(
        initial.cells,
      );
    }
    const add = editGrid(initial, at, "addCategory", String);
    if (kind === "gauge") expect(add).toBeUndefined();
    else {
      expect(add?.focus.row).toBe(row + 1);
      const drop = editGrid(add!.draft, add!.focus, "dropCategory", String)!;
      expect(gridResult(drop.draft)).toEqual(gridResult(initial));
    }
    const series = editGrid(initial, at, "addSeries", String);
    if (isSingle(kind) || kind === "boxplot" || kind === "candlestick")
      expect(series).toBeUndefined();
    else {
      const drop = editGrid(series!.draft, series!.focus, "dropSeries", String)!;
      expect(gridResult(drop.draft)).toEqual(gridResult(initial));
    }
  }
});

it("第九项至第一百项独立配色，交换后首尾仍能按原值排序", () => {
  let draft: GridDraft = sheet({
    ...sampleChart("pie"),
    data: Array.from({ length: 100 }, (_, i) => i + 1).join(" "),
    display: { ...defaultDisplay, order: "descending" },
  });
  draft = { ...draft, spec: setGridColor(draft.spec, 99, "#abccba") };
  const moved = editGrid(draft, { row: 100, col: 1 }, "categoryUp", String)!;
  const spec = gridResult(moved.draft)!;
  const sorted = chartData(spec)!;
  expect(sorted.indices[0]).toBe(98);
  expect(chartColor(spec, 98)).toBe("#abccba");
  expect(chartColor(spec, 99)).toBe(draft.spec.colors[2]);
  expect(gridActions(moved.draft, moved.focus).addCategory).toBe(false);
  expect(gridResult(resetGrid(moved.draft, String))?.data).toEqual(sampleChart("pie").data);
});

it("多单元格粘贴扩列，越界和不齐的块整块拒绝，不覆盖草稿", () => {
  const initial = sheet(sampleChart("line"));
  const at = { row: 1, col: 1 };
  for (const bad of [
    null,
    [],
    [[]],
    [["1", "2"], ["3"]],
    [Array(9).fill("4")],
    Array.from({ length: 101 }, () => ["4"]),
  ])
    expect(writeGrid(initial, at, bad)).toBeNull();
  expect(initial.cells[1]).toEqual(["1", "12"]);
  const expanded = writeGrid(
    initial,
    at,
    Array.from({ length: 6 }, () => Array(8).fill("3.00")),
  )!;
  expect(gridResult(expanded)?.data.split("\n")).toHaveLength(8);
  expect(gridActions(expanded, at).addSeries).toBe(false);
  expect(writeGrid(sheet(sampleChart("gauge")), at, [["1", "2"]])).toBeNull();
});

it("重导入按名称及同名的出现顺序跟随系列，新增系列不继承删除项的专属轴", () => {
  const spec = {
    ...sampleChart("line"),
    names: "A,B,A",
    data: "4 5\n1 2\n2 3",
    display: {
      ...defaultDisplay,
      series: [
        defaultSeries,
        { ...defaultSeries, rightAxis: true },
        { ...defaultSeries, lineWidth: 8 },
      ],
    },
  };
  const replace = (labels: string[]) =>
    importChartSheet(
      spec,
      [
        ["x", ...labels],
        ["x", ...labels.map(() => "11")],
        ["y", ...labels.map(() => "12")],
      ],
      String,
    )!;
  const same = replace(["A", "A", "B"]);
  expect(same.colors.slice(0, 3)).toEqual([spec.colors[0], spec.colors[2], spec.colors[1]]);
  expect(same.display?.series[1].lineWidth).toBe(8);
  expect(same.display?.series[2].rightAxis).toBe(true);
  const changed = replace(["B", "C", "A"]);
  expect(changed.display?.series[0].rightAxis).toBe(true);
  expect(changed.display?.series[1]).toEqual(defaultSeries);
  const fresh = replace(["X", "Y", "Z"]);
  expect(fresh.display).toEqual(spec.display);
  expect(
    importChartSheet(
      spec,
      [
        ["", "a"],
        ["x", "1"],
      ],
      String,
    ),
  ).toBeNull();
});

it("单系列按类别匹配，按值排序时仍依照原表顺序", () => {
  const spec = {
    ...sampleChart("pie"),
    data: "1 2 3",
    categories: "A,B,C",
    display: { ...defaultDisplay, order: "descending" as const },
  };
  const next = importChartSheet(
    spec,
    [
      ["", "a"],
      ["B", "1"],
      ["C", "3"],
      ["A", "2"],
    ],
    String,
  )!;
  expect(next.colors.slice(0, 3)).toEqual([spec.colors[1], spec.colors[2], spec.colors[0]]);
  expect(chartData(next)?.categories).toEqual(["C", "A", "B"]);
});

it("五数和开收盘固定列既不可换位也不能通过粘贴扩列", () => {
  for (const kind of ["boxplot", "candlestick"] as const) {
    const initial = sheet(sampleChart(kind));
    const pos = { row: 1, col: 2 };
    for (const action of ["seriesLeft", "seriesRight", "dropSeries", "addSeries"] as const)
      expect(editGrid(initial, pos, action, String)).toBeUndefined();
    expect(
      writeGrid(initial, { row: 1, col: initial.cells[0].length - 1 }, [["5", "6"]]),
    ).toBeNull();
  }
});
