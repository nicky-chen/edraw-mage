import { assetGet } from "@/lib/ipc";
import type { NoteContent } from "@/lib/types/bindings/NoteContent";

// 存文字和有限的格式属性。恢复来自工程的内容时只创建下列节点，不解析任意 HTML。
const tags = new Set(
  "div p br font b i u s strike strong em sub sup ol ul li blockquote span img".split(" "),
);
type Part =
  | string
  | {
      tag: string;
      children: Part[];
      face?: string;
      size?: string;
      color?: string;
      background?: string;
      align?: string;
      decoration?: string;
      weight?: string;
      italic?: string;
      image?: number;
    };

export function serializeNote(root: HTMLElement): NoteContent {
  const pictures: NoteContent["pictures"] = [];
  const collect = (node: Node): Part => {
    if (!(node instanceof HTMLElement)) return node.textContent ?? "";
    const tag = node.tagName.toLowerCase();
    if (!tags.has(tag)) return node.textContent ?? "";
    const part: Exclude<Part, string> = { tag, children: Array.from(node.childNodes, collect) };
    if (tag === "img") {
      if (!node.dataset.asset) return "";
      part.image = pictures.length;
      pictures.push({ asset_id: node.dataset.asset });
    }
    part.face = node.getAttribute("face") || node.style.fontFamily || undefined;
    part.color = node.getAttribute("color") || node.style.color || undefined;
    part.background = node.style.backgroundColor || undefined;
    part.size = node.style.fontSize || undefined;
    part.align = node.style.textAlign || node.getAttribute("align") || undefined;
    part.decoration = node.style.textDecorationLine || undefined;
    part.weight = node.style.fontWeight || undefined;
    part.italic = node.style.fontStyle || undefined;
    return part;
  };
  return { body: JSON.stringify(Array.from(root.childNodes, collect)), pictures };
}

export function restoreNote(
  root: HTMLElement,
  plain: string,
  content: NoteContent | undefined,
  alt: string,
  missing: () => void,
) {
  root.textContent = plain;
  if (!content || content.body.length > 131072 || content.pictures.length > 32) return;
  try {
    const make = (part: Part, depth: number): Node => {
      if (typeof part === "string") return document.createTextNode(part);
      if (depth > 40 || !tags.has(part.tag) || !Array.isArray(part.children)) throw Error();
      const el = document.createElement(part.tag);
      if (el instanceof HTMLImageElement) {
        const id = content.pictures[part.image ?? -1]?.asset_id;
        if (!id) throw Error();
        el.alt = alt;
        el.dataset.asset = id;
        void assetGet({ id })
          .then((asset) => {
            if (el.isConnected) el.src = asset.data_url;
          })
          .catch(() => {
            if (el.isConnected) missing();
          });
        return el;
      }
      if (part.face) el.style.fontFamily = part.face;
      if (part.background) el.style.backgroundColor = part.background;
      if (part.size && /^\d+(?:\.\d+)?pt$/.test(part.size) && parseFloat(part.size) <= 400)
        el.style.fontSize = part.size;
      if (part.color) el.style.color = part.color;
      if (part.align) el.style.textAlign = part.align;
      if (part.decoration) el.style.textDecorationLine = part.decoration;
      if (part.weight) el.style.fontWeight = part.weight;
      if (part.italic) el.style.fontStyle = part.italic;
      el.append(...part.children.map((child) => make(child, depth + 1)));
      return el;
    };
    const parts: Part[] = JSON.parse(content.body);
    if (Array.isArray(parts) && parts.length) root.replaceChildren(...parts.map((p) => make(p, 0)));
  } catch {
    root.textContent = plain;
  }
}
