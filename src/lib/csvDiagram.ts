// CSV → Mermaid：把表格里的几列挑出来当节点与关系，拼成流程图或思维导图的 Mermaid 源码，插入仍走
// `mermaid_insert`（引擎不另开命令）。解析复用 `parseCardRows` 的 `readTableText`（引号、引号内换行
// 都认），分隔符按第一行自动认（制表符多就当 TSV）。粘贴里的自动分流只认制表符，逗号 CSV 走这里。

import { readTableText } from "./parseCardRows";

export type CsvKind = "flowchart" | "mindmap";

export interface CsvMapping {
  kind: CsvKind;
  /** 第一行是不是表头。 */
  header: boolean;
  /** 编号列（认节点用的键）。 */
  id: number;
  /** 名称列（节点上显示的字）。 */
  name: number;
  /** 父节点列（思维导图）。 */
  parent: number;
  /** 起点 / 终点列（流程图）。 */
  from: number;
  to: number;
}

/** 表格的上限：再多就当不是表格。 */
const LIMITS = { rows: 500, cols: 50 };

/** 解析 CSV / TSV：第一行里制表符比逗号多就按制表符拆。读不出（超上限、引号没闭合）回 `null`。 */
export function parseCsv(text: string): string[][] | null {
  const firstLine = text.replace(/^\uFEFF/, "").split(/\r?\n/)[0] ?? "";
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;
  const rows = readTableText(text, tabs > commas ? "\t" : ",", LIMITS);
  return rows && rows.length >= 2 && rows[0].length >= 2 ? rows : null;
}

/** 猜第一行是不是表头：有两格以上不是数字（表头多是文字）就当表头。 */
function hasHeader(rows: string[][]): boolean {
  return (
    rows[0].filter((cell) => cell.trim() !== "" && !/^-?\d+(\.\d+)?$/.test(cell.trim())).length >= 2
  );
}

/** 按行列数猜一组默认映射：两列是起点 → 终点，三列是编号 / 名称 / 父节点或终点。 */
export function defaultMapping(rows: string[][]): CsvMapping {
  const cols = rows[0].length;
  return {
    kind: cols >= 3 ? "mindmap" : "flowchart",
    header: hasHeader(rows),
    id: 0,
    name: Math.min(1, cols - 1),
    parent: Math.min(2, cols - 1),
    from: 0,
    to: Math.min(1, cols - 1),
  };
}

/** 节点文字的引号：与引擎 `outline_text::to_mermaid` 同一种写法（井号与引号转成实体）。 */
function quote(text: string): string {
  return `"${text.replace(/#/g, "#35;").replace(/"/g, "#quot;")}"`;
}

/**
 * 拼成 Mermaid 源码：流程图是「编号 → 名称」的节点表加起点 → 终点的边（自动布局交给引擎）；
 * 思维导图按父节点列搭树，多个根的时候用一个汇总根收拢。没有一条关系回 `null`。
 */
export function toMermaid(rows: string[][], mapping: CsvMapping): string | null {
  const header = mapping.header;
  const body = header ? rows.slice(1) : rows;
  const cell = (row: string[], column: number) => (row[column] ?? "").trim();
  if (mapping.kind === "flowchart") {
    // 有单独的编号 / 名称两列时节点显示名称；编号列就是起点列（两列的边表）时节点就显示自己的编号
    const labelled = mapping.id !== mapping.from && mapping.id !== mapping.to;
    const names = new Map<string, string>();
    if (labelled) for (const row of body) names.set(cell(row, mapping.id), cell(row, mapping.name));
    const order: string[] = [];
    const index = (id: string) => {
      if (!order.includes(id)) order.push(id);
      return `n${order.indexOf(id)}`;
    };
    const edges: [string, string][] = [];
    for (const row of body) {
      const from = cell(row, mapping.from);
      const to = cell(row, mapping.to);
      if (from && to && from !== to) edges.push([index(from), index(to)]);
    }
    if (!edges.length) return null;
    const nodes = order.map((id) => `  ${index(id)}(${quote(names.get(id) ?? id)})`);
    return ["flowchart LR", ...nodes, ...edges.map(([a, b]) => `  ${a} --> ${b}`)].join("\n");
  }
  // 思维导图：编号 → 名称、父节点 → 子编号
  const label = new Map<string, string>();
  const children = new Map<string, string[]>();
  for (const row of body) {
    const id = cell(row, mapping.id);
    if (!id || label.has(id)) continue;
    label.set(id, cell(row, mapping.name) || id);
    children.set(id, []);
  }
  const placed = new Set<string>();
  const roots: string[] = [];
  for (const row of body) {
    const id = cell(row, mapping.id);
    const parent = cell(row, mapping.parent);
    if (!id || placed.has(id)) continue;
    placed.add(id);
    if (parent && parent !== id && children.has(parent)) children.get(parent)?.push(id);
    else roots.push(id);
  }
  if (!label.size) return null;
  const lines = ["mindmap"];
  let next = 0;
  const seen = new Set<string>();
  const walk = (id: string, depth: number) => {
    if (seen.has(id)) return;
    seen.add(id);
    lines.push(`${"  ".repeat(depth + 1)}n${next++}(${quote(label.get(id) ?? id)})`);
    for (const child of children.get(id) ?? []) walk(child, depth + 1);
  };
  if (roots.length === 1) walk(roots[0], 0);
  else {
    // 多个根（或互为父子的环）：用一个汇总根收拢，名字取名称列的表头；根一个都没有就全挂上去
    lines.push(`  n${next++}(${quote(header ? cell(rows[0], mapping.name) || "root" : "root")})`);
    for (const id of roots.length ? roots : [...label.keys()]) walk(id, 1);
  }
  return lines.join("\n");
}
