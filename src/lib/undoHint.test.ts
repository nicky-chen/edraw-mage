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

  it("文案复用历史菜单的动作名", () => {
    const t = ((key: string, options?: Record<string, unknown>) =>
      key === "undoHint.message" ? `已${options?.action} ${options?.count} 个元素` : key) as never;
    expect(undoHintText({ key: "k", kind: "delete", count: 2 }, t)).toBe(
      "已history.delete 2 个元素",
    );
  });
});
