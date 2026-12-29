import { describe, expect, it } from "vitest";

import { diffMermaid, diffStats } from "./mermaidDiff";

describe("mermaidDiff", () => {
  it("相同版本只有 same 行", () => {
    const lines = diffMermaid("flowchart TD\n  a --> b\n", "flowchart TD\n  a --> b\n");
    expect(lines.map((line) => [line.kind, line.text])).toEqual([
      ["same", "flowchart TD"],
      ["same", "  a --> b"],
    ]);
    expect(diffStats(lines)).toEqual({ added: 0, removed: 0, changed: 0 });
  });

  it("区分新增 / 删除并保留位置与行号", () => {
    const lines = diffMermaid(
      "flowchart TD\n  a[开始] --> b[审核]\n  b[审核] --> c[结束]",
      "flowchart TD\n  a[开始] --> b[审核]\n  b[审核] --> d[检查]\n  d[检查] --> e[归档]",
    );
    expect(diffStats(lines)).toEqual({ added: 2, removed: 1, changed: 3 });
    const kinds = lines.map((line) => line.kind);
    expect(kinds.filter((kind) => kind === "same")).toHaveLength(2);
    expect(lines.find((line) => line.kind === "removed")?.text).toContain("结束");
    expect(lines.find((line) => line.kind === "added")?.text).toContain("检查");
    const added = lines.filter((line) => line.kind === "added");
    expect(added.at(-1)).toMatchObject({ text: "  d[检查] --> e[归档]", after: 4, before: null });
  });

  it("空旧版时全部算新增；空白与换行归一", () => {
    const lines = diffMermaid("", "flowchart TD\r\n  a --> b\r\n");
    expect(lines.map((line) => line.kind)).toEqual(["added", "added"]);
    expect(diffStats(lines)).toEqual({ added: 2, removed: 0, changed: 2 });
  });
});
