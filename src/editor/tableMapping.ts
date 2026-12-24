import { preferences } from "@/preferences";

export type Column = { mode: "attribute" | "title" | "skip"; name: string };
export type TableMapping = {
  file: string;
  key: string;
  match: string;
  fields: Array<Column & { header: string }>;
};

export function mappingKey(doc: string, page: string) {
  return "editor.mapping." + doc + "." + page;
}

export function readMapping(key: string): TableMapping | null {
  try {
    const saved: TableMapping = JSON.parse(preferences.getItem(key) ?? "null");
    if (
      !saved ||
      !saved.file ||
      typeof saved.file !== "string" ||
      typeof saved.key !== "string" ||
      !saved.key ||
      typeof saved.match !== "string" ||
      !Array.isArray(saved.fields) ||
      !saved.fields.length ||
      saved.fields.length > 128 ||
      !saved.fields.every(
        (f) =>
          f &&
          typeof f.header === "string" &&
          f.header &&
          f.header !== saved.key &&
          typeof f.name === "string" &&
          (f.mode === "title" || (f.mode === "attribute" && f.name.trim())),
      ) ||
      new Set(saved.fields.map((f) => f.header)).size !== saved.fields.length
    )
      return null;
    return saved;
  } catch {
    return null;
  }
}

export function saveMapping(key: string, saved: TableMapping | null) {
  if (!saved) return preferences.removeItem(key);
  preferences.setItem(key, JSON.stringify(saved));
}

export function buildMapping(
  file: string,
  headers: string[],
  key: number,
  match: string,
  columns: Column[],
): TableMapping {
  return {
    file,
    key: headers[key],
    match,
    fields: columns.flatMap(({ mode, name }, i) =>
      i === key || mode === "skip" ? [] : [{ header: headers[i], mode, name: name.trim() }],
    ),
  };
}

export function restoreColumns(saved: TableMapping, headers: string[]) {
  const required = [saved.key, ...saved.fields.map((f) => f.header)];
  const missing = required.filter((name) => !headers.includes(name));
  const columns: Column[] = headers.map((header) => {
    const field = saved.fields.find((f) => f.header === header);
    return field ? { mode: field.mode, name: field.name } : { mode: "skip", name: header };
  });
  return { missing, columns, key: headers.indexOf(saved.key) };
}

export function invalidKey(rows: string[][], key: number) {
  const seen = new Set<string>();
  for (const row of rows) {
    const value = row[key]?.trim();
    if (!value || seen.has(value)) return true;
    seen.add(value);
  }
  return false;
}
