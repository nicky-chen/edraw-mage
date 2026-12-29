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
    // 大纲面板回写的文本（每深一级两个空格）照旧认
    expect(isOutlineText("中心主题\n  分支一\n    分支一的子项\n  分支二")).toBe(true);
    // 标题里夹着正文：引擎把不是标题的行当正文丢掉，不当大纲
    expect(isOutlineText("# 标题\n## 小节\n正文不缩进")).toBe(false);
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

  it("缩进单位要一致：2 或 4 个空格、一级一级往下；每行都带项目符号 / 序号时放宽", () => {
    expect(isOutlineText("项目\n    需求\n        调研")).toBe(true);
    // Markdown 有序列表的子项缩进 3 个空格
    expect(isOutlineText("1. 项目\n   - 需求\n      - 调研")).toBe(true);
    expect(isOutlineText("1. 项目\n   1. 需求\n   2. 设计")).toBe(true);
    // 跳级：第一处就缩了两级 / 中间越过一级；单位混用
    expect(isOutlineText("项目\n      需求")).toBe(false);
    expect(isOutlineText("项目\n  需求\n        调研")).toBe(false);
    expect(isOutlineText("项目\n  需求\n     调研")).toBe(false);
    // 子项不带项目符号 / 序号就不放宽（3 个空格是有序列表的续行）
    expect(isOutlineText("1. 项目\n   只是同一项的续行")).toBe(false);
  });

  it("Markdown 标题：全是标题、至少一个比首行深的才是大纲；夹正文段落的按带图网页 / 纯文本走", () => {
    expect(isOutlineText("# 标题\n## 小节\n### 细节")).toBe(true);
    expect(isOutlineText("## 标题\n### 小节")).toBe(true);
    // 两个并列的一级标题：没有更深的一级
    expect(isOutlineText("# 标题\n# 另一个标题")).toBe(false);
    const readme =
      "# README\n\n这是一个段落，讲这个项目是做什么的。\n\n## 安装\n\n先装依赖再运行。";
    expect(isOutlineText(readme)).toBe(false);
    expect(dispatchPaste({ text: readme, rich: true })).toEqual({ kind: "rich" });
    expect(dispatchPaste({ text: readme })).toEqual({ kind: "text" });
    expect(dispatchPaste({ text: "# 标题\n## 小节\n### 细节" })).toEqual({
      kind: "outline",
      text: "# 标题\n## 小节\n### 细节",
    });
  });

  it("靠缩进表结构的代码不是大纲：Python、YAML、单空格续行、diff 块", () => {
    expect(isOutlineText('def main():\n    print("你好")\n\n    return 0')).toBe(false);
    expect(isOutlineText('version: "3"\nservices:\n  web:\n    image: nginx')).toBe(false);
    expect(isOutlineText("项目计划\n 第一季度完成调研\n 第二季度完成设计")).toBe(false);
    // `git diff` 的 index 行带一个前导空格
    expect(
      isOutlineText(
        "diff --git a/甲.txt b/甲.txt\n index 111..222 100644\n--- a/甲.txt\n+++ b/甲.txt",
      ),
    ).toBe(false);
    // 其余代码味：函数调用、反引号、网址、块注释、`::`、箭头
    expect(isOutlineText("计划\n  调用 foo(x)\n  设计")).toBe(false);
    expect(isOutlineText("计划\n  用 `npm` 安装")).toBe(false);
    expect(isOutlineText("资源\n  https://example.com/doc")).toBe(false);
    expect(isOutlineText("说明\n  /* 注释 */")).toBe(false);
    expect(isOutlineText("计划\n  第一步::第二步")).toBe(false);
    expect(isOutlineText("流程\n  甲 -> 乙")).toBe(false);
    expect(isOutlineText("映射\n  key => value")).toBe(false);
    // 全角冒号结尾、时间这类不是代码味
    expect(isOutlineText("准备\n  上午 10:30 开会")).toBe(true);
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

  it("制表符表格：某格超过 2000 字（按码点）整张不认，省一次失败往返；正好 2000 字还在上限内", () => {
    const withCell = (cell: string) => `名称\t数量\n${cell}\t1`;
    expect(tableRows(withCell("字".repeat(2000)))).toEqual([
      ["名称", "数量"],
      ["字".repeat(2000), "1"],
    ]);
    // 代理对占两个码元、算一个字（与引擎的 chars() 一致）
    expect(tableRows(withCell("😀".repeat(2000)))).not.toBeNull();
    expect(tableRows(withCell("字".repeat(2001)))).toBeNull();
    expect(dispatchPaste({ text: withCell("字".repeat(2001)) })).toEqual({ kind: "text" });
    // 「选择性粘贴」之外没有带图网页可退时才退回纯文本；带了就按带图网页走（文字判定都不认）
    expect(dispatchPaste({ text: withCell("字".repeat(2001)), rich: true })).toEqual({
      kind: "rich",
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
