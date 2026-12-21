import { describe, expect, it } from "vitest";
import type { VerticalDraft } from "./types/bindings/VerticalDraft";
import { changeRuns, fullText, readVertical } from "./verticalDraft";

const doc: VerticalDraft = {
  width: 600,
  height: 300,
  rtl: true,
  runs: [
    {
      text: "甲😀乙\n丙",
      family: "Arial",
      size: 12,
      leading: 1.5,
      tracking: 2,
      color: "#000000",
      background: null,
      bold: false,
      italic: false,
      underline: false,
      strike: false,
    },
  ],
};
function image(value: unknown) {
  const data = btoa(
    Array.from(new TextEncoder().encode(JSON.stringify(value)), (b) => String.fromCharCode(b)).join(
      "",
    ),
  );
  return (
    "data:image/svg+xml;base64," +
    btoa('<svg><metadata id="local-vertical-v1">' + data + "</metadata></svg>")
  );
}
describe("竖排文字分段", () => {
  it("按浏览器选区修改格式，恢复后合并，不改源数据", () => {
    const span = { start: 1, end: 3 };
    const bold = changeRuns(doc, span, { bold: true });
    expect(bold.runs.map((r) => r.text)).toEqual(["甲", "😀", "乙\n丙"]);
    expect(changeRuns(bold, span, { bold: false })).toEqual(doc);
    expect(fullText(changeRuns(bold, { start: 0, end: 4 }, {}, "文"))).toEqual("文\n丙");
    expect(doc.runs[0].bold).toBe(false);
  });
  it("跨段插入、清空后仍有默认格式", () => {
    const draft = changeRuns(doc, { start: 0, end: 1 }, { italic: true });
    const empty = changeRuns(draft, { start: 0, end: fullText(doc).length }, {}, "");
    expect(empty.runs).toHaveLength(1);
    expect(fullText(changeRuns(empty, { start: 0, end: 0 }, {}, "字"))).toBe("字");
  });
  it("只读取有效的竖排分段与尺寸", () => {
    expect(readVertical(image(doc))).toEqual(doc);
    for (const data of [
      { ...doc, width: -10 },
      { ...doc, rtl: "yes" },
      { ...doc, runs: [] },
      { ...doc, runs: [null] },
      null,
    ])
      expect(readVertical(image(data))).toBeUndefined();
    for (const patch of [
      { family: "" },
      { size: 0 },
      { tracking: 61 },
      { leading: -1 },
      { color: "url(x)" },
      { background: "red" },
      { text: 10 },
    ]) {
      expect(readVertical(image({ ...doc, runs: [{ ...doc.runs[0], ...patch }] }))).toBeUndefined();
    }
  });
});
