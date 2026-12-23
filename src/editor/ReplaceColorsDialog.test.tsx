import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { changeLanguage } from "@/i18n";
import documentColors from "@/lib/documentColors.json";
import { EditorActionsContext } from "@/lib/editorActions";
import { makeActions, testScene } from "@/ribbon/testActions";
import { ReplaceColorsDialog, replacementPalette } from "./ReplaceColorsDialog";

const [white, ink, gray, other] = documentColors.palette;
describe("批量换色", () => {
  it("合并颜色大小写和透明通道，识别图案、线渐变与保护范围", () => {
    const item = testScene().items[0];
    const scene = testScene({
      selection: { ids: ["1"] },
      items: [
        {
          ...item,
          id: "1",
          fill: white.toUpperCase(),
          pattern: { foreground: gray, background: white },
          stroke_gradient: { to: other },
        },
        { ...item, id: "2", fill: "#70" + gray.slice(1), stroke_width: 0 },
        { ...item, id: "3", fill: ink, stroke: white, locked: true },
        { ...item, id: "4", fill: ink, stroke: white, protection: { group_style: true } },
        { ...item, id: "5", fill: ink, stroke: gray, protection: { group_fill: true } },
        { ...item, id: "6", fill: ink, data_rule: {}, stroke_width: 0 },
      ],
    });
    expect(replacementPalette(scene, true)).toEqual({
      fills: [white, gray],
      strokes: [ink, other],
    });
    expect(replacementPalette(scene, false)).toEqual({
      fills: [white, gray],
      strokes: [ink, other, gray],
    });
  });

  it("切换范围清掉勾选，嵌套取色取消不关外层，联动不覆盖手选", async () => {
    await changeLanguage("zh");
    const item = testScene().items[0];
    const scene = testScene({
      selection: { ids: ["e1"] },
      items: [
        { ...item, stroke: white },
        { ...item, id: "2", fill: gray },
      ],
    });
    const actions = makeActions({ scene });
    const close = vi.fn();
    render(
      <EditorActionsContext.Provider value={actions}>
        <ReplaceColorsDialog scene={scene} close={close} />
      </EditorActionsContext.Provider>,
    );
    const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
    const group = (name: string) => within(screen.getByRole("group", { name }));
    const pick = (label: string, name: string) =>
      fireEvent.click(group(label).getByRole("button", { name }));
    expect(screen.getByRole("button", { name: "仅选区" })).toHaveAttribute("aria-pressed", "true");
    pick("填充颜色", white);
    click("当前页");
    expect(screen.getByRole("button", { name: "应用" })).toBeDisabled();
    click("更多颜色");
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(close).not.toHaveBeenCalled();
    pick("填充颜色", "全选");
    pick("线条颜色", ink);
    const link = screen.getByRole("checkbox");
    fireEvent.click(link);
    expect(group("线条颜色").getByRole("button", { name: white })).toBeDisabled();
    fireEvent.click(link);
    expect(group("线条颜色").getByRole("button", { name: ink })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    pick("替换为", other);
    click("应用");
    expect(actions.setStyle).toHaveBeenCalledWith(
      expect.objectContaining({
        replace_colors: {
          page_id: "p1",
          selection_only: false,
          fills: [white, gray],
          strokes: [ink],
          target: other,
        },
      }),
    );
    expect(close).toHaveBeenCalledTimes(1);
  });
});
