import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import i18n from "@/i18n";
import { UndoHintBar } from "./UndoHintBar";
import { UNDO_HINT_MS } from "@/lib/undoHint";

beforeAll(async () => {
  await i18n.changeLanguage("zh");
});

describe("撤销提示条", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("删除之后出「已删除 N 个元素 · 撤销」，点了把这一步交给撤销、停一会儿自己消失", () => {
    const onUndo = vi.fn();
    const hint = { key: "3:delete:2", depth: 3, kind: "delete", count: 2 };
    const { container } = render(<UndoHintBar hint={hint} onUndo={onUndo} />);
    const bar = screen.getByRole("status");
    expect(bar).toHaveTextContent("已删除 2 个元素");
    fireEvent.click(screen.getByRole("button", { name: "撤销" }));
    // 交出去的就是提示条对应的那一步（深度 / 种类 / 数量），调用方拿它核对引擎栈顶
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(onUndo).toHaveBeenCalledWith(hint);
    act(() => vi.advanceTimersByTime(UNDO_HINT_MS));
    expect(container).toBeEmptyDOMElement();
  });

  it("历史一变（撤销之后栈顶不是那一步）就收起", () => {
    const { rerender, container } = render(
      <UndoHintBar hint={{ key: "3:cut:1", depth: 3, kind: "cut", count: 1 }} onUndo={vi.fn()} />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("已剪切 1 个元素");
    rerender(<UndoHintBar hint={null} onUndo={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });
});
