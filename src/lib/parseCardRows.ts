/** 表格粘贴优先用制表符。引号内允许换行及分隔符，两个引号表示一个字面引号。 */
function parseDelimited(
  input: string,
  separator: string,
  grid?: { rows: number; cols: number },
  fullWidthComma = false,
) {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text || text.length > 2_000_000) return null;
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i <= text.length; i++) {
    if (i === text.length && text.endsWith("\n")) break;
    const c = text[i] ?? "\n";
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          i++;
          field += '"';
        } else {
          quoted = false;
          closed = true;
        }
      } else field += c;
    } else if (c === separator || (fullWidthComma && c === "，") || c === "\n") {
      if (field.length > (grid ? 32767 : 4096) || row.length >= (grid?.cols ?? 129)) return null;
      row.push(field);
      field = "";
      closed = false;
      if (c === "\n") {
        if (grid || row.length > 1 || row[0].trim()) rows.push(row);
        if (rows.length > (grid?.rows ?? 5001)) return null;
        row = [];
      }
    } else if (closed) return null;
    else if (c === '"' && !field) quoted = true;
    else field += c;
  }
  return quoted ? null : rows;
}

/** 图表的单行名称列表同时允许半角与全角逗号。 */
export function chartNames(input: string) {
  if (!input) return [""];
  if (/[\r\n]/.test(input)) return null;
  return parseDelimited(input, ",", { rows: 1, cols: 100 }, true)?.[0] ?? null;
}

export function readTableText(
  input: string,
  separator: "," | "\t",
  limits = { rows: 20, cols: 20 },
) {
  const rows = parseDelimited(input, separator, limits);
  if (!rows?.length) return null;
  const width = Math.max(...rows.map((r) => r.length));
  return rows.map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ""));
}

export function readCards(input: string) {
  const rows = parseDelimited(input, input.split(/\r?\n|\r/, 1)[0].includes("\t") ? "\t" : ",");
  if (!rows || rows.length < 2) return null;
  const headers = rows.shift()!.map((h) => h.trim());
  if (
    headers.length < 2 ||
    headers.some((h) => !h) ||
    new Set(headers).size !== headers.length ||
    rows.some((r) => r.length !== headers.length)
  )
    return null;
  return { headers, rows };
}

/** 内部编辑器用制表符分隔，不能套用导出 CSV 的公式转义，否则会改变匹配值。 */
export function cardSheetText(values: string[][]) {
  const text = values
    .map((row) => row.map((value) => '"' + value.replaceAll('"', '""') + '"').join("\t"))
    .join("\n");
  if (!readCards(text)) throw Error("table");
  return text;
}
