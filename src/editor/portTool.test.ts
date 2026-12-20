import { describe, expect, it } from "vitest";

import { portPressDecision } from "./portTool";

describe("连接点工具的按下判定", () => {
  const shape = { portElement: null, portIndex: null, elementId: "e1", itemKind: "shape" };

  it("压在连接点标记上：拖动它；按住 Alt 是删除", () => {
    const onMark = { ...shape, portElement: "e1", portIndex: 2 };
    expect(portPressDecision(onMark, false)).toEqual({
      kind: "drag",
      element: "e1",
      index: 2,
    });
    expect(portPressDecision(onMark, true)).toEqual({
      kind: "remove",
      element: "e1",
      index: 2,
    });
  });

  it("压在图形上：在按下处加一个连接点", () => {
    expect(portPressDecision(shape, false)).toEqual({ kind: "add", element: "e1" });
    // 按住 Alt 压在图形上：也是加（Alt 只对标记生效）
    expect(portPressDecision(shape, true)).toEqual({ kind: "add", element: "e1" });
  });

  it("文本框、连接线与空白处不动", () => {
    expect(
      portPressDecision({ ...shape, itemKind: "text" }, false),
    ).toBeNull();
    expect(
      portPressDecision({ ...shape, itemKind: "connector" }, false),
    ).toBeNull();
    expect(
      portPressDecision({ portElement: null, portIndex: null, elementId: null, itemKind: undefined }, false),
    ).toBeNull();
  });

  it("标记信息不全（有元素没序号）：不当成标记处理", () => {
    expect(
      portPressDecision({ ...shape, portElement: "e1", portIndex: null }, false),
    ).toEqual({ kind: "add", element: "e1" });
  });
});
