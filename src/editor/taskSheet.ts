import i18n, { LANGUAGES } from "@/i18n";
import type { ScheduleFile } from "@/lib/types/bindings/ScheduleFile";

const columns = [
  "taskId",
  "name",
  "start",
  "end",
  "progress",
  "priority",
  "milestone",
  "parent",
  "previous",
  "weekdays",
  "holidays",
] as const;
type Column = (typeof columns)[number];

function requireValue<T>(value: T | undefined): T {
  if (value === undefined) throw Error("schedule");
  return value;
}

// 文件中的引用只在文件内有效，排序后仍按原编号匹配。
export function taskSheet(file: ScheduleFile, csv: boolean) {
  const ids = new Map(file.tasks.map((row, i) => [row.id, String(i + 1)]));
  const ref = (id: string) => requireValue(ids.get(id));
  const values = [
    columns.map((key) => i18n.t(`task.${key}`)),
    ...file.tasks.map(({ id, name, start, end, progress, priority, milestone, plan }) => [
      ref(id),
      // 通用 CSV 写出器会转义公式。原名已有引号时多写一个，回读才能无损区分。
      csv && /^'+\s*[=+@-]/u.test(name) ? "'" + name : name,
      start,
      end,
      String(progress),
      String(priority),
      milestone ? "1" : "0",
      plan.parent ? ref(plan.parent) : "",
      plan.predecessors.map(ref).join(";"),
      plan.weekdays ? "1" : "0",
      plan.holidays.join(";"),
    ]),
  ];
  if (new TextEncoder().encode(values.flat().join("")).length > 1024 * 1024)
    throw Error("schedule");
  return values;
}

function day(value: string, date1904?: boolean) {
  // XLSX 日期列可存整数日。1900 年的第 60 日是工作簿兼容用的虚构日期。
  if (date1904 !== undefined && /^\d{1,7}(?:\.0+)?$/.test(value)) {
    const n = Number(value);
    if (!date1904 && n === 60) throw Error("date");
    const base = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, n < 60 ? 31 : 30);
    value = new Date(base + n * 86400000).toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw Error("date");
  return value;
}

function integer(value: string, max: number, fallback = 0) {
  if (!value) return fallback;
  if (!/^\d+$/.test(value) || Number(value) > max) throw Error("number");
  return Number(value);
}

function list(value: string) {
  if (!value) return [];
  const items = value.split(/[;,；，]/u).map((item) => item.trim());
  if (items.includes("")) throw Error("list");
  return items;
}

export function readTaskSheet(values: string[][], date1904?: boolean): ScheduleFile {
  const [head, ...rows] = values;
  if (!head || !rows.length || rows.length > 512) throw Error("schedule");
  const aliases = new Map<string, Column>();
  for (const key of columns) {
    aliases.set(key.toLowerCase(), key);
    for (const lng of LANGUAGES) aliases.set(i18n.t(`task.${key}`, { lng }).toLowerCase(), key);
  }
  const index = new Map<Column, number>();
  head.forEach((cell, i) => {
    const key = requireValue(aliases.get(cell.trim().toLowerCase()));
    if (index.has(key)) throw Error("column");
    index.set(key, i);
  });
  const tasks = rows.map((row, i) => {
    const get = (key: Column) => (row[index.get(key) ?? -1] ?? "").trim();
    const id = index.has("taskId") ? get("taskId") : String(i + 1);
    const name = row[requireValue(index.get("name"))] ?? "";
    if (!name.trim() || !id || /[;,；，]/u.test(id)) throw Error("row");
    const progress = get("progress");
    return {
      id,
      name: date1904 === undefined ? name.replace(/^'(?='*\s*[=+@-])/u, "") : name,
      start: day(get("start"), date1904),
      end: day(get("end"), date1904),
      progress: integer(/^\d+%$/.test(progress) ? progress.slice(0, -1) : progress, 100),
      priority: integer(get("priority"), 7, 1),
      milestone: !!integer(get("milestone"), 1),
      plan: {
        parent: get("parent") || undefined,
        predecessors: list(get("previous")),
        weekdays: !!integer(get("weekdays"), 1),
        holidays: list(get("holidays")).map((value) => day(value, date1904)),
      },
    };
  });
  const ids = new Set(tasks.map((task) => task.id));
  if (
    ids.size !== tasks.length ||
    tasks.some(
      ({ plan }) =>
        (plan.parent && !ids.has(plan.parent)) || plan.predecessors.some((id) => !ids.has(id)),
    )
  )
    throw Error("reference");
  return { version: 1, tasks };
}
