// 网页等处复制的 HTML 里抽出「按顺序排好的文字块与图片」：只抽取内容，位置由引擎排
// （`clipboard_import` 的 `rich`）。图片只认 data URL——外链的取不到；脚本、样式里的文字不要。
// 没有图片的 HTML 不走这条（纯文字照旧按行粘），所以调用方先问 `hasRichImage`。

import type { PasteBlock } from "@/lib/types/bindings/PasteBlock";

/** 最多抽这么多块、这么多张图：再多的多半是整页网页，粘进来也没法看。 */
const MAX_BLOCKS = 200;
const MAX_IMAGES = 50;

/** 块级标签：里面的文字单独成块（不再往下找块）。 */
const BLOCKS = new Set([
  "P",
  "DIV",
  "LI",
  "UL",
  "OL",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "TD",
  "TH",
  "PRE",
  "BLOCKQUOTE",
  "SECTION",
  "ARTICLE",
  "HEADER",
  "FOOTER",
  "FIGURE",
  "FIGCAPTION",
  "DD",
  "DT",
  "DL",
  "ASIDE",
  "NAV",
  "MAIN",
  "BODY",
  "HTML",
  "TABLE",
  "TR",
  "THEAD",
  "TBODY",
  "CAPTION",
  "ADDRESS",
  "DETAILS",
  "SUMMARY",
  "FIELDSET",
  "FORM",
]);
/** 里面的文字一概不要。 */
const SKIPPED = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "TEMPLATE", "HEAD", "SVG", "CANVAS"]);

const isDataImage = (src: string) => /^data:image\/[a-z0-9.+-]+;base64,/i.test(src);

/** 把一段文字里的空白收整齐：连续空白并成一个空格，每行去首尾空白，去掉空行。 */
function tidy(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[\t ]+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

function extractInto(root: Node, out: PasteBlock[], images: { count: number }): void {
  const flush = (buffer: { text: string }) => {
    const text = tidy(buffer.text);
    if (text) out.push({ kind: "text", text });
    buffer.text = "";
  };
  const leaf = (node: Node, buffer: { text: string }) => {
    node.childNodes.forEach((child) => {
      if (child.nodeType === 3) buffer.text += child.textContent ?? "";
      else if (child instanceof HTMLBRElement) buffer.text += "\n";
      else if (child instanceof HTMLImageElement) {
        flush(buffer);
        const src = child.getAttribute("src") ?? "";
        if (isDataImage(src) && images.count < MAX_IMAGES) {
          images.count++;
          out.push({ kind: "image", data_url: src });
        }
      } else if (child.nodeType === 1 && !BLOCKS.has(child.nodeName)) leaf(child, buffer);
    });
  };
  const visit = (node: Node) => {
    if (out.length >= MAX_BLOCKS) return;
    if (node.nodeType !== 1) return;
    if (SKIPPED.has(node.nodeName)) return;
    if (node instanceof HTMLImageElement) {
      const src = node.getAttribute("src") ?? "";
      if (isDataImage(src) && images.count < MAX_IMAGES) {
        images.count++;
        out.push({ kind: "image", data_url: src });
      }
      return;
    }
    // 块里再没有别的块（也没有图）：整块文字算一块
    const hasBlockOrImage = Array.from((node as Element).children).some(
      (child) => child instanceof HTMLImageElement || BLOCKS.has(child.nodeName),
    );
    const buffer = { text: "" };
    if (hasBlockOrImage) {
      // 容器块：直接挂在它下面的零散文字与各子块按先后收
      const loose = { text: "" };
      node.childNodes.forEach((child) => {
        if (child.nodeType === 3) loose.text += child.textContent ?? "";
        else if (child instanceof HTMLBRElement) loose.text += "\n";
        else if (child.nodeType === 1) {
          flush(loose);
          visit(child);
        }
      });
      flush(loose);
    } else {
      leaf(node, buffer);
      flush(buffer);
    }
  };
  Array.from(root.childNodes).forEach(visit);
}

/** HTML 里有没有 data URL 的图片（有的话才值得走富文本粘贴）。 */
export function hasRichImage(
  html: string | null | undefined,
  parser: DOMParser = new DOMParser(),
): boolean {
  if (!html) return false;
  return Array.from(parser.parseFromString(html, "text/html").querySelectorAll("img")).some((img) =>
    isDataImage(img.getAttribute("src") ?? ""),
  );
}

/** 按文档顺序抽出文字块与图片；没有可抽的内容回空数组。 */
export function extractHtml(html: string, parser: DOMParser = new DOMParser()): PasteBlock[] {
  const doc = parser.parseFromString(html, "text/html");
  const out: PasteBlock[] = [];
  extractInto(doc.body, out, { count: 0 });
  return out;
}
