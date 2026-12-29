import { describe, expect, it } from "vitest";

import { dispatchPaste, isOutlineText, mermaidSource, tableRows } from "./pasteDispatch";

describe("粘贴分流", () => {
  it("自家图形数据优先于一切", () => {
    expect(dispatchPaste({ json: "[]", text: "graph TD\n  a --> b", rich: true })).toEqual({
      kind: "elements",
    });
    expect(dispatchPaste({ json: "  " })).toEqual({ kind: "text" });
  });

  it("Mermaid 源码（含代码围栏）排在大纲、表格与带图网页前面", () => {
    const fenced = "```mermaid\nflowchart LR\n  a --> b\n```";
    expect(dispatchPaste({ text: fenced, rich: true })).toEqual({
      kind: "mermaid",
      source: "flowchart LR\n  a --> b",
    });
    expect(mermaidSource("graph TD\n A-->B")).toBe("graph TD\n A-->B");
    expect(mermaidSource("sequenceDiagram\n  A->>B: hi")).toBeTruthy();
    expect(mermaidSource("mindmap\n  root((x))")).toBeTruthy();
    // 散文里引用一行不算；第一句得就是声明
    expect(mermaidSource("先这样写：\ngraph TD\n  a --> b")).toBeNull();
    expect(dispatchPaste({ text: "graph TD\n  a --> b", rich: true }).kind).toBe("mermaid");
  });

  it("缩进大纲：顶格的根、至少一行缩进、没有代码味", () => {
    expect(isOutlineText("项目\n  需求\n    调研\n  设计")).toBe(true);
    expect(isOutlineText("- 项目\n  - 需求\n    - 调研")).toBe(true);
    expect(isOutlineText("# 标题\n## 小节\n正文不缩进")).toBe(true);
    // 没有缩进、第一行就缩进、代码、太长、夹制表符的都不算
    expect(isOutlineText("甲\n乙")).toBe(false);
    expect(isOutlineText("  甲\n  乙")).toBe(false);
    expect(isOutlineText("function {\n  const a = 1;\n}")).toBe(false);
    expect(isOutlineText("甲\n  " + "长".repeat(81))).toBe(false);
    expect(isOutlineText("甲\t乙\n  丙\t丁")).toBe(false);
    expect(dispatchPaste({ text: "项目\n  需求\n", rich: true })).toEqual({
      kind: "outline",
      text: "项目\n  需求\n",
    });
  });

  it("制表符表格：两行两列以上才认，超上限退回纯文本", () => {
    expect(tableRows("名称\t数量\n甲\t1\n乙\t2")).toEqual([
      ["名称", "数量"],
      ["甲", "1"],
      ["乙", "2"],
    ]);
    expect(tableRows("甲\t1")).toBeNull();
    expect(tableRows("甲\t1\n乙")).toBeNull();
    const wide = Array.from({ length: 21 }, (_, r) =>
      Array.from({ length: 21 }, (_, c) => `${r}-${c}`).join("\t"),
    ).join("\n");
    expect(tableRows(wide)).toBeNull();
    expect(dispatchPaste({ text: "名称\t数量\n甲\t1", rich: true })).toEqual({
      kind: "table",
      rows: [
        ["名称", "数量"],
        ["甲", "1"],
      ],
    });
  });

  it("带图的网页在文字判定之后、纯文本之前；普通文字照旧", () => {
    expect(dispatchPaste({ text: "一段普通文字", rich: true })).toEqual({ kind: "rich" });
    expect(dispatchPaste({ text: "", rich: true })).toEqual({ kind: "rich" });
    expect(dispatchPaste({ text: "第一行\n第二行" })).toEqual({ kind: "text" });
    expect(dispatchPaste({ text: "  \n" })).toEqual({ kind: "text" });
  });

  it("「选择性粘贴」选纯文本：跳过识别，按文字粘", () => {
    expect(dispatchPaste({ text: "graph TD\n  a --> b", rich: true }, { plain: true })).toEqual({
      kind: "text",
    });
    expect(dispatchPaste({ text: "名称\t数量\n甲\t1" }, { plain: true })).toEqual({ kind: "text" });
    expect(dispatchPaste({ json: "[]", text: "x" }, { plain: true })).toEqual({ kind: "elements" });
  });
});
