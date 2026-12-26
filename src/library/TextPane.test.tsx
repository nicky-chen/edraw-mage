import { fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext, useEditorActions, type EditorActions } from "@/lib/editorActions";
import documentColors from "@/lib/documentColors.json";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";

import { TextPane } from "./TextPane";

/** 给面板一份动作：没给的用空实现（没有编辑器时的占位）。 */
function Harness({ actions, children }: { actions?: Partial<EditorActions>; children: ReactNode }) {
  const base = useEditorActions();
  return (
    <EditorActionsContext.Provider value={{ ...base, ...actions }}>
      {children}
    </EditorActionsContext.Provider>
  );
}

/** 十六进制颜色 → jsdom 里行内样式序列化出来的 `rgb(r, g, b)`。 */
const toRgb = (hex: string) => {
  const value = Number.parseInt(hex.slice(1), 16);
  return `rgb(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255})`;
};

const NAMES = ["标题", "小标题", "小小标题", "正文", "强调", "引注", "说明"];

describe("「文字」分栏", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("七条预置样式从大到小排；每条按自己的样式预览，颜色都取自文档色板", () => {
    const insertStyledText = vi.fn();
    render(
      <Harness actions={{ insertStyledText }}>
        <TextPane />
      </Harness>,
    );
    const pane = screen.getByRole("complementary", { name: "文字" });
    fireEvent.click(within(pane).getByRole("button", { name: "文字设计" }));
    const buttons = NAMES.map((name) => within(pane).getByRole("button", { name }));
    expect(buttons.map((button) => button.textContent)).toEqual(NAMES);
    const palette: readonly string[] = documentColors.palette;
    for (const button of buttons) {
      const span = button.querySelector("span") as HTMLElement;
      // 颜色是文档数据：一定在色板里（没有在组件里另写色值）
      expect(palette.map(toRgb)).toContain(span.style.color);
    }
    // 预览的样子跟着样式走：标题最大加粗居中，正文不加粗，引注斜体
    const preview = (name: string) =>
      within(pane).getByRole("button", { name }).querySelector("span") as HTMLElement;
    expect(preview("标题")).toHaveClass("text-2xl", "font-bold", "text-center");
    expect(preview("正文")).toHaveClass("text-sm");
    expect(preview("正文")).not.toHaveClass("font-bold");
    expect(preview("引注")).toHaveClass("text-xs", "italic");
    // 标题的颜色就是预览的颜色
    const title = preview("标题");
    fireEvent.click(title.closest("button")!);
    const [style] = insertStyledText.mock.lastCall as unknown as [{ color: string }, unknown];
    expect(title.style.color).toBe(toRgb(style.color));
  });

  it("点一条：带着这条的样式与文本框尺寸交给插入动作，样式是字段级补丁的完整形态", () => {
    const insertStyledText = vi.fn();
    render(
      <Harness actions={{ insertStyledText }}>
        <TextPane />
      </Harness>,
    );
    const pane = screen.getByRole("complementary", { name: "文字" });
    fireEvent.click(within(pane).getByRole("button", { name: "标题" }));
    expect(insertStyledText).toHaveBeenLastCalledWith(
      {
        font_family: null,
        font_size: 28,
        color: documentColors.palette[1],
        bold: true,
        italic: null,
        underline: null,
        align: "center",
        v_align: null,
        line_height: 1.2,
        list: null,
        script: null,
        highlight: null,
      },
      { width: 360, height: 64 },
    );

    // 每一条都自己的字号；字号大的文本框也大
    const boxes: { style: TextStylePatch; box: { width: number; height: number } }[] = [];
    fireEvent.click(within(pane).getByRole("button", { name: "文字设计" }));
    for (const name of NAMES.slice(1)) {
      fireEvent.click(within(pane).getByRole("button", { name }));
      const [style, box] = insertStyledText.mock.lastCall as unknown as [
        TextStylePatch,
        { width: number; height: number },
      ];
      boxes.push({ style, box });
    }
    const sizes = [28, ...boxes.map((entry) => entry.style.font_size)];
    expect(sizes).toEqual([28, 20, 15, 12, 14, 11, 10]);
    for (const { style, box } of boxes) {
      expect(box.height).toBeGreaterThanOrEqual((style.font_size ?? 0) * 2);
      expect(documentColors.palette).toContain(style.color);
    }
  });
});

it("文字搜索只导航匹配项，输入法组词和画布选区互不干扰", async () => {
  await changeLanguage("zh");
  const insertStyledText = vi.fn();
  render(
    <Harness actions={{ insertStyledText }}>
      <TextPane />
      <div tabIndex={-1} data-canvas-viewport="" data-testid="canvas" />
    </Harness>,
  );
  const search = screen.getByRole("searchbox");
  search.focus();
  fireEvent.change(search, { target: { value: "标题" } });
  expect(screen.getAllByRole("button")).toHaveLength(3);
  fireEvent.keyDown(search, { key: "ArrowDown", isComposing: true });
  fireEvent.keyDown(search, { key: "Escape", isComposing: true });
  expect(search).toHaveFocus();
  expect(search).toHaveValue("标题");
  fireEvent.keyDown(search, { key: "ArrowDown" });
  const choices = screen.getAllByRole("button");
  expect(choices[0]).toHaveFocus();
  fireEvent.keyDown(choices[0], { key: "ArrowDown" });
  expect(choices[1]).toHaveFocus();
  fireEvent.keyDown(choices[1], { key: "End" });
  expect(choices[2]).toHaveFocus();
  fireEvent.keyDown(choices[2], { key: "Escape" });
  expect(search).toHaveFocus();
  fireEvent.keyDown(search, { key: "Escape" });
  expect(search).toHaveValue("");
  expect(screen.getByRole("button", { name: "文字排版" })).toHaveAttribute("aria-pressed", "true");
  fireEvent.keyDown(search, { key: "Escape" });
  expect(screen.getByTestId("canvas")).toHaveFocus();
  expect(insertStyledText).not.toHaveBeenCalled();
});
