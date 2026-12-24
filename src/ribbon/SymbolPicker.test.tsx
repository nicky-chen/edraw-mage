import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { EditorActionsContext } from "@/lib/editorActions";
import { RibbonMenu } from "./RibbonMenu";
import { SymbolPicker } from "./SymbolPicker";
import { makeActions } from "./testActions";

function delayedPicker() {
  const onPick = vi.fn();
  const retryCatalog = vi.fn();
  const view = (catalogState: "loading" | "failed" | "ready") => (
    <EditorActionsContext.Provider
      value={makeActions({
        catalogState,
        retryCatalog,
        ...(catalogState === "ready" ? {} : { symbols: [] }),
      })}
    >
      <RibbonMenu label="picker">
        <SymbolPicker value="ellipse" onPick={onPick} />
      </RibbonMenu>
    </EditorActionsContext.Provider>
  );
  const { rerender } = render(view("loading"));
  const trigger = screen.getByRole("button", { name: "picker" });
  return {
    trigger,
    onPick,
    retryCatalog,
    update: (state: Parameters<typeof view>[0]) => rerender(view(state)),
  };
}

describe("异步图形菜单", () => {
  it.each(["ArrowDown", "ArrowUp"])("等待期间保留 %s 的打开方向", (key) => {
    const { trigger, onPick, update } = delayedPicker();
    fireEvent.keyDown(trigger, { key });
    const menu = screen.getByRole("menu");
    expect(menu.contains(document.activeElement)).toBe(true);
    update("ready");
    const buttons = within(menu).getAllByRole("button");
    expect(buttons[key === "ArrowUp" ? 2 : 1]).toHaveFocus();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("重试不关闭菜单，按 Esc 后迟到的目录不抢焦点", () => {
    const { trigger, onPick, retryCatalog, update } = delayedPicker();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    update("failed");
    const retry = within(screen.getByRole("alert")).getByRole("button");
    expect(retry).toHaveFocus();
    fireEvent.click(retry);
    expect(retryCatalog).toHaveBeenCalledOnce();
    update("loading");
    expect(screen.getByRole("menu").contains(document.activeElement)).toBe(true);
    fireEvent.keyDown(document, { key: "Escape" });
    update("ready");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger).toHaveFocus();
    expect(onPick).not.toHaveBeenCalled();
  });
});
