import { waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/**
 * jsdom 没有自带类型声明（也没装 @types/jsdom）：导入那一行先按下，下面按这里用到的面手写最小接口，
 * 键鼠事件构造器借用全局 DOM 的类型。
 */
interface BookWindow {
  document: Document;
  location: { hash: string };
  KeyboardEvent: typeof KeyboardEvent;
  MouseEvent: typeof MouseEvent;
  scrollTo(x: number, y: number): void;
  close(): void;
}
// @ts-expect-error 无类型的模块
import { JSDOM, VirtualConsole } from "jsdom";

import { htmlBook } from "./exportBook";
import type { PageSummary } from "./types/bindings/PageSummary";

function page(index: number, name: string): PageSummary {
  return { index, name } as PageSummary;
}

function build(options: Parameters<typeof htmlBook>[1], count = 2) {
  const book = htmlBook("示例文档", options);
  for (let i = 0; i < count; i++) book.add(page(i, `第${i + 1}页`), "<svg></svg>");
  return new TextDecoder().decode(book.finish());
}

/**
 * 用 jsdom 真跑一遍离线网页里的内联脚本（`runScripts: "dangerously"`），像在浏览器里一样按键盘、点链接。
 * jsdom 没有布局：`scrollTo` 换成 spy，只看调用；锚点的片段导航与 hashchange 是 jsdom 自己的。
 * 地址用 http 而不是 file：jsdom 把 file 源当成不可比的，`history.replaceState` 会抛 SecurityError
 * （真实浏览器里本地文件改 hash 是允许的）。
 */
function open(html: string, url = "http://127.0.0.1/b.html") {
  const scrollTo = vi.fn();
  const errors: unknown[] = [];
  const console_ = new VirtualConsole();
  console_.on("jsdomError", (e: unknown) => errors.push(e));
  const dom: { window: BookWindow } = new JSDOM(html, {
    runScripts: "dangerously",
    url,
    virtualConsole: console_,
    beforeParse(window: BookWindow) {
      window.scrollTo = scrollTo;
    },
  });
  const { window } = dom;
  const { document } = window;
  const figures = () => [...document.querySelectorAll(".pages figure")];
  /** 现在露出来的页（脚本靠 active 类切换显示）。 */
  const active = () =>
    figures()
      .filter((f) => f.classList.contains("active"))
      .map((f) => f.id);
  const counter = () => document.querySelector("[data-page-counter]")!.textContent;
  /** 按一个键：回来的是「脚本有没有把这次按键拦下」。 */
  const key = (target: EventTarget, k: string, init: KeyboardEventInit = {}) => {
    const event = new window.KeyboardEvent("keydown", {
      key: k,
      bubbles: true,
      cancelable: true,
      ...init,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  /** 点一下：回来的是「脚本有没有把这次点击拦下」。 */
  const click = (target: Element, init: MouseEventInit = {}) => {
    const event = new window.MouseEvent("click", {
      bubbles: true,
      cancelable: true,
      button: 0,
      ...init,
    });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const link = (n: number) =>
    document.querySelector<HTMLAnchorElement>(`nav a[href="#page-${n}"]`)!;
  const button = (id: "page-prev" | "page-next") =>
    document.getElementById(id) as HTMLButtonElement;
  return { window, document, scrollTo, errors, figures, active, counter, key, click, link, button };
}

describe("离线网页的翻页查看器", () => {
  it("滚动模式：不放开内联脚本，页面照旧全列出来", () => {
    const html = build({});
    expect(html).not.toContain("script-src");
    expect(html).not.toContain("<script");
    expect(html).not.toContain("data-page-counter");
    expect(html).toContain('id="page-1"');
    expect(html).toContain('id="page-2"');
    expect(html).toContain('href="#page-2"');
  });

  it("翻页模式：CSP 放开内联脚本，带上一页 / 下一页、页码，打印时全部可见", () => {
    const html = build({ viewer: "paged" });
    expect(html).toContain("script-src 'unsafe-inline'");
    expect(html).toContain("<script>");
    expect(html).toContain('id="page-prev"');
    expect(html).toContain('id="page-next"');
    expect(html).toContain("data-page-counter");
    expect(html).toContain("body.paged .pages figure{display:none}");
    expect(html).toContain("body.paged .pages figure.active{display:block}");
    // 打印：不管当前停在第几页，所有页都印出来
    expect(html).toContain(".pages figure{display:block!important}");
    // 脚本只在页面里给 body 加 paged（脚本跑不了时不隐藏任何一页）
    expect(html).toContain('document.body.classList.add("paged")');
    // 三页都在文档里（不是按需取）
    expect(html).toContain('id="page-1"');
    expect(html).toContain('id="page-2"');
  });

  it("翻页模式也保留页面导航链接（点一下跳到那一页）", () => {
    const html = build({ viewer: "paged", navigation: true });
    expect(html).toContain('href="#page-1"');
    expect(html).toContain('href="#page-2"');
    expect(html).toContain("figure{display:block!important}");
  });
});

describe("离线网页的翻页查看器：真跑脚本", () => {
  const three = () => build({ viewer: "paged" }, 3);

  it("打开时按地址栏的 hash 定位：带 #page-2 就停在第二页，hash 原样留着", () => {
    const book = open(three(), "http://127.0.0.1/b.html#page-2");
    expect(book.active()).toEqual(["page-2"]);
    expect(book.counter()).toBe("2 / 3");
    expect(book.window.location.hash).toBe("#page-2");
    // 首尾的按钮按当前页置灰
    expect(book.button("page-prev").disabled).toBe(false);
    expect(book.button("page-next").disabled).toBe(false);
    expect(book.errors).toEqual([]);
    book.window.close();
  });

  it("没有 hash 或 hash 不认识：停在第一页，并把 hash 写成第一页", () => {
    for (const url of ["http://127.0.0.1/b.html", "http://127.0.0.1/b.html#nope"]) {
      const book = open(three(), url);
      expect(book.active(), url).toEqual(["page-1"]);
      expect(book.counter()).toBe("1 / 3");
      expect(book.window.location.hash, url).toBe("#page-1");
      expect(book.button("page-prev").disabled).toBe(true);
      expect(book.button("page-next").disabled).toBe(false);
      book.window.close();
    }
  });

  it("键盘翻页：方向键 / Home / End 换页，地址栏的 hash 跟着当前页走，每次翻页回到页首", () => {
    const book = open(three());
    const { document, window } = book;
    expect(book.scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(book.key(document.body, "ArrowRight")).toBe(true);
    expect(book.active()).toEqual(["page-2"]);
    expect(book.counter()).toBe("2 / 3");
    expect(window.location.hash).toBe("#page-2");
    expect(book.scrollTo).toHaveBeenLastCalledWith(0, 0);
    expect(book.key(document.body, "End")).toBe(true);
    expect(book.active()).toEqual(["page-3"]);
    expect(window.location.hash).toBe("#page-3");
    expect(book.counter()).toBe("3 / 3");
    expect(book.button("page-next").disabled).toBe(true);
    expect(book.key(document.body, "Home")).toBe(true);
    expect(book.active()).toEqual(["page-1"]);
    expect(window.location.hash).toBe("#page-1");
    // 第一页再往前：停住不动
    expect(book.key(document.body, "ArrowLeft")).toBe(true);
    expect(book.active()).toEqual(["page-1"]);
    // 带修饰键的按键不归翻页
    expect(book.key(document.body, "ArrowRight", { metaKey: true })).toBe(false);
    expect(book.active()).toEqual(["page-1"]);
    book.window.close();
  });

  it("上一页 / 下一页按钮：点一下翻一页，hash 跟着走", () => {
    const book = open(three());
    book.button("page-next").click();
    expect(book.active()).toEqual(["page-2"]);
    expect(book.window.location.hash).toBe("#page-2");
    book.button("page-next").click();
    expect(book.active()).toEqual(["page-3"]);
    expect(book.window.location.hash).toBe("#page-3");
    book.button("page-prev").click();
    expect(book.active()).toEqual(["page-2"]);
    expect(book.window.location.hash).toBe("#page-2");
    book.window.close();
  });

  it("焦点在按钮上：空格 / 回车归按钮（只翻一页），方向键照旧翻页", () => {
    const book = open(three());
    const next = book.button("page-next");
    // 脚本不拦：浏览器随后自己触发按钮的 click，翻一页就停
    expect(book.key(next, " ")).toBe(false);
    expect(book.active()).toEqual(["page-1"]);
    next.click();
    expect(book.active()).toEqual(["page-2"]);
    expect(book.key(next, "Enter")).toBe(false);
    expect(book.active()).toEqual(["page-2"]);
    next.click();
    expect(book.active()).toEqual(["page-3"]);
    // 方向键不受焦点影响
    expect(book.key(next, "ArrowLeft")).toBe(true);
    expect(book.active()).toEqual(["page-2"]);
    // 第一页上「上一页」是灰的：灰按钮上的空格不会被当成翻页
    const prev = book.button("page-prev");
    expect(book.key(book.document.body, "Home")).toBe(true);
    expect(book.active()).toEqual(["page-1"]);
    expect(prev.disabled).toBe(true);
    expect(book.key(prev, " ")).toBe(false);
    expect(book.active()).toEqual(["page-1"]);
    book.window.close();
  });

  it("焦点在导航链接上：回车跟链接走（落到那一页），不被当成「下一页」", () => {
    const book = open(three(), "http://127.0.0.1/b.html#page-1");
    const third = book.link(3);
    // 脚本不拦回车；浏览器随后激活链接——那一下点击由脚本接管
    expect(book.key(third, "Enter")).toBe(false);
    expect(book.active()).toEqual(["page-1"]);
    expect(book.click(third)).toBe(true);
    expect(book.active()).toEqual(["page-3"]);
    expect(book.window.location.hash).toBe("#page-3");
    expect(book.scrollTo).toHaveBeenLastCalledWith(0, 0);
    // 链接上的方向键照旧翻页
    expect(book.key(third, "ArrowLeft")).toBe(true);
    expect(book.active()).toEqual(["page-2"]);
    book.window.close();
  });

  it("导航链接只接管不带修饰键的左键：Ctrl / Shift + 点击与中键交给浏览器", () => {
    const book = open(three(), "http://127.0.0.1/b.html#page-1");
    for (const init of [
      { ctrlKey: true },
      { metaKey: true },
      { shiftKey: true },
      { altKey: true },
      { button: 1 },
    ]) {
      expect(book.click(book.link(3), init), JSON.stringify(init)).toBe(false);
      // 脚本没动：页码与 hash 都还是第一页
      expect(book.active(), JSON.stringify(init)).toEqual(["page-1"]);
    }
    book.window.close();
  });

  it("hash 变了就跟着走：手改地址栏 / 浏览器的前进后退都能回到那一页", async () => {
    const book = open(three());
    // jsdom 的 hashchange 派发得比一个宏任务晚：轮询等它
    book.window.location.hash = "#page-3";
    await waitFor(() => expect(book.active()).toEqual(["page-3"]));
    expect(book.counter()).toBe("3 / 3");
    book.window.location.hash = "#page-1";
    await waitFor(() => expect(book.active()).toEqual(["page-1"]));
    expect(book.counter()).toBe("1 / 3");
    // 不认识的 hash：回第一页，并把地址栏写回第一页
    book.window.location.hash = "#nope";
    await waitFor(() => expect(book.window.location.hash).toBe("#page-1"));
    expect(book.active()).toEqual(["page-1"]);
    book.window.close();
  });

  it("没被接管的导航（如 Ctrl + 点击）落到 hash 上之后，页面也跟着切过去", async () => {
    const book = open(three(), "http://127.0.0.1/b.html#page-1");
    // 脚本放行的点击：浏览器自己把地址栏改成 #page-3，脚本经 hashchange 跟上
    expect(book.click(book.link(3), { ctrlKey: true })).toBe(false);
    await waitFor(() => expect(book.active()).toEqual(["page-3"]));
    expect(book.window.location.hash).toBe("#page-3");
    expect(book.errors).toEqual([]);
    book.window.close();
  });
});
