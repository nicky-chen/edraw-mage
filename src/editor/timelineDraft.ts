import type { TimelineRow } from "@/lib/types/bindings/TimelineRow";

export const intervals = ["day", "week", "month", "quarter", "year"] as const;
export type Interval = (typeof intervals)[number];
export const timelineColumns = ["date", "event", "note"] as const;

export function dateSeries(start: string, interval: Interval, rows: TimelineRow[]) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) return null;
  const first = new Date(start);
  if (
    !Number.isFinite(first.getTime()) ||
    first.toISOString().slice(0, 10) !== start ||
    first.getUTCFullYear() < 1
  )
    return null;
  const result: TimelineRow[] = [];
  for (const [i, row] of rows.entries()) {
    const d = new Date(first);
    if (interval === "day" || interval === "week")
      d.setUTCDate(d.getUTCDate() + i * (interval === "week" ? 7 : 1));
    else {
      // 始终由首日推算。短月夹到月末，不让二月的天数传递到三月。
      d.setUTCMonth(d.getUTCMonth() + i * { month: 1, quarter: 3, year: 12 }[interval] + 1, 0);
      d.setUTCDate(Math.min(first.getUTCDate(), d.getUTCDate()));
    }
    if (d.getUTCFullYear() > 9999) return null;
    result.push({ ...row, date: d.toISOString().slice(0, 10) });
  }
  return result;
}

export function pasteTimeline(rows: TimelineRow[], row: number, column: number, value: string) {
  const lines = value.replace(/\r\n?/g, "\n").replace(/\n$/, "").split("\n");
  if (row < 0 || column < 0 || row + lines.length > rows.length) return null;
  const result = rows.map((r) => ({ ...r }));
  for (const [i, line] of lines.entries()) {
    for (const [j, text] of line.split("\t").entries()) {
      const key = timelineColumns[column + j];
      if (!key || text.length > 256) return null;
      if (result[row + i][key] === null) {
        if (text) return null;
      } else result[row + i][key] = text;
    }
  }
  return result;
}

// 交换整行内容，保留各位置既有的图形和备注框。区间模板只有部分位置带备注。
export function swapEvents(rows: TimelineRow[], index: number, step: -1 | 1) {
  const other = index + step;
  const a = rows[index], b = rows[other];
  if (!a || !b || (a.note === null && b.note) || (b.note === null && a.note)) return null;
  const draft = rows.slice();
  draft[index] = { ...b, note: a.note === null ? null : (b.note ?? "") };
  draft[other] = { ...a, note: b.note === null ? null : (a.note ?? "") };
  return draft;
}
