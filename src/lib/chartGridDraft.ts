import {
  chartColor,
  defaultChartColors,
  chartFromSheet,
  chartSheet,
  defaultSeries,
  isRadar,
  isSingle,
  usesColorPair,
  sampleChart,
  type ChartSpec,
} from "./chartSpec";

export interface GridDraft {
  cells: string[][];
  spec: ChartSpec;
}

export interface CellAddress {
  row: number;
  col: number;
}

export type GridAction =
  | "addCategory"
  | "dropCategory"
  | "categoryUp"
  | "categoryDown"
  | "addSeries"
  | "dropSeries"
  | "seriesLeft"
  | "seriesRight";

export function gridLimits(spec: ChartSpec) {
  return {
    minRows: isRadar(spec.kind) ? 4 : spec.kind === "gauge" ? 2 : 3,
    rows: spec.kind === "gauge" ? 7 : 101,
    cols:
      spec.kind === "boxplot" ? 6 : spec.kind === "candlestick" ? 5 : isSingle(spec.kind) ? 2 : 9,
  };
}

export function gridActions({ cells, spec }: GridDraft, { row, col }: CellAddress) {
  const { minRows, rows, cols } = gridLimits(spec);
  const width = cells[0].length;
  const fixed = spec.kind === "boxplot" || spec.kind === "candlestick";
  return {
    addCategory: cells.length < rows,
    dropCategory: row > 0 && cells.length > minRows,
    categoryUp: row > 1,
    categoryDown: row > 0 && row < cells.length - 1,
    addSeries: !fixed && width < cols,
    dropSeries: !fixed && col > 0 && width > 2,
    seriesLeft: !fixed && col > 1,
    seriesRight: !fixed && col > 0 && col < width - 1,
  };
}

export function setGridColor(spec: ChartSpec, index: number, value: string): ChartSpec {
  const colors = Array.from({ length: Math.max(index + 1, spec.colors.length) }, (_, i) =>
    i === index ? value : chartColor(spec, i),
  );
  return { ...spec, colors };
}

// 记录原来的位置，允许重名系列。null 表示刚插入的系列或类别。
function remap(spec: ChartSpec, sources: (number | null)[]) {
  if (usesColorPair(spec.kind)) return spec;
  const defaults = defaultChartColors();
  const taken = new Set(sources.flatMap((i) => (i === null ? [] : [chartColor(spec, i)])));
  const colors = sources.map((source, i) => {
    if (source !== null) return chartColor(spec, source);
    const color = defaults.find((c) => !taken.has(c)) ?? defaults[i % defaults.length];
    taken.add(color);
    return color;
  });
  while (colors.length < 8) colors.push(defaults[colors.length]);
  const next = { ...spec, colors };
  if (spec.display && !isSingle(spec.kind)) {
    const original = spec.display.series;
    const base =
      spec.kind === "bubble"
        ? { ...defaultSeries, symbol: "circle" as const, size: 42 }
        : defaultSeries;
    const styles = sources.map((i) => (i === null ? undefined : original[i]));
    while (styles.length && !styles.at(-1)) styles.pop();
    next.display = { ...spec.display, series: styles.map((s) => s ?? base) };
  }
  return next;
}

function resize(draft: GridDraft, cells: string[][]): GridDraft {
  const count = (rows: string[][]) =>
    (isSingle(draft.spec.kind) ? rows.length : rows[0].length) - 1;
  const from = count(draft.cells),
    to = count(cells);
  return {
    cells,
    spec:
      from === to
        ? draft.spec
        : remap(
            draft.spec,
            Array.from({ length: to }, (_, i) => (i < from ? i : null)),
          ),
  };
}

export function writeGrid(draft: GridDraft, { row, col }: CellAddress, block: string[][] | null) {
  const { cells, spec } = draft;
  const { rows, cols } = gridLimits(spec);
  if (
    !block?.[0]?.length ||
    row + block.length > rows ||
    col + block[0].length > cols ||
    block.some((line) => line.length !== block[0].length)
  )
    return null;
  const w = Math.max(cells[0].length, col + block[0].length);
  const h = Math.max(cells.length, row + block.length);
  return resize(
    draft,
    Array.from({ length: h }, (_, r) =>
      cells[r]?.length === w && !block[r - row]
        ? cells[r]
        : Array.from({ length: w }, (_, c) => block[r - row]?.[c - col] ?? cells[r]?.[c] ?? ""),
    ),
  );
}

export function resetGrid(draft: GridDraft, name: (n: number) => string) {
  const sample = sampleChart(draft.spec.kind);
  return resize(draft, chartSheet(sample, draft.cells[0][0], name)!);
}

export function editGrid(
  draft: GridDraft,
  at: CellAddress,
  action: GridAction,
  name: (n: number) => string,
) {
  if (!gridActions(draft, at)[action]) return;
  const { cells, spec } = draft;
  const row = ["addCategory", "dropCategory", "categoryUp", "categoryDown"].includes(action);
  const size = row ? cells.length : cells[0].length;
  const index = (row ? at.row : at.col) || size - 1;
  const sources: (number | null)[] = Array.from({ length: size - 1 }, (_, i) => i);
  let target = index;
  if (action === "addCategory" || action === "addSeries") {
    sources.splice(index, 0, null);
    target++;
  } else if (action === "dropCategory" || action === "dropSeries") {
    sources.splice(index - 1, 1);
    target = Math.min(index, size - 2);
  } else {
    target += action === "categoryUp" || action === "seriesLeft" ? -1 : 1;
    [sources[index - 1], sources[target - 1]] = [sources[target - 1], sources[index - 1]];
  }
  const existing = new Set(row ? cells.slice(1).map((line) => line[0]) : cells[0].slice(1));
  let n = size;
  while (n < size * 2 && existing.has(row ? String(n) : name(n))) n++;
  const updated = row
    ? [
        cells[0],
        ...sources.map((source) =>
          source === null
            ? [String(n), ...Array<string>(cells[0].length - 1).fill("0")]
            : cells[source + 1],
        ),
      ]
    : cells.map((line, r) => [
        line[0],
        ...sources.map((source) =>
          source === null ? (r === 0 ? name(n) : "0") : line[source + 1],
        ),
      ]);
  return {
    draft: { cells: updated, spec: row === isSingle(spec.kind) ? remap(spec, sources) : spec },
    focus: row ? { ...at, row: target } : { ...at, col: target },
  };
}

export function gridResult(draft: GridDraft) {
  return chartFromSheet(draft.spec, draft.cells);
}

// 文件可能重新排过行列，按原始顺序逐次消费同名项。表内改名仍直接走 gridResult。
export function importChartSheet(spec: ChartSpec, values: string[][], name: (n: number) => string) {
  const next = chartFromSheet(spec, values);
  if (!next) return null;
  const original = chartSheet(spec, "", name);
  if (!original) return next;
  const labels = (table: string[][]) =>
    (isSingle(spec.kind) ? table.slice(1).map((row) => row[0]) : table[0].slice(1)).map((label) =>
      label.trim(),
    );
  const before = labels(original);
  const after = labels(values);
  const available = new Set(before.keys());
  const sources = after.map((label) => {
    const index = before.findIndex((text, i) => !!label && text === label && available.has(i));
    if (index < 0) return null;
    available.delete(index);
    return index;
  });
  const positional = sources.every((source) => source === null);
  const matched = sources.map(
    (source, i) => source ?? ((positional || !after[i]) && available.has(i) ? i : null),
  );
  if (matched.length === before.length && matched.every((v, i) => v === i)) return next;
  return remap(next, matched);
}
