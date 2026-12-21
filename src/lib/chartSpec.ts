import colors from "./documentColors.json";

export const kinds = [
  "bar",
  "line",
  "pie",
  "ring",
  "area",
  "horizontal",
  "stacked",
  "smooth",
  "step",
  "scatter",
  "rose",
  "funnel",
  "radar",
  "bubble",
] as const;
export type ChartKind = (typeof kinds)[number];
export const labelPositions = ["hidden", "top", "inside", "bottom"] as const;
export const legendPositions = [
  "hidden",
  "topCenter",
  "topRight",
  "middleRight",
  "bottomCenter",
] as const;
export interface ChartSpec {
  kind: ChartKind;
  data: string;
  categories: string;
  names: string;
  legend: (typeof legendPositions)[number];
  labels: (typeof labelPositions)[number];
  angle: number;
  distance: number;
  stacked: boolean;
  colors: string[];
}
export function sampleChart(kind: ChartKind): ChartSpec {
  return {
    kind,
    data: "12 25 18 39 26 45" + (kind === "stacked" ? "\n15 14 9 17 22 16" : ""),
    categories: "",
    names: "",
    labels: "hidden",
    angle: 0,
    distance: 5,
    legend: kind === "stacked" ? "bottomCenter" : "hidden",
    stacked: kind === "stacked",
    colors: [8, 11, 14, 18, 16, 6, 12, 17].map((i) => colors.palette[i]),
  };
}
export const isSingle = (kind: ChartKind) => ["ring", "rose", "pie", "funnel"].includes(kind);
export function chartData(spec: ChartSpec) {
  const rows = spec.data
    .trim()
    .split(/[\r\n]+/)
    .map((row) =>
      row
        .trim()
        .split(/[\s,，;；]+/)
        .map(Number),
    );
  const n = rows[0].length;
  if (
    !spec.data.trim() ||
    n < (spec.kind === "radar" ? 3 : 2) ||
    n > 100 ||
    rows.length > (isSingle(spec.kind) ? 1 : 8) ||
    !rows.every(
      (row) => row.length === n && row.every((x) => Number.isFinite(x) && x >= 0 && x <= 1e9),
    ) ||
    !rows.some((row) => row.some((x) => x > 0))
  )
    return null;
  const list = (s: string) => s.split(/[,，]/).map((v) => v.trim());
  const names = list(spec.names);
  const categories = list(spec.categories);
  if (categories.length > n || names.length > rows.length) return null;
  return {
    rows,
    names,
    categories: rows[0].map((_, index) => categories[index] || String(index + 1)),
  };
}
export function encodeChart(spec: ChartSpec) {
  return btoa(
    Array.from(new TextEncoder().encode(JSON.stringify(spec)), (c) => String.fromCharCode(c)).join(
      "",
    ),
  );
}
// 只还原本应用写入的有限数据。外部 SVG 不能提供渲染选项、脚本、资源地址或格式化函数。
export function readChart(url?: string): ChartSpec | undefined {
  if (!url?.startsWith("data:image/svg+xml;base64,") || url.length > 2000000) return;
  try {
    const match = /<metadata id="local-chart-v1">([A-Za-z0-9+/=]+)<\/metadata>/.exec(
      atob(url.slice(url.indexOf(",") + 1)),
    );
    if (!match || match[1].length > 65536) return;
    const raw = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0))),
    );
    const { kind, data, categories, names, labels, legend, stacked, colors, angle, distance } = raw;
    if (
      !kinds.includes(kind) ||
      typeof data !== "string" ||
      data.length > 12000 ||
      typeof categories !== "string" ||
      categories.length > 1024 ||
      typeof names !== "string" ||
      names.length > 512 ||
      !labelPositions.includes(labels) ||
      !legendPositions.includes(legend) ||
      typeof stacked !== "boolean" ||
      !Number.isInteger(angle) ||
      angle < -90 ||
      angle > 90 ||
      !Number.isInteger(distance) ||
      distance < 0 ||
      distance > 20 ||
      !Array.isArray(colors) ||
      colors.length !== 8 ||
      !colors.every((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))
    )
      return;
    const spec = {
      kind,
      data,
      categories,
      names,
      labels,
      legend,
      stacked,
      colors,
      angle,
      distance,
    };
    return chartData(spec) ? spec : undefined;
  } catch {
    return;
  }
}

/** 仅在创建新文档时生成。重新打开时以资源里保存的数据为准。 */
export function templateChart(template: string, t: (key: string) => string): ChartSpec | undefined {
  switch (template) {
    case "chart_pie":
      return {
        ...sampleChart("pie"),
        data: "50 25 25",
        categories: t("chartEdit.budget"),
        legend: "middleRight",
        labels: "inside",
      };
    case "chart_compare":
      return {
        ...sampleChart("bar"),
        data: "120 180 210 260\n150 140 230 200",
        categories: "Q1,Q2,Q3,Q4",
        names: t("chartEdit.products"),
        legend: "topCenter",
        labels: "top",
      };
    case "chart_line":
    case "chart_bar": {
      const line = template === "chart_line";
      return {
        ...sampleChart(line ? "line" : "bar"),
        data: line
          ? "120 160 140 200 250 230 280 310 290 340 380 430"
          : "120 180 150 210 260 240 300 280 320 360 310 420",
        categories: t("chartEdit.months"),
      };
    }
  }
}
