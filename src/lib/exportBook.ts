import {
  createFileSink,
  fileStem,
  inlineAssetImages,
  rasterizePage,
  svgPageSize,
  ExportError,
  type ExportContext,
  type BookKind,
  type PaperOptions,
} from "./export";
import { exportSlides } from "./exportSlides";
import { exportSvg, pagesRender } from "./ipc";
import type { PageSummary } from "./types/bindings/PageSummary";

const limit = 128 * 1024 * 1024;
interface BookOptions {
  title?: boolean;
  navigation?: boolean;
  standard?: boolean;
  percent?: number;
  omitBackground?: boolean;
  paper?: (page: PageSummary) => PaperOptions;
  /** 离线网页的翻阅方式：`scroll` 上下滚动（默认），`paged` 一次只露一页、方向键翻页（地址栏的 hash 记着当前页）。 */
  viewer?: "scroll" | "paged";
}

const BOOK_PRINT_CSS =
  "@media print{nav,figcaption{display:none}body{background:white}figure{padding:0;margin:0;break-inside:avoid}figure+figure{break-before:page}img{max-height:96vh;object-fit:contain;box-shadow:none}.pages figure{display:block!important}}";
const BOOK_PAGED_CSS = `body.paged .pages figure{display:none}body.paged .pages figure.active{display:block}body.paged nav{gap:.75rem}body.paged button{font:inherit;padding:.25rem .75rem;border:1px solid color-mix(in srgb,CanvasText 30%,transparent);border-radius:.375rem;background:white;color:CanvasText;cursor:pointer}body.paged button:disabled{opacity:.4;cursor:default}body.paged [data-page-counter]{min-width:4rem;text-align:center;font-variant-numeric:tabular-nums}`;
/**
 * 翻页查看器的内联脚本：切换显示哪一页，方向键 / 空格 / Home / End 翻页；地址栏的 hash 记着当前页
 * （启动按 hash 定位、跟着 hashchange 走），每次翻页回到页首。焦点落在链接 / 按钮 / 可输入的控件上时
 * 空格与回车归它们自己（不然点按钮、跟链接会被当成「下一页」：Firefox 下连翻两页），导航链接只接管
 * 不带修饰键的左键，Ctrl / Cmd / Shift + 点击与中键照旧交给浏览器。打印前全部展开由 CSS 负责。
 */
const BOOK_PAGED_SCRIPT = `(function(){
var pages=Array.prototype.slice.call(document.querySelectorAll(".pages figure"));
if(!pages.length)return;
document.body.classList.add("paged");
var counter=document.querySelector("[data-page-counter]");
var prev=document.getElementById("page-prev");
var next=document.getElementById("page-next");
var at=-1;
function pageById(id){for(var i=0;i<pages.length;i++){if(pages[i].id===id)return i;}return -1;}
function show(n){
at=Math.max(0,Math.min(pages.length-1,n));
pages.forEach(function(p,k){p.classList.toggle("active",k===at);});
if(counter)counter.textContent=(at+1)+" / "+pages.length;
if(prev)prev.disabled=at===0;
if(next)next.disabled=at===pages.length-1;
// 地址栏记住当前页：刷新、书签、手改 #page-N 都能回到这一页
try{history.replaceState(null,"","#"+pages[at].id);}catch(e){}
window.scrollTo(0,0);
}
// 焦点在链接 / 按钮 / 可输入的控件上：空格与回车归它们自己（跟链接、点按钮、打字）
function keepsSpaceOrEnter(t){return t instanceof Element&&!!t.closest("a,button,input,textarea,select,[contenteditable]");}
document.addEventListener("keydown",function(e){
if(e.altKey||e.ctrlKey||e.metaKey)return;
var k=e.key;
if((k===" "||k==="Enter")&&keepsSpaceOrEnter(e.target))return;
if(["ArrowRight","ArrowDown","PageDown"," ","Enter"].indexOf(k)>=0){e.preventDefault();show(at+1);}
else if(["ArrowLeft","ArrowUp","PageUp","Backspace"].indexOf(k)>=0){e.preventDefault();show(at-1);}
else if(k==="Home"){e.preventDefault();show(0);}
else if(k==="End"){e.preventDefault();show(pages.length-1);}
});
if(prev)prev.addEventListener("click",function(){show(at-1);});
if(next)next.addEventListener("click",function(){show(at+1);});
document.querySelectorAll("nav a").forEach(function(a){
a.addEventListener("click",function(e){
// 只接管不带修饰键的左键：Ctrl / Cmd / Shift + 点击与中键照旧交给浏览器（在新标签页里打开那一页）
if(e.button!==0||e.altKey||e.ctrlKey||e.metaKey||e.shiftKey)return;
var target=pageById((a.getAttribute("href")||"").slice(1));
if(target>=0){e.preventDefault();show(target);}
});
});
// 手改地址栏、浏览器的前进 / 后退：hash 变了就跟着走
window.addEventListener("hashchange",function(){show(pageById(location.hash.slice(1)));});
show(pageById(location.hash.slice(1)));
})();`;

/**
 * 离线网页的骨架（导出后是一份可独立打开的 HTML）。
 * `viewer: "paged"` 时页面一次只露一张、带方向键翻页与上一页 / 下一页按钮，地址栏的 hash 跟着当前页走——
 * 翻页要靠内联脚本，所以这一模式的 CSP 只给它 `'unsafe-inline'`；脚本跑不了 / 打印时退回所有页都可见。
 */
export function htmlBook(title: string, options: BookOptions) {
  const paged = options.viewer === "paged";
  const doc = document.implementation.createHTMLDocument(title);
  const charset = doc.createElement("meta");
  charset.setAttribute("charset", "utf-8");
  const policy = doc.createElement("meta");
  policy.httpEquiv = "Content-Security-Policy";
  policy.content =
    "default-src 'none'; img-src data:; style-src 'unsafe-inline';" +
    (paged ? " script-src 'unsafe-inline';" : "") +
    " base-uri 'none'; form-action 'none'";
  const style = doc.createElement("style");
  style.textContent = `body{margin:0;background:Canvas;color:CanvasText;font:14px system-ui,sans-serif}
nav{display:flex;align-items:center;gap:1rem;position:sticky;top:0;padding:1rem;background:white;overflow-x:auto;white-space:nowrap}
a{color:LinkText;text-decoration:none}a:hover{text-decoration:underline}
figure{max-width:90rem;margin:2rem auto;padding:0 1.5rem;scroll-margin-top:5rem}
figcaption{font-weight:600;margin-bottom:.6rem}
img{display:block;width:100%;height:auto;background:white;box-shadow:0 1px 6px color-mix(in srgb, CanvasText 15%, transparent)}
${BOOK_PRINT_CSS}${paged ? BOOK_PAGED_CSS : ""}`;
  doc.head.prepend(charset, policy, style);
  const nav = doc.createElement("nav");
  const header = doc.createElement("strong");
  header.textContent = title;
  if (options.title !== false) nav.append(header);
  let counter: HTMLElement | null = null;
  if (paged) {
    const prev = doc.createElement("button");
    prev.type = "button";
    prev.id = "page-prev";
    prev.textContent = "‹";
    const next = doc.createElement("button");
    next.type = "button";
    next.id = "page-next";
    next.textContent = "›";
    counter = doc.createElement("span");
    counter.setAttribute("data-page-counter", "");
    nav.append(prev, counter, next);
  }
  if (options.title !== false || options.navigation !== false) doc.body.append(nav);
  const pages = doc.createElement("main");
  pages.className = "pages";
  doc.body.append(pages);
  function add(page: PageSummary, svg: string) {
    const fig = doc.createElement("figure");
    fig.id = "page-" + (page.index + 1);
    if (paged) fig.className = "active";
    const anchor = doc.createElement("a");
    anchor.setAttribute("href", "#" + fig.id);
    const caption = doc.createElement("figcaption");
    caption.textContent = anchor.textContent = page.name;
    if (options.navigation !== false) nav.append(anchor);
    // 使用非交互图片隔离各页的 SVG id、样式与内容，标题和页名只写入文本节点。
    const img = doc.createElement("img");
    img.alt = page.name;
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
    fig.append(caption, img);
    pages.append(fig);
    return img.getAttribute("src")!.length;
  }
  return {
    add,
    finish: () => {
      if (paged) {
        const script = doc.createElement("script");
        script.textContent = BOOK_PAGED_SCRIPT;
        doc.body.append(script);
      }
      return new TextEncoder().encode("<!doctype html>\n" + doc.documentElement.outerHTML);
    },
  };
}

export async function exportBook(
  kind: Exclude<BookKind, "svg" | "dxf" | "gif">,
  ctx: ExportContext,
  pages: PageSummary[],
  headers: string[],
  signal: AbortSignal,
  progress: (n: number) => void,
  options: BookOptions = {},
) {
  const title = ctx.title || ctx.labels.untitled;
  if (kind === "pptx") {
    return exportSlides(
      { id: "", name: title, pages: pages.map((page) => page.index) },
      true,
      title,
      ctx.labels,
      signal,
      progress,
      options,
    );
  }
  const preview = kind === "xlsx" ? await pagesRender() : null;
  const html = kind === "html" ? htmlBook(title, options) : null;
  const archive =
    kind === "html"
      ? null
      : kind === "vsdx"
        ? (await import("./officePackage")).visioPackage()
        : (await import("./officePackage")).officePackage(kind, headers, options.percent);
  let size = 0;
  for (const [i, page] of pages.entries()) {
    signal.throwIfAborted();
    progress(i + 1);
    const bytes = await exportSvg({
      page: page.index,
      transparent: false,
      ...options.paper?.(page),
    });
    const svg = await inlineAssetImages(new TextDecoder().decode(bytes), page.index);
    signal.throwIfAborted();
    if (archive) {
      const rendered = preview?.[page.index];
      if (preview && rendered?.id !== page.id) throw new ExportError("encode");
      const png = await rasterizePage(svg, 2);
      size += png.length;
      const { width, height } = svgPageSize(svg);
      archive.add(page.name, png, width, height, rendered);
    } else if (html) size += html.add(page, svg);
    if (size > limit) throw new ExportError("packageLimit");
  }
  signal.throwIfAborted();
  const data = archive ? await archive.finish() : html!.finish();
  signal.throwIfAborted();
  return createFileSink(ctx.labels).open({
    stem: fileStem(title, ctx.labels.untitled),
    extension: kind,
    number: null,
    data,
  });
}
