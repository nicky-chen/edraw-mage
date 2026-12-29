import { describe, expect, it } from "vitest";

import { hoverTipOf } from "./hoverTip";

describe("悬停卡片的内容", () => {
  it("自定义提示优先，没有就列属性，两样都没有不出卡片", () => {
    expect(hoverTipOf({})).toBeNull();
    expect(hoverTipOf({ tooltip: "   " })).toBeNull();
    expect(hoverTipOf({ tooltip: " 这是服务器 " })).toEqual({ text: "这是服务器", rows: [] });
    const property = (name: string, value: string) => ({
      name,
      value,
      kind: "text" as never,
      prompt: "",
      choices: [],
      format: "decimal" as never,
      decimals: 0,
      grouping: false,
      unit: "",
    });
    expect(hoverTipOf({ properties: [property("机房", "A 区"), property("备注", "  ")] })).toEqual({
      text: null,
      rows: [["机房", "A 区"]],
    });
    expect(hoverTipOf({ tooltip: "说明", properties: [property("机房", "A 区")] })).toEqual({
      text: "说明",
      rows: [["机房", "A 区"]],
    });
  });
});
