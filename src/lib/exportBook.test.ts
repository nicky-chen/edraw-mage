import { describe, expect, it } from "vitest";

import { htmlBook } from "./exportBook";
import type { PageSummary } from "./types/bindings/PageSummary";

function page(index: number, name: string): PageSummary {
  return { index, name } as PageSummary;
}

function build(options: Parameters<typeof htmlBook>[1]) {
  const book = htmlBook("示例文档", options);
  book.add(page(0, "第一页"), "<svg></svg>");
  book.add(page(1, "第二页"), "<svg></svg>");
  return new TextDecoder().decode(book.finish());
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

  it("翻页模式：CSP 放开内联脚本，带上一页 / 下一页、页码与键盘翻页，打印时全部可见", () => {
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
    // 脚本只在页面里给 body 加 paged（脚本跑不了时不隐藏任何一页），并处理方向键
    expect(html).toContain('document.body.classList.add("paged")');
    expect(html).toContain("ArrowRight");
    expect(html).toContain("ArrowLeft");
    expect(html).toContain("Home");
    expect(html).toContain("End");
    // 两页都在文档里（不是按需取）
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
