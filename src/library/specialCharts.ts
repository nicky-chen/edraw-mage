import type { ChartSpec } from "@/lib/chartSpec";

// 输入表以行为系列、列为类别。只生成本地 ECharts 配置，不从文档读取外部 option。
export function specialOptions(
  spec: ChartSpec,
  rows: number[][],
  categories: string[],
  names: string[],
  header: number,
) {
  const [a, b] = spec.colors;
  const axes = {
    grid: { top: header + 24, left: 54, right: 24, bottom: 40, containLabel: true },
    xAxis: { type: "category", data: categories, axisLabel: { width: 84, overflow: "truncate" } },
    yAxis: { type: "value", scale: true },
  };
  const columns = categories.map((_, j) => rows.map((row) => row[j]));
  switch (spec.kind) {
    case "boxplot":
      return {
        ...axes,
        series: [{ type: "boxplot", data: columns, itemStyle: { color: b, borderColor: a } }],
      };
    case "candlestick":
      return {
        ...axes,
        series: [
          {
            type: "candlestick",
            data: columns,
            itemStyle: { color: a, color0: b, borderColor: a, borderColor0: b },
          },
        ],
      };
    case "heatmap": {
      const min = Math.min(...rows.flat()),
        max = Math.max(...rows.flat());
      return {
        ...axes,
        yAxis: {
          type: "category",
          data: names,
          inverse: true,
          axisLabel: { width: 84, overflow: "truncate" },
        },
        visualMap: {
          show: false,
          min,
          max: max === min ? max + 1 : max,
          dimension: 2,
          inRange: { color: [a, b] },
        },
        series: [
          {
            type: "heatmap",
            data: rows.flatMap((row, y) => row.map((v, x) => [x, y, v])),
            itemStyle: { borderWidth: 1, borderColor: "white" },
            label: { show: categories.length <= 10 },
          },
        ],
      };
    }
    case "waterfall": {
      // 辅助系列从零垫至增减区间的下沿，跨零时也按数值相加。
      let total = 0;
      const bases = rows[0].map((v) => {
        const before = total;
        total += v;
        return Math.min(before, total);
      });
      const bar = { type: "bar", stack: "delta", stackStrategy: "all" };
      return {
        ...axes,
        yAxis: { type: "value" },
        series: [
          { ...bar, data: bases, silent: true, itemStyle: { color: "transparent" } },
          {
            ...bar,
            data: rows[0].map((v) => ({
              value: Math.abs(v),
              itemStyle: { color: v >= 0 ? a : b },
            })),
          },
        ],
      };
    }
    case "sankey": {
      // 索引为节点标识，避免两端同名时被合并成自环。零流量不生成边或孤立节点。
      const sources = names.flatMap((name, i) =>
        rows[i].some(Boolean)
          ? [{ name: "s" + i, caption: name, itemStyle: { color: spec.colors[i] } }]
          : [],
      );
      const targets = categories.flatMap((name, j) =>
        columns[j].some(Boolean)
          ? [{ name: "t" + j, caption: name, itemStyle: { color: spec.colors[j % 8] } }]
          : [],
      );
      const links = rows.flatMap((row, i) =>
        row.flatMap((v, j) => (v ? [{ source: "s" + i, target: "t" + j, value: v }] : [])),
      );
      return {
        series: [
          {
            type: "sankey",
            top: header + 16,
            bottom: 16,
            left: 16,
            right: 120,
            nodeGap: Math.min(10, Math.floor(140 / targets.length)),
            nodeAlign: "justify",
            layoutIterations: 0,
            data: [...sources, ...targets],
            links,
            lineStyle: { color: "source", opacity: 0.36 },
            label: {
              show: targets.length <= 18,
              width: 96,
              overflow: "truncate",
              formatter: ({ data }: { data: { caption: string } }) => data.caption,
            },
          },
        ],
      };
    }
    case "sunburst": {
      const data = rows.flatMap((row, i) =>
        row.some(Boolean)
          ? [
              {
                name: names[i],
                itemStyle: { color: spec.colors[i] },
                children: row.flatMap((v, j) =>
                  v
                    ? [
                        {
                          name: categories[j],
                          value: v,
                          itemStyle: { color: spec.colors[i], opacity: 1 - 0.13 * (j % 5) },
                        },
                      ]
                    : [],
                ),
              },
            ]
          : [],
      );
      return {
        series: [
          {
            type: "sunburst",
            data,
            sort: null,
            radius: ["12%", "86%"],
            center: ["50%", 190 + header / 2],
            label: { show: rows.length * categories.length <= 32, width: 65, overflow: "truncate" },
          },
        ],
      };
    }
    default:
      throw new Error("Unsupported chart type");
  }
}
