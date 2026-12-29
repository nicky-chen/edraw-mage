import { describe, expect, it } from "vitest";

import { extractHtml, hasRichImage } from "./htmlPaste";

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";

describe("HTML 粘贴的抽取", () => {
  it("按文档顺序抽出文字块与 data URL 图片", () => {
    const html = `<body><h1>标题</h1><p>第一段 <b>加粗</b> 文字</p>
      <div>你好 <img src="${PNG}"> 世界</div>
      <ul><li>甲</li><li>乙</li></ul><img src="https://example.com/x.png"></body>`;
    expect(extractHtml(html)).toEqual([
      { kind: "text", text: "标题" },
      { kind: "text", text: "第一段 加粗 文字" },
      { kind: "text", text: "你好" },
      { kind: "image", data_url: PNG },
      { kind: "text", text: "世界" },
      { kind: "text", text: "甲" },
      { kind: "text", text: "乙" },
    ]);
  });

  it("容器里的零散文字与子块按先后收，不串位", () => {
    expect(extractHtml("<div>前面<p>段落</p>后面</div>")).toEqual([
      { kind: "text", text: "前面" },
      { kind: "text", text: "段落" },
      { kind: "text", text: "后面" },
    ]);
  });

  it("换行留在块里、空白收整齐，脚本与样式里的文字不要，空块不收", () => {
    expect(
      extractHtml(
        "<p>第一行<br>第二行</p><script>var a = 1;</script><style>.x{}</style><p>   </p>",
      ),
    ).toEqual([{ kind: "text", text: "第一行\n第二行" }]);
    expect(extractHtml("<table><tr><td>格一</td><td>格二</td></tr></table>")).toEqual([
      { kind: "text", text: "格一" },
      { kind: "text", text: "格二" },
    ]);
  });

  it("只有 data URL 的图才算带图网页", () => {
    expect(hasRichImage(`<p>x</p><img src="${PNG}">`)).toBe(true);
    expect(hasRichImage('<p>x</p><img src="https://example.com/a.png">')).toBe(false);
    expect(hasRichImage(null)).toBe(false);
  });
});
