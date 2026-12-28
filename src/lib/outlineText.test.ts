import { describe, expect, it } from "vitest";

import { outlineOwner, outlineToText } from "./outlineText";
import type { OutlineRow } from "./types/bindings/OutlineRow";

const row = (depth: number, owner?: string): OutlineRow => ({
  id: `${depth}-${Math.random()}`,
  depth,
  parent: null,
  folded: null,
  indent: null,
  outdent: null,
  ...(owner ? { owner } : {}),
});

describe("大纲文本模式", () => {
  it("每行一个主题，每深一级缩进两个空格", () => {
    const rows = [row(0), row(1), row(2), row(1)];
    expect(outlineToText(rows, (r) => `第${r.depth}层`)).toBe("第0层\n  第1层\n    第2层\n  第1层");
    expect(outlineToText([], () => "x")).toBe("");
  });

  it("整棵树都来自同一张代码生成的思维导图时给出它的来源", () => {
    expect(outlineOwner([row(0, "a"), row(1, "a"), row(1, "a")])).toBe("a");
    expect(outlineOwner([row(0), row(1, "a")])).toBeUndefined();
    expect(outlineOwner([row(0, "a"), row(1, "b")])).toBeUndefined();
    expect(outlineOwner([])).toBeUndefined();
  });
});
