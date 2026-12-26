import { expect, it } from "vitest";
import { sampleChart, chartData, type ChartKind } from "@/lib/chartSpec";
import { specialOptions } from "./specialCharts";
function options(kind: ChartKind, data: string) {
  const spec = { ...sampleChart(kind), data };
  const { rows, categories } = chartData(spec)!;
  return specialOptions(spec, rows, categories, ["1", "2"], 0);
}
it("盒须图与 K 线按列组装，热力图保留行列和负值", () => {
  expect(options("boxplot", "-1 2\n2 3\n3 4\n4 5\n5 6").series[0].data).toEqual([
    [-1, 2, 3, 4, 5],
    [2, 3, 4, 5, 6],
  ]);
  expect(options("candlestick", "3 4\n4 3\n1 2\n5 6").series[0].data).toEqual([
    [3, 4, 1, 5],
    [4, 3, 2, 6],
  ]);
  expect(options("heatmap", "-1 3\n2 4")).toMatchObject({
    visualMap: { min: -1, max: 4 },
    series: [
      {
        data: [
          [0, 0, -1],
          [1, 0, 3],
          [0, 1, 2],
          [1, 1, 4],
        ],
      },
    ],
  });
});
it("桑基图左右同名不会自环，零值不产生节点或旭日扇区", () => {
  expect(options("sankey", "3 0\n0 0").series[0]).toMatchObject({
    data: [
      { name: "s0", caption: "1" },
      { name: "t0", caption: "1" },
    ],
    links: [{ source: "s0", target: "t0", value: 3 }],
  });
  expect(options("sunburst", "3 0\n0 2").series[0].data).toMatchObject([
    { name: "1", children: [{ name: "1", value: 3 }] },
    { name: "2", children: [{ name: "2", value: 2 }] },
  ]);
});
it("瀑布跨越零轴且保留涨跌的前后值", () => {
  expect(options("waterfall", "3 -8 -1 10").series).toMatchObject([
    { data: [0, -5, -6, -6] },
    { stackStrategy: "all", data: [{ value: 3 }, { value: 8 }, { value: 1 }, { value: 10 }] },
  ]);
});
