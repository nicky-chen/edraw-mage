import type { FormulaMode } from "./renderFormula";
export interface FormulaSpec {
  text: string;
  mode: FormulaMode;
  size: number;
  color: string;
  inline: boolean;
}

const colorPattern = /^#[0-9a-f]{6}$/i;
export function readFormula(url?: string): FormulaSpec | undefined {
  if (!url?.startsWith("data:image/svg+xml;base64,") || url.length > 8000000) return;
  try {
    const match = /<metadata id="local-formula-v1">([A-Za-z0-9+/=]+)<\/metadata>/.exec(
      atob(url.slice(url.indexOf(",") + 1)),
    );
    if (!match || match[1].length > 65536) return;
    const { text, mode, size, color, inline } = JSON.parse(
      new TextDecoder().decode(Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0))),
    );
    if (
      typeof text !== "string" ||
      !text.trim() ||
      text.length > 4096 ||
      (mode !== "tex" && mode !== "mathml") ||
      !Number.isFinite(size) ||
      size < 8 ||
      size > 96 ||
      typeof color !== "string" ||
      !colorPattern.test(color) ||
      typeof inline !== "boolean"
    )
      return;
    return { text, mode, size, color, inline };
  } catch {
    return;
  }
}
export function encodeFormula(spec: FormulaSpec) {
  return btoa(
    Array.from(new TextEncoder().encode(JSON.stringify(spec)), (c) => String.fromCharCode(c)).join(
      "",
    ),
  );
}
export function mathColor(source: string) {
  const root = new DOMParser().parseFromString(source, "application/xml").documentElement;
  const value = root.tagName === "math" ? root.getAttribute("mathcolor") : null;
  return value && colorPattern.test(value) ? value : undefined;
}
export function replaceMathColor(source: string, color: string) {
  if (!colorPattern.test(color) || !mathColor(source)) return source;
  return source.replace(/(<math\b[^>]*?\smathcolor\s*=\s*["'])#[\da-f]{6}/i, "$1" + color);
}
export function matrixSource(rows: number, cols: number, mode: FormulaMode) {
  if (![rows, cols].every((n) => Number.isInteger(n) && n >= 1 && n <= 10)) throw Error("matrix");
  if (mode === "mathml")
    return (
      "<math><mrow><mo>(</mo><mtable>" +
      ("<mtr>" + "<mtd><mn>0</mn></mtd>".repeat(cols) + "</mtr>").repeat(rows) +
      "</mtable><mo>)</mo></mrow></math>"
    );
  return (
    "\\begin{pmatrix}" +
    Array(rows).fill(Array(cols).fill("0").join("&")).join("\\\\") +
    "\\end{pmatrix}"
  );
}
