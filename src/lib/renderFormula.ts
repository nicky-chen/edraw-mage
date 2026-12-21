import { STATE } from "@mathjax/src/js/core/MathItem.js";
import { SerializedMmlVisitor } from "@mathjax/src/js/core/MmlTree/SerializedMmlVisitor.js";
import { mathjax } from "@mathjax/src/js/mathjax.js";
import { liteAdaptor } from "@mathjax/src/js/adaptors/liteAdaptor.js";
import { RegisterHTMLHandler } from "@mathjax/src/js/handlers/html.js";
import { TeX } from "@mathjax/src/js/input/tex.js";
import "@mathjax/src/js/input/tex/ams/AmsConfiguration.js";
import { MathML } from "@mathjax/src/js/input/mathml.js";
import { SVG } from "@mathjax/src/js/output/svg.js";
import { MathJaxNewcmFont } from "@mathjax/mathjax-newcm-font/js/svg.js";
import type { PickedImage } from "./types/bindings/PickedImage";
import colors from "./documentColors.json";
import { encodeFormula } from "./formulaSpec";

const adaptor = liteAdaptor();
RegisterHTMLHandler(adaptor);
// 只允许打包时已知的字体文件。公式源中的路径不能决定加载什么模块。
const fonts = import.meta.glob("/node_modules/@mathjax/mathjax-newcm-font/mjs/svg/dynamic/*.js");
mathjax.asyncLoad = (file: string) => {
  const name = file.split("/").pop();
  const font = fonts["/node_modules/@mathjax/mathjax-newcm-font/mjs/svg/dynamic/" + name];
  return font ? font() : Promise.reject(Error("font"));
};
const output = new SVG({ fontCache: "none", fontData: MathJaxNewcmFont });
const tex = new TeX({
  packages: ["base", "ams"],
  maxBuffer: 8192,
  maxMacros: 1000,
  formatError: () => {
    throw Error("TeX");
  },
});
const math = new MathML();
const session = mathjax.document("", { InputJax: [tex, math], OutputJax: output });
const mmlTags = new Set(
  "math mrow mi mn mo ms mtext mspace mfrac msqrt mroot mstyle mphantom msub msup msubsup munder mover munderover mtable mtr mtd mfenced menclose mpadded mmultiscripts mprescripts none".split(
    " ",
  ),
);
const mmlAttrs = new Set(
  "xmlns display width height depth lspace rspace mathvariant stretchy fence separator form accent accentunder linethickness rowalign columnalign columnspacing rowspacing open close separators notation displaystyle movablelimits largeop symmetric".split(
    " ",
  ),
);
function validateMathML(text: string) {
  if (/<!|<\?/.test(text)) throw Error("MathML");
  const doc = new DOMParser().parseFromString(text, "application/xml");
  if (doc.documentElement.tagName !== "math") throw Error("math");
  for (const node of doc.querySelectorAll("*")) {
    if (!mmlTags.has(node.tagName)) throw Error("tag");
    for (const a of node.attributes) {
      if (a.name === "mathcolor" && node === doc.documentElement && /^#[0-9a-f]{6}$/i.test(a.value))
        continue;
      if (!mmlAttrs.has(a.name) || /[<>]|url\s*\(/i.test(a.value))
        throw Error("attribute " + a.name);
    }
  }
}
export function toMathML(tex: string) {
  const root = session.convert(tex, { format: "TeX", end: STATE.COMPILED });
  return new SerializedMmlVisitor().visitTree(root).replace(/\sdata-[\w-]+="[^"]*"/g, "");
}
export type FormulaMode = "tex" | "mathml";
export async function renderFormula(
  text: string,
  mode: FormulaMode,
  size = 24,
  color = colors.palette[1],
  inline = false,
): Promise<PickedImage> {
  const source = text.trim();
  if (!source || source.length > 4096 || !Number.isFinite(size) || size < 8 || size > 96)
    throw Error("input");
  if (mode === "mathml") validateMathML(source);
  // 根颜色统一走 SVG 的 currentColor，避免公式自带颜色遮住工具栏的取值。
  const formula =
    mode === "mathml"
      ? source.replace(/^(<math\b[^>]*?)\smathcolor\s*=\s*["']#[a-f0-9]{6}["']/i, "$1")
      : source;
  const html = await session.convertPromise(formula, {
    format: mode === "tex" ? "TeX" : "MathML",
    display: !inline,
  });
  const container = new DOMParser().parseFromString(adaptor.outerHTML(html), "text/html");
  const svg = container.querySelector("svg");
  if (!svg || svg.querySelector("script,image,foreignObject,a,use,style,[data-mml-node=merror]"))
    throw Error("output");
  const view = svg.getAttribute("viewBox")?.split(/\s+/).map(Number);
  if (!view || view.length !== 4 || !view.every(Number.isFinite) || view[2] <= 0 || view[3] <= 0)
    throw Error("size");
  const width = Math.ceil((view[2] * size) / 1000) + 8,
    height = Math.ceil((view[3] * size) / 1000) + 8;
  if (width > 8192 || height > 4096) throw Error("bounds");
  const pad = 4000 / size;
  svg.setAttribute(
    "viewBox",
    [view[0] - pad, view[1] - pad, view[2] + 2 * pad, view[3] + 2 * pad].join(" "),
  );
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.removeAttribute("style");
  if (!/^#[0-9a-f]{6}$/i.test(color)) throw Error("color");
  svg.setAttribute("color", color);
  const metadata = svg.ownerDocument.createElementNS(svg.namespaceURI, "metadata");
  metadata.id = "local-formula-v1";
  metadata.textContent = encodeFormula({ text, mode, size, color, inline });
  svg.prepend(metadata);
  const data = new XMLSerializer().serializeToString(svg);
  if (data.length > 2000000) throw Error("size");
  return {
    name: "formula.svg",
    mime: "image/svg+xml",
    width,
    height,
    data_url:
      "data:image/svg+xml;base64," +
      btoa(Array.from(new TextEncoder().encode(data), (b) => String.fromCharCode(b)).join("")),
  };
}
