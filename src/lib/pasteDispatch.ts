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
/** 制表符表格的上限（与插入表格的行列上限一致）。 */
const TABLE_LIMITS = { rows: 20, cols: 20 };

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

/**
 * 像不像大纲：第一行顶格、至少一行往下一级（缩进，或多一个井号的 Markdown 小节）、每行都不长、
 * 没有代码味（分号、花括号、等号、尖括号），行里不夹制表符（那是表格）。
 * 项目符号、序号与 Markdown 标题去掉之后才是主题——引擎也这么认。
 */
export function isOutlineText(text: string): boolean {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line.trim());
  if (lines.length < 2 || lines.length > OUTLINE_LINES_MAX) return false;
  const deeper = (line: string) => /^\s/.test(line) || /^#{2,6}\s/.test(line);
  if (deeper(lines[0]) || !lines.some(deeper)) return false;
  return lines.every((line) => {
    if (line.includes("\t")) return false;
    const topic = line.trim().replace(/^(?:[-*+•]|\d+[.)]|[a-zA-Z][.)]|#+)\s+/, "");
    return topic.length > 0 && topic.length <= OUTLINE_LINE_MAX && !/[;{}=<>]/.test(topic);
  });
}

/** 制表符表格：每一行都有制表符、两行两列以上、在上限以内；否则 `null`。 */
export function tableRows(text: string): string[][] | null {
  const lines = text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .filter((line) => line.trim());
  if (lines.length < 2 || !lines.every((line) => line.includes("\t"))) return null;
  const rows = readTableText(text, "\t", TABLE_LIMITS);
  return rows && rows.length >= 2 && rows[0].length >= 2 ? rows : null;
}
