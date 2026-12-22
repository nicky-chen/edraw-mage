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
export function chartLabelKey(kind: ChartKind) {
  if (kind === "bar" || kind === "line") return `rail.${kind}`;
  if (kind === "pie") return "insertMenu.pie";
  if (kind === "ring") return "insertMenu.ring";
  if (kind === "area") return "insertMenu.area";
  return `chartEdit.${kind}`;
}

const families: ChartKind[][] = [
  ["bar", "horizontal", "stacked"],
  ["line", "smooth", "step", "area"],
  ["pie", "ring", "rose", "funnel"],
  ["scatter", "bubble"],
  ["radar"],
];
export function chartVariants(kind: ChartKind) {
  const family = families.find((set) => set.includes(kind)) ?? [];
  return [...new Set([...family.filter((k) => k !== kind), "line" as const, "bar" as const])];
}
export const labelPositions = ["hidden", "top", "inside", "bottom"] as const;
export const legendPositions = [
  "hidden",
  "topCenter",
  "topRight",
  "middleRight",
  "bottomCenter",
] as const;
export const symbols = ["emptyCircle", "circle", "rect", "triangle", "diamond", "none"] as const;
export const orders = ["original", "ascending", "descending"] as const;
export const seriesTypes = ["default", "bar", "line", "smooth", "area", "scatter"] as const;
type SeriesStyle = {
  symbol: (typeof symbols)[number];
  size: number;
  type: (typeof seriesTypes)[number];
};
export const defaultSeries: SeriesStyle = { symbol: "emptyCircle", size: 6, type: "default" };
interface ChartDisplay {
  order: (typeof orders)[number];
  grid: boolean;
  axisLine: boolean;
  axisLabels: boolean;
  xTitle: string;
  yTitle: string;
  unit: string;
  maximum: number;
  radarShape: boolean;
  inner: number;
  round: number;
  series: SeriesStyle[];
}
export const defaultDisplay: ChartDisplay = {
  order: "original",
  grid: true,
  axisLine: true,
  axisLabels: true,
  xTitle: "",
  yTitle: "",
  unit: "",
  maximum: 0,
  radarShape: false,
  inner: 55,
  round: 0,
  series: [],
};

// 旧图表没有显示设置。只接受已知字段，系列的大小和枚举也要逐项验证。
function displayOptions(value: unknown): ChartDisplay | undefined {
  if (!value || typeof value !== "object") return;
  const d = value as ChartDisplay;
  const valid = (v: number, max: number) => Number.isInteger(v) && v >= 0 && v <= max;
  if (
    !orders.includes(d.order) ||
    ![d.grid, d.axisLine, d.axisLabels, d.radarShape].every((v) => typeof v === "boolean") ||
    ![d.xTitle, d.yTitle, d.unit].every((v) => typeof v === "string" && v.length <= 48) ||
    !valid(d.maximum, 1e9) ||
    !valid(d.inner, 90) ||
    !valid(d.round, 32) ||
    !Array.isArray(d.series) ||
    d.series.length > 8 ||
    !d.series.every(
      (v) =>
        v &&
        symbols.includes(v.symbol) &&
        seriesTypes.includes(v.type) &&
        valid(v.size, 48) &&
        v.size > 0,
    )
  )
    return;
  const {
    order,
    grid,
    axisLine,
    axisLabels,
    xTitle,
    yTitle,
    unit,
    maximum,
    radarShape,
    inner,
    round,
  } = d;
  return {
    order,
    grid,
    axisLine,
    axisLabels,
    xTitle,
    yTitle,
    unit,
    maximum,
    radarShape,
    inner,
    round,
    series: d.series.map(({ symbol, size, type }) => ({ symbol, size, type })),
  };
}

export interface ChartSpec {
  display?: ChartDisplay;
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
/** 只解析模板明确标出的阶段，不用手绘形状的位置猜测数据。 */
export function funnelDraft(labels: string[]): ChartSpec | null {
  const names: string[] = [],
    values: string[] = [];
  for (const label of labels) {
    const match = /^([^,，\n]+?)\s+(\d+(?:\.\d+)?)$/.exec(label.trim());
    if (!match) return null;
    names.push(match[1]);
    values.push(match[2]);
  }
  const spec = { ...sampleChart("funnel"), categories: names.join(","), data: values.join(" ") };
  return chartData(spec) ? spec : null;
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
  const order = spec.display?.order ?? "original";
  const indices = rows[0].map((_, i) => i);
  if (order !== "original")
    indices.sort((a, b) => (rows[0][a] - rows[0][b]) * (order === "ascending" ? 1 : -1));
  return {
    rows: rows.map((row) => indices.map((i) => row[i])),
    names,
    categories: indices.map((index) => categories[index] || String(index + 1)),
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
    const display = displayOptions(raw.display);
    if (raw.display !== undefined && !display) return;
    const spec = {
      ...(display ? { display } : {}),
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

export function changeChartType(spec: ChartSpec, kind: ChartKind): ChartSpec {
  const next = { ...spec, kind, stacked: kind === "stacked" };
  if (spec.display)
    next.display = {
      ...spec.display,
      series: spec.display.series.map((s) => ({ ...s, type: "default" })),
    };
  return next;
}

/** 文件以类别为行、系列为列。显示排序不改变源数据的行序。 */
export function chartSheet(
  spec: ChartSpec,
  categoryLabel: string,
  seriesName: (n: number) => string,
) {
  const data = chartData({ ...spec, display: undefined });
  if (!data) return null;
  return [
    [categoryLabel, ...data.rows.map((_, i) => data.names[i] || seriesName(i + 1))],
    ...data.categories.map((name, j) => [name, ...data.rows.map((series) => String(series[j]))]),
  ];
}

export function chartFromSheet(spec: ChartSpec, values: string[][]): ChartSpec | null {
  const [headers, ...body] = values;
  if (
    !headers ||
    headers.length < 2 ||
    headers.length > 9 ||
    body.length < 2 ||
    body.length > 100 ||
    body.some((row) => row.length !== headers.length)
  )
    return null;
  // 图表名称在编辑框内按中英文逗号分隔，不能静默拆分文件里的同名字段。
  const labels = headers.slice(1).map((name) => name.trim());
  const classes = body.map((row) => row[0].trim());
  if ([...classes, ...labels].some((name) => /[,，\r\n]/.test(name))) return null;
  if (
    body.some((row) =>
      row.slice(1).some((s) => !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.trim())),
    )
  )
    return null;
  const data = labels.map((_, i) => body.map((row) => row[i + 1].trim()).join(" ")).join("\n");
  const categories = classes.join(",");
  const names = labels.join(",");
  if (data.length > 12000 || categories.length > 1024 || names.length > 512) return null;
  const next = { ...spec, data, categories, names };
  return chartData(next) ? next : null;
}
