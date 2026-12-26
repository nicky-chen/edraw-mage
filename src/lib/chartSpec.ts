import { chartNames } from "./parseCardRows";
import colors from "./documentColors.json";

const examples = {
  boxplot:
    "8 12 15 10 7 11\n16 23 19 14 12 20\n25 28 33 27 23 34\n32 41 45 31 35 43\n42 49 57 47 50 56",
  candlestick: "24 31 26 30 39 37\n31 26 30 39 37 45\n20 24 22 28 33 34\n34 35 32 42 44 48",
  heatmap: "12 26 38 20 8 3\n40 65 82 46 30 5\n15 25 35 42 21 9\n19 42 87 54 34 23",
  sankey: "36 12 0 6\n0 14 21 8\n0 0 8 26",
  sunburst: "18 10 8 4\n9 7 12 2\n6 8 8 8",
  waterfall: "38 18 -12 21 -16 27",
};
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
  "stackedHorizontal",
  "stepArea",
  "outlineRadar",
  "percentBar",
  "percentHorizontal",
  "percentLine",
  "percentRadar",
  "gauge",
  "boxplot",
  "candlestick",
  "heatmap",
  "sankey",
  "sunburst",
  "waterfall",
] as const;
export type ChartKind = (typeof kinds)[number];
export function specialized(kind: ChartKind): kind is keyof typeof examples {
  return Object.hasOwn(examples, kind);
}
export function usesColorPair(kind: ChartKind) {
  return specialized(kind) && kind !== "sankey" && kind !== "sunburst";
}
export function chartDataHint(kind: ChartKind) {
  return specialized(kind)
    ? `chartEdit.specialHint.${kind}`
    : kind === "gauge"
      ? "chartEdit.gaugeHint"
      : "chartEdit.invalid";
}
export function chartLabelKey(kind: ChartKind) {
  if (kind === "bar" || kind === "line") return `rail.${kind}`;
  if (kind === "pie") return "insertMenu.pie";
  if (kind === "ring") return "insertMenu.ring";
  if (kind === "area") return "insertMenu.area";
  return `chartEdit.${kind}`;
}

const families: ChartKind[][] = [
  ["bar", "horizontal", "stacked", "stackedHorizontal", "percentBar", "percentHorizontal"],
  ["line", "smooth", "step", "area", "stepArea", "percentLine"],
  ["pie", "ring", "rose", "funnel"],
  ["scatter", "bubble"],
  ["radar", "outlineRadar", "percentRadar"],
];
export function chartVariants(kind: ChartKind) {
  const family = families.find((set) => set.includes(kind)) ?? [];
  return [...new Set([...family, "line" as const, "bar" as const])].filter((k) => k !== kind);
}
export const labelPositions = ["hidden", "top", "inside", "bottom"] as const;
export const legendPositions = [
  "hidden",
  "topLeft",
  "topCenter",
  "topRight",
  "middleLeft",
  "middleRight",
  "bottomLeft",
  "bottomCenter",
  "bottomRight",
] as const;
export const symbols = ["emptyCircle", "circle", "rect", "triangle", "diamond", "none"] as const;
export const orders = ["original", "ascending", "descending"] as const;
export const seriesTypes = ["default", "bar", "line", "smooth", "area", "scatter"] as const;
export const lineStyles = ["solid", "dashed", "dotted"] as const;
export const sliceLabels = ["namePercent", "nameValue", "category", "value", "share"] as const;
export const isSlice = (kind: ChartKind) => ["pie", "rose", "ring"].includes(kind);
const settings = ["heading", "labels", "legend", "axes", "series"] as const;
export type ChartSetting = (typeof settings)[number];
export function chartSettings(kind: ChartKind) {
  if (specialized(kind)) return settings.filter((k) => k === "heading");
  return settings.filter((k) =>
    kind === "gauge" ? k !== "legend" && k !== "labels" : k !== "axes" || !isSingle(kind),
  );
}
type SeriesStyle = {
  rightAxis?: boolean;
  lineWidth?: number;
  lineStyle?: (typeof lineStyles)[number];
  symbol: (typeof symbols)[number];
  size: number;
  type: (typeof seriesTypes)[number];
};
export const defaultSeries: SeriesStyle = { symbol: "emptyCircle", size: 6, type: "default" };
interface ChartDisplay {
  rightTitle?: string;
  rightUnit?: string;
  rightMinimum?: number;
  rightMaximum?: number;
  background?: string;
  roseType?: "area" | "radius";
  title?: string;
  titleColor?: string;
  minimum?: number;
  splits?: number;
  ticks?: boolean;
  categoryGap?: number;
  seriesGap?: number;
  sliceLabel?: (typeof sliceLabels)[number];
  decimals?: number;
  grouping?: boolean;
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
    (d.title !== undefined &&
      (typeof d.title !== "string" || d.title.length > 80 || /[\r\n]/.test(d.title))) ||
    [d.titleColor, d.background].some(
      (v) => v !== undefined && (typeof v !== "string" || !/^#[0-9a-f]{6}$/i.test(v)),
    ) ||
    [d.rightTitle, d.rightUnit].some(
      (v) => v !== undefined && (typeof v !== "string" || v.length > 48),
    ) ||
    (d.rightMinimum !== undefined && !valid(d.rightMinimum, 1e9 - 1)) ||
    (d.rightMaximum !== undefined &&
      (!valid(d.rightMaximum, 1e9) ||
        (d.rightMaximum !== 0 && d.rightMaximum <= (d.rightMinimum ?? 0)))) ||
    (d.roseType !== undefined && d.roseType !== "area" && d.roseType !== "radius") ||
    (d.minimum !== undefined &&
      (!valid(d.minimum, 1e9 - 1) || (d.maximum !== 0 && d.minimum >= d.maximum))) ||
    (d.splits !== undefined && !valid(d.splits, 20)) ||
    (d.ticks !== undefined && typeof d.ticks !== "boolean") ||
    (d.categoryGap !== undefined && !valid(d.categoryGap, 90)) ||
    (d.seriesGap !== undefined && !valid(d.seriesGap, 200)) ||
    (d.sliceLabel !== undefined && !sliceLabels.includes(d.sliceLabel)) ||
    (d.decimals !== undefined && d.decimals !== -1 && !valid(d.decimals, 8)) ||
    (d.grouping !== undefined && typeof d.grouping !== "boolean") ||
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
        (v.rightAxis === undefined || typeof v.rightAxis === "boolean") &&
        (v.lineWidth === undefined || (valid(v.lineWidth, 12) && v.lineWidth > 0)) &&
        (v.lineStyle === undefined || lineStyles.includes(v.lineStyle)) &&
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
    ...(d.background !== undefined && { background: d.background }),
    ...(d.rightTitle !== undefined && { rightTitle: d.rightTitle }),
    ...(d.rightUnit !== undefined && { rightUnit: d.rightUnit }),
    ...(d.rightMinimum !== undefined && { rightMinimum: d.rightMinimum }),
    ...(d.rightMaximum !== undefined && { rightMaximum: d.rightMaximum }),
    ...(d.roseType !== undefined && { roseType: d.roseType }),
    ...(d.title !== undefined && { title: d.title }),
    ...(d.titleColor !== undefined && { titleColor: d.titleColor }),
    ...(d.minimum !== undefined && { minimum: d.minimum }),
    ...(d.splits !== undefined && { splits: d.splits }),
    ...(d.ticks !== undefined && { ticks: d.ticks }),
    ...(d.categoryGap !== undefined && { categoryGap: d.categoryGap }),
    ...(d.seriesGap !== undefined && { seriesGap: d.seriesGap }),
    ...(d.sliceLabel !== undefined && { sliceLabel: d.sliceLabel }),
    ...(d.decimals !== undefined && { decimals: d.decimals }),
    ...(d.grouping !== undefined && { grouping: d.grouping }),
    series: d.series.map(({ symbol, size, type, lineWidth, lineStyle, rightAxis }) => ({
      symbol,
      size,
      type,
      ...(rightAxis !== undefined && { rightAxis }),
      ...(lineWidth !== undefined && { lineWidth }),
      ...(lineStyle !== undefined && { lineStyle }),
    })),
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
export const isRadar = (kind: ChartKind) =>
  ["radar", "outlineRadar", "percentRadar"].includes(kind);
export const isPercent = (kind: ChartKind) => kind.startsWith("percent");
export const isHorizontal = (kind: ChartKind) =>
  ["horizontal", "stackedHorizontal", "percentHorizontal"].includes(kind);
const stackedKind = (kind: ChartKind) =>
  kind === "stacked" || kind === "stackedHorizontal" || (isPercent(kind) && !isRadar(kind));

export const supportsRightAxis = (kind: ChartKind) =>
  !specialized(kind) &&
  !isSingle(kind) &&
  !isRadar(kind) &&
  !isHorizontal(kind) &&
  !isPercent(kind);

export function usesRightAxis(spec: ChartSpec, series: number) {
  return supportsRightAxis(spec.kind) && !!spec.display?.series[series]?.rightAxis;
}

export function chartValue(spec: ChartSpec, value: number, series?: number) {
  const percent = isPercent(spec.kind);
  const precision = spec.display?.decimals ?? -1;
  const text =
    precision >= 0 ? value.toFixed(precision) : String(percent ? Number(value.toFixed(2)) : value);
  const [whole, part] = text.split(".");
  const label =
    spec.display?.grouping && !text.includes("e")
      ? whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (part === undefined ? "" : "." + part)
      : text;
  const unit =
    series !== undefined && usesRightAxis(spec, series)
      ? spec.display?.rightUnit
      : spec.display?.unit;
  return label + (percent ? "%" : (unit ?? ""));
}

// 渲染器按名称合并图例并分配颜色。生成仅供界面用的唯一名称，避免把重名列画成同一组。
export function chartSeriesLabels(names: string[], count: number, fallback: (n: number) => string) {
  const raw = Array.from({ length: count }, (_, i) => names[i]?.trim() || fallback(i + 1));
  const reserved = new Set(raw);
  const seen = new Set<string>();
  return raw.map((name) => {
    let label = name;
    if (seen.has(name)) {
      let i = 2;
      do {
        label = name + " (" + i++ + ")";
      } while (reserved.has(label) || seen.has(label));
    }
    seen.add(label);
    return label;
  });
}

export function joinChartNames(list: string[]) {
  return list
    .map((name) => (/[,，"]/.test(name) ? '"' + name.replaceAll('"', '""') + '"' : name))
    .join(",");
}

export const defaultChartColors = () =>
  [8, 11, 14, 18, 16, 6, 12, 17].map((i) => colors.palette[i]);

export function chartColor(spec: ChartSpec, index: number) {
  return spec.colors[index] ?? spec.colors[index % 8];
}

export function sampleChart(kind: ChartKind): ChartSpec {
  const multi = stackedKind(kind) || isPercent(kind);
  return {
    kind,
    data: specialized(kind)
      ? examples[kind]
      : kind === "gauge"
        ? "72"
        : "12 25 18 39 26 45" + (multi ? "\n15 14 9 17 22 16" : ""),
    categories: "",
    names: "",
    labels: "hidden",
    angle: 0,
    distance: 5,
    legend: multi ? "bottomCenter" : "hidden",
    stacked: stackedKind(kind),
    colors: defaultChartColors(),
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
export const isSingle = (kind: ChartKind) =>
  ["ring", "rose", "pie", "funnel", "gauge", "waterfall"].includes(kind);
function sourceRows(data: string) {
  return data
    .trim()
    .split(/[\r\n]+/)
    .map((row) => row.trim().split(/\s*[,，;；]\s*|\s+/));
}
export function chartData(spec: ChartSpec) {
  const rows = sourceRows(spec.data).map((row) => row.map((cell) => (cell ? Number(cell) : NaN)));
  const n = rows[0].length;
  const signed = ["boxplot", "waterfall", "heatmap"].includes(spec.kind);
  if (
    !spec.data.trim() ||
    n < (isRadar(spec.kind) ? 3 : spec.kind === "gauge" ? 1 : 2) ||
    n > (spec.kind === "gauge" ? 6 : 100) ||
    rows.length > (isSingle(spec.kind) ? 1 : 8) ||
    !rows.every(
      (row) =>
        row.length === n &&
        row.every((x) => Number.isFinite(x) && x >= (signed ? -1e9 : 0) && x <= 1e9),
    ) ||
    (spec.kind !== "gauge" && !rows.some((row) => row.some((x) => x !== 0)))
  )
    return null;
  if (
    spec.kind === "boxplot" &&
    (rows.length !== 5 || rows.slice(1).some((row, i) => row.some((v, j) => v < rows[i][j])))
  )
    return null;
  if (
    spec.kind === "candlestick" &&
    (rows.length !== 4 ||
      rows[0].some(
        (open, i) =>
          rows[2][i] > Math.min(open, rows[1][i]) || rows[3][i] < Math.max(open, rows[1][i]),
      ))
  )
    return null;
  const names = chartNames(spec.names)?.map((v) => v.trim());
  const categories = chartNames(spec.categories)?.map((v) => v.trim());
  if (!names || !categories || categories.length > n || names.length > rows.length) return null;
  const order = specialized(spec.kind) ? "original" : (spec.display?.order ?? "original");
  const indices = rows[0].map((_, i) => i);
  if (order !== "original")
    indices.sort((a, b) => (rows[0][a] - rows[0][b]) * (order === "ascending" ? 1 : -1));
  const ordered = rows.map((row) => indices.map((i) => row[i]));
  const totals = indices.map((i) => rows.reduce((sum, row) => sum + row[i], 0));
  return {
    rows: isPercent(spec.kind)
      ? ordered.map((row) => row.map((value, i) => (totals[i] ? (value / totals[i]) * 100 : 0)))
      : ordered,
    names,
    indices,
    categories: indices.map((index) => categories[index] || String(index + 1)),
  };
}
export function encodeChart(spec: ChartSpec) {
  return btoa(
    Array.from(new TextEncoder().encode(JSON.stringify({ ...spec, quotedNames: true })), (c) =>
      String.fromCharCode(c),
    ).join(""),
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
      colors.length < 8 ||
      colors.length > 100 ||
      !colors.every((c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c))
    )
      return;
    const display = displayOptions(raw.display);
    if (raw.display !== undefined && !display) return;
    const restore = (text: string) =>
      raw.quotedNames === true || !text.includes('"') ? text : joinChartNames(text.split(/[,，]/));
    const spec = {
      ...(display ? { display } : {}),
      kind,
      data,
      categories: restore(categories),
      names: restore(names),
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
  if (kind === spec.kind) return spec;
  const next = { ...spec, kind, stacked: stackedKind(kind) };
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
  const raw = sourceRows(spec.data);
  return [
    [categoryLabel, ...data.rows.map((_, i) => data.names[i] || seriesName(i + 1))],
    ...data.categories.map((name, j) => [name, ...raw.map((series) => series[j])]),
  ];
}

export function chartFromSheet(spec: ChartSpec, values: string[][]): ChartSpec | null {
  const [headers, ...body] = values;
  if (
    !headers ||
    headers.length < 2 ||
    headers.length > 9 ||
    body.length < 1 ||
    body.length > 100 ||
    body.some((row) => row.length !== headers.length)
  )
    return null;
  const labels = headers.slice(1).map((name) => name.trim());
  const classes = body.map((row) => row[0].trim());
  if ([...classes, ...labels].some((name) => /[\r\n]/.test(name))) return null;
  if (
    body.some((row) =>
      row.slice(1).some((s) => !/^[-+]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(s.trim())),
    )
  )
    return null;
  const data = labels.map((_, i) => body.map((row) => row[i + 1].trim()).join(" ")).join("\n");
  const categories = joinChartNames(classes);
  const names = joinChartNames(labels);
  if (data.length > 12000 || categories.length > 1024 || names.length > 512) return null;
  const next = { ...spec, data, categories, names };
  return chartData(next) ? next : null;
}
