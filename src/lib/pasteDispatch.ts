// 粘贴的内容怎么分流（只做判定，不调引擎）：自家图形 → 认得出的文字（Mermaid 源码 / 缩进大纲 /
// 制表符表格）→ 带图的网页 → 纯文本。判定只是「像不像」，真伪由引擎说了算——拒收就退回纯文本，
// 不报错（退回在 EditorView 的 paste 里）。
// 从网页复制的 Mermaid 多半同时带 HTML 版本，所以文字判定排在带图网页前面。

import { readTableText } from "./parseCardRows";

export type PastePlan =
  | { kind: "elements" }
  | { kind: "mermaid"; source: string }
  | { kind: "outline"; text: string }
  | { kind: "table"; rows: string[][] }
  | { kind: "rich" }
  | { kind: "text" };

export interface PasteInput {
  /** 我们自己的图形数据（`clipboard_export` 的 JSON）；有就优先。 */
  json?: string | null;
  text?: string | null;
  /** 系统剪贴板里另有带图（data URL）的 HTML。 */
  rich?: boolean;
}

/** 引擎认得的图类型声明（与 `engine::mermaid::tidy` 的 HEADERS 一致），不分大小写。 */
const MERMAID_HEADERS =
  /^(?:flowchart|graph|sequenceDiagram|classDiagram(?:-v2)?|stateDiagram(?:-v2)?|erDiagram|mindmap)\b/i;

/** 大纲每行最多这么长；再长的像代码或段落，不当大纲。 */
const OUTLINE_LINE_MAX = 80;
/** 大纲最多认这么多行。 */
const OUTLINE_LINES_MAX = 400;
/** 缩进大纲认的缩进单位（空格数）：每行都带项目符号 / 序号时放宽成任意单位。 */
const OUTLINE_INDENT_UNITS = [2, 4];
/** 行首的项目符号或序号，后面要跟空白（引擎 `outline_text` 也这么认）。 */
const OUTLINE_BULLET = /^(?:[-*+•]|\d+[.)]|[a-zA-Z][.)])\s+/;
/** Markdown 标题：1–6 个井号，后面跟空白或到行尾。 */
const OUTLINE_HEADING = /^(#{1,6})(?=\s|$)/;
/**
 * 代码味：分号、花括号、等号、尖括号之外，还有函数调用、行尾的 ASCII 冒号（YAML / def / 字典）、
 * 反引号、网址、块注释、`::`、箭头。
 */
const CODE_SMELL = /[;{}=<>`]|\w\(|:\/\/|\/\*|::|->|=>|:$/;
/** 制表符表格的上限（与插入表格的行列上限一致）。 */
const TABLE_LIMITS = { rows: 20, cols: 20 };
/**
 * 每个单元格最多收这么多字（按码点，与引擎 `commands/table.rs` 的 `MAX_CELL_TEXT` 一致）：
 * 超了引擎整张拒收，这里先判出来，省一次失败往返。
 */
const TABLE_CELL_TEXT_MAX = 2000;

/**
 * 粘贴内容按哪条路走。`plain` 为真（「选择性粘贴」里选了纯文本）跳过所有识别，只按文字粘。
 */
export function dispatchPaste(input: PasteInput, options: { plain?: boolean } = {}): PastePlan {
  const json = input.json?.trim();
  if (json) return { kind: "elements" };
  const text = input.text ?? "";
  if (!text.trim()) return input.rich ? { kind: "rich" } : { kind: "text" };
  if (!options.plain) {
    const mermaid = mermaidSource(text);
    if (mermaid) return { kind: "mermaid", source: mermaid };
    if (isOutlineText(text)) return { kind: "outline", text };
    const rows = tableRows(text);
    if (rows) return { kind: "table", rows };
    if (input.rich) return { kind: "rich" };
  }
  return { kind: "text" };
}

/** 是 Mermaid 源码就返回整理过的源码（去掉代码围栏与 BOM、统一换行），否则 `null`。 */
export function mermaidSource(text: string): string | null {
  const code = text
    .replace(/^\uFEFF/, "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!code) return null;
  const bare = code.replace(/^```[a-z]*\s*\n([\s\S]*?)\n```$/i, "$1").trim();
  const first =
    bare
      .split("\n")
      .find((line) => line.trim())
      ?.trim() ?? "";
  // 第一句得就是图类型声明：散文里引用一行「graph TD」不算
  return MERMAID_HEADERS.test(first) ? bare : null;
}

/** 一行的大纲主题：去掉行首的项目符号 / 序号 / 井号。 */
const topicOf = (line: string) => line.replace(/^(?:[-*+•]|\d+[.)]|[a-zA-Z][.)]|#+)\s+/, "");

/** Markdown 标题的层级（井号个数）；不是标题返回 `null`。 */
const headingLevel = (line: string) => OUTLINE_HEADING.exec(line)?.[1].length ?? null;

/** 标题模式：第一行是 `#` 标题。引擎把不是标题的行当正文直接丢掉，所以只有全是标题才当大纲。 */
function isHeadingOutline(lines: string[]): boolean {
  // 与引擎一致：标题行带缩进也算（按去掉首尾空白之后的算）
  const levels = lines.map((line) => headingLevel(line.trim()));
  const first = levels[0];
  return (
    first !== null &&
    levels.every((level) => level !== null) &&
    levels.some((level) => level !== null && level > first)
  );
}

/**
 * 缩进模式：第一行顶格，缩进是同一个单位（2 或 4 个空格）的整数倍、一级一级往下
 * （第一处缩进正好一级，每行至多比上一行深一级）。每行都带项目符号 / 序号时单位放宽
 * （Markdown 有序列表的子项缩进 3 个空格）。
 */
function isIndentOutline(lines: string[]): boolean {
  const widths = lines.map((line) => line.length - line.trimStart().length);
  if (widths[0] !== 0) return false;
  const bulleted = lines.every((line) => OUTLINE_BULLET.test(line.trim()));
  let unit = 0;
  let depth = 0;
  for (const width of widths) {
    if (width === 0) {
      depth = 0;
      continue;
    }
    if (unit === 0) {
      if (!bulleted && !OUTLINE_INDENT_UNITS.includes(width)) return false;
      unit = width;
    }
    if (width % unit !== 0) return false;
    const next = width / unit;
    if (next > depth + 1) return false;
    depth = next;
  }
  return unit !== 0;
}

/**
 * 像不像大纲：第一行顶格（或是 Markdown 标题）、至少一行往下一级、每行都不长、没有代码味，
 * 行里不夹制表符（那是表格）。项目符号、序号与 Markdown 标题去掉之后才是主题——引擎也这么认。
 * 判定只是「像不像」，宁可不认：Python、YAML、diff 这类靠缩进表结构的代码会被画成思维导图，
 * 标题里夹着正文段落的 Markdown 则会被引擎丢掉正文。
 */
export function isOutlineText(text: string): boolean {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line.trim());
  if (lines.length < 2 || lines.length > OUTLINE_LINES_MAX) return false;
  if (lines.some((line) => line.includes("\t"))) return false;
  const topics = lines.map((line) => topicOf(line.trim()));
  if (topics.some((topic) => !topic || topic.length > OUTLINE_LINE_MAX || CODE_SMELL.test(topic))) {
    return false;
  }
  return headingLevel(lines[0]) !== null ? isHeadingOutline(lines) : isIndentOutline(lines);
}

/** 制表符表格：每一行都有制表符、两行两列以上、在上限以内、没有超长单元格；否则 `null`。 */
export function tableRows(text: string): string[][] | null {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line.trim());
  if (lines.length < 2 || !lines.every((line) => line.includes("\t"))) return null;
  const rows = readTableText(text, "\t", TABLE_LIMITS);
  if (!rows || rows.length < 2 || rows[0].length < 2) return null;
  const tooLong = rows.some((row) =>
    row.some((cell) => Array.from(cell).length > TABLE_CELL_TEXT_MAX),
  );
  return tooLong ? null : rows;
}
