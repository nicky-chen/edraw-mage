// 两版 Mermaid 源码的逐行比较：给「版本卡片 · 高亮改动」与对比视图用。纯函数，不依赖编辑器。

type MermaidDiffKind = "same" | "added" | "removed";

export interface MermaidDiffLine {
  kind: MermaidDiffKind;
  text: string;
  /** 在旧版 / 新版里的行号（从 1 起；没有这一行时为 null）。 */
  before: number | null;
  after: number | null;
}

function linesOf(source: string): string[] {
  if (!source) return [];
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/** 逐行 LCS：返回按「旧版 → 新版」顺序排的变更行（删除行紧跟在新版对应位置前）。 */
export function diffMermaid(before: string, after: string): MermaidDiffLine[] {
  const old = linesOf(before);
  const next = linesOf(after);
  const rows = old.length + 1;
  const cols = next.length + 1;
  const lcs = Array.from({ length: rows }, () => new Uint32Array(cols));
  for (let i = old.length - 1; i >= 0; i--) {
    for (let j = next.length - 1; j >= 0; j--) {
      lcs[i]![j] =
        old[i] === next[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: MermaidDiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < old.length || j < next.length) {
    if (i < old.length && j < next.length && old[i] === next[j]) {
      out.push({ kind: "same", text: old[i]!, before: i + 1, after: j + 1 });
      i++;
      j++;
    } else if (i < old.length && (j >= next.length || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      out.push({ kind: "removed", text: old[i]!, before: i + 1, after: null });
      i++;
    } else {
      out.push({ kind: "added", text: next[j]!, before: null, after: j + 1 });
      j++;
    }
  }
  return out;
}

/** 变更统计：新增 / 删除的行数，以及总变更数。 */
export function diffStats(lines: readonly MermaidDiffLine[]) {
  let added = 0;
  let removed = 0;
  for (const line of lines) {
    if (line.kind === "added") added++;
    else if (line.kind === "removed") removed++;
  }
  return { added, removed, changed: added + removed };
}
