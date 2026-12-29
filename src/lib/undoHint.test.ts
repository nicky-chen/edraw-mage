import { describe, expect, it } from "vitest";

import { undoHintOf, undoHintText } from "./undoHint";

const entry = (kind: string, count: number) => ({ kind: kind as never, count });

describe("撤销提示条", () => {
  it("栈顶是删除 / 剪切才出提示，标识跟着栈的深度、种类与数量走", () => {
    expect(undoHintOf(undefined)).toBeNull();
    expect(undoHintOf([])).toBeNull();
    expect(undoHintOf([entry("move", 2)])).toBeNull();
    expect(undoHintOf([entry("delete", 3), entry("move", 1)])).toEqual({
      key: "2:delete:3",
      depth: 2,
      kind: "delete",
      count: 3,
    });
    // 同样的一步之后又删了一次：深度变了，是新的一条
    expect(undoHintOf([entry("delete", 3), entry("delete", 3)])?.key).toBe("2:delete:3");
    expect(undoHintOf([entry("delete", 3)])?.key).toBe("1:delete:3");
    expect(undoHintOf([entry("cut", 1)])).toMatchObject({ kind: "cut", count: 1 });
    // 撤销之后栈顶换成别的种类：提示收起
    expect(undoHintOf([entry("move", 2), entry("delete", 3)])).toBeNull();
  });

  it("depth 是撤销栈的长度：栈顶那一步深度为 1，交给引擎核对栈顶用", () => {
    expect(undoHintOf([entry("delete", 1)])?.depth).toBe(1);
    expect(undoHintOf([entry("delete", 1), entry("move", 1)])?.depth).toBe(2);
    const deep = [entry("cut", 4), ...Array.from({ length: 29 }, () => entry("move", 1))];
    expect(undoHintOf(deep)?.depth).toBe(30);
  });

  it("文案复用历史菜单的动作名", () => {
    const t = ((key: string, options?: Record<string, unknown>) =>
      key === "undoHint.message" ? `已${options?.action} ${options?.count} 个元素` : key) as never;
    expect(undoHintText({ key: "k", depth: 1, kind: "delete", count: 2 }, t)).toBe(
      "已history.delete 2 个元素",
    );
  });

  it("清空表格单元格：元素还在，提示说「清空了几个单元格」而不是「剪切了几个元素」", () => {
    const t = ((key: string, options?: Record<string, unknown>) =>
      key === "undoHint.clearMessage" ? `已清空 ${options?.count} 个单元格` : key) as never;
    const hint = undoHintOf([entry("table.clear", 2)]);
    expect(hint).toMatchObject({ kind: "table.clear", count: 2, depth: 1 });
    expect(undoHintText(hint!, t)).toBe("已清空 2 个单元格");
  });
});
