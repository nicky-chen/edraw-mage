import type { VerticalDraft } from "./types/bindings/VerticalDraft";
import type { VerticalRun } from "./types/bindings/VerticalRun";
export type RunFormat = Omit<VerticalRun, "text">;
export type Span = { start: number; end: number };
const color = (value: unknown) => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
const between = (n: unknown, min: number, max: number) =>
  typeof n === "number" && n >= min && n <= max;
function valid(r: VerticalRun) {
  return (
    typeof r.text === "string" &&
    typeof r.family === "string" &&
    r.family.trim().length > 0 &&
    r.family.length <= 256 &&
    color(r.color) &&
    (r.background === null || color(r.background)) &&
    between(r.size, 1, 200) &&
    between(r.leading, 0, 10) &&
    between(r.tracking, -5, 60) &&
    [r.bold, r.italic, r.underline, r.strike].every((v) => typeof v === "boolean")
  );
}
// 仅从本地格式的 SVG 取分段数据，不执行外部文档携带的标记。
export function readVertical(url?: string): VerticalDraft | undefined {
  if (!url?.startsWith("data:image/svg+xml;base64,") || url.length > 8000000) return;
  try {
    const match = /<metadata id="local-vertical-v1">([A-Za-z0-9+/=]+)<\/metadata>/.exec(
      atob(url.slice(url.indexOf(",") + 1)),
    );
    if (!match || match[1].length > 1000000) return;
    const doc: VerticalDraft = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(match[1]), (v) => v.charCodeAt(0))),
    );
    if (
      ![doc.width, doc.height].every((v) => Number.isInteger(v) && between(v, 20, 8192)) ||
      typeof doc.rtl !== "boolean" ||
      !Array.isArray(doc.runs) ||
      !doc.runs.length ||
      doc.runs.length > 1024 ||
      !doc.runs.every(valid) ||
      fullText(doc).length > 32768
    )
      return;
    return doc;
  } catch {
    return;
  }
}
export const fullText = (doc: VerticalDraft) => doc.runs.map((r) => r.text).join("");
export function formatAt(doc: VerticalDraft, at: number): RunFormat {
  for (const run of doc.runs) {
    at -= run.text.length;
    if (at < 0) return run;
  }
  return doc.runs[doc.runs.length - 1];
}
function slice(runs: VerticalRun[], start: number, end: number) {
  const result: VerticalRun[] = [];
  let i = 0;
  for (const run of runs) {
    const text = run.text.slice(Math.max(0, start - i), Math.max(0, end - i));
    if (text) result.push({ ...run, text });
    i += run.text.length;
    if (i >= end) break;
  }
  return result;
}
export function changeRuns(
  doc: VerticalDraft,
  { start, end }: Span,
  patch: Partial<RunFormat>,
  text?: string,
): VerticalDraft {
  const middle =
    text === undefined
      ? slice(doc.runs, start, end).map((run) => ({ ...run, ...patch, text: run.text }))
      : [{ ...formatAt(doc, start), ...patch, text }];
  const runs: VerticalRun[] = [];
  for (const run of [...slice(doc.runs, 0, start), ...middle, ...slice(doc.runs, end, Infinity)]) {
    if (!run.text) continue;
    const prev = runs.at(-1);
    if (
      prev &&
      Object.keys(run).every(
        (k) => k === "text" || prev[k as keyof VerticalRun] === run[k as keyof VerticalRun],
      )
    )
      prev.text += run.text;
    else runs.push(run);
  }
  return { ...doc, runs: runs.length ? runs : [{ ...doc.runs[0], ...patch, text: "" }] };
}
