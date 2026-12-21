/** 表格粘贴优先用制表符。引号内允许换行及分隔符，两个引号表示一个字面引号。 */
export function readCards(input: string) {
  const text = input.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  if (!text.trim() || text.length > 2_000_000) return null;
  const separator = text.split("\n", 1)[0].includes("\t") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [],
    field = "",
    quoted = false,
    closed = false;
  for (let i = 0; i <= text.length; i++) {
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
    } else if (c === separator || c === "\n") {
      if (field.length > 4096 || row.length >= 129) return null;
      row.push(field);
      field = "";
      closed = false;
      if (c === "\n") {
        if (row.length > 1 || row[0].trim()) rows.push(row);
        if (rows.length > 5001) return null;
        row = [];
      }
    } else if (closed) return null;
    else if (c === '"' && !field) quoted = true;
    else field += c;
  }
  if (quoted || rows.length < 2) return null;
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
