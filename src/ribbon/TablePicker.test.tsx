import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext } from "@/lib/editorActions";

import { RIBBON_TAB_CONTENT } from "./RibbonTabs";
import { TableInsertDialog, TablePicker } from "./TablePicker";
import { makeActions } from "./testActions";

/** 只渲染插入选项卡的内容，动作走替身。 */
function renderInsertTab() {
  const actions = makeActions();
  const InsertTab = RIBBON_TAB_CONTENT.insert;
  if (!InsertTab) throw new Error("插入选项卡没有功能区内容");
  const view = render(
    <EditorActionsContext.Provider value={actions}>
      <div role="tabpanel">
        <InsertTab />
      </div>
    </EditorActionsContext.Provider>,
  );
  return { actions, ...view };
}

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("表格网格选择器", () => {
  it("悬停到 3×2：状态行显示 M × N，左上 3×2 格高亮", () => {
    render(<TablePicker onInsert={vi.fn()} onOpenOptions={vi.fn()} />);
    // 默认停在 1×1
    expect(screen.getByText("1 × 1")).toBeInTheDocument();
    fireEvent.mouseEnter(screen.getByRole("button", { name: "3 × 2" }));
    expect(screen.getByText("3 × 2")).toBeInTheDocument();
    // 左上 3×2 里的格子亮着，右边 / 下边的没亮
    for (const name of ["1 × 1", "2 × 2", "3 × 1", "3 × 2"]) {
      expect(screen.getByRole("button", { name }), name).toHaveClass("bg-accent");
    }
    for (const name of ["4 × 1", "1 × 3", "4 × 3"]) {
      expect(screen.getByRole("button", { name }), name).not.toHaveClass("bg-accent");
    }
  });

  it("点一格直接插入 M×N（不带表头）", () => {
    const onInsert = vi.fn();
    const onOpenOptions = vi.fn();
    render(<TablePicker onInsert={onInsert} onOpenOptions={onOpenOptions} />);
    fireEvent.click(screen.getByRole("button", { name: "2 × 3" }));
    expect(onInsert).toHaveBeenCalledWith(2, 3, false);
    expect(onOpenOptions).not.toHaveBeenCalled();
  });

  it("底部的「插入表格选项…」打开完整对话框", () => {
    const onOpenOptions = vi.fn();
    render(<TablePicker onInsert={vi.fn()} onOpenOptions={onOpenOptions} />);
    fireEvent.click(screen.getByRole("button", { name: "插入表格选项…" }));
    expect(onOpenOptions).toHaveBeenCalledTimes(1);
  });
});

describe("插入表格对话框", () => {
  it("行列数、表头开关与插入参数", () => {
    const onInsert = vi.fn();
    render(<TableInsertDialog open onClose={vi.fn()} onInsert={onInsert} />);
    const dialog = screen.getByRole("dialog", { name: "插入表格" });
    // 默认 3×3、不勾表头
    expect(within(dialog).getByRole("spinbutton", { name: "行数" })).toHaveValue(3);
    expect(within(dialog).getByRole("spinbutton", { name: "列数" })).toHaveValue(3);
    const header = within(dialog).getByRole("checkbox", { name: "包含表头行" });
    expect(header).not.toBeChecked();
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "行数" }), {
      target: { value: "2" },
    });
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "列数" }), {
      target: { value: "4" },
    });
    fireEvent.click(header);
    fireEvent.click(within(dialog).getByRole("button", { name: "插入" }));
    expect(onInsert).toHaveBeenCalledWith(2, 4, true);
  });

  it("行列数越界（0 / 21）时插入按钮禁用", () => {
    const onInsert = vi.fn();
    render(<TableInsertDialog open onClose={vi.fn()} onInsert={onInsert} />);
    const dialog = screen.getByRole("dialog", { name: "插入表格" });
    const rows = within(dialog).getByRole("spinbutton", { name: "行数" });
    const cols = within(dialog).getByRole("spinbutton", { name: "列数" });
    const insert = within(dialog).getByRole("button", { name: "插入" });
    expect(insert).toBeEnabled();
    fireEvent.change(rows, { target: { value: "21" } });
    expect(insert).toBeDisabled();
    fireEvent.change(rows, { target: { value: "0" } });
    expect(insert).toBeDisabled();
    fireEvent.change(rows, { target: { value: "2" } });
    fireEvent.change(cols, { target: { value: "21" } });
    expect(insert).toBeDisabled();
    fireEvent.click(insert);
    expect(onInsert).not.toHaveBeenCalled();
  });

  it("取消关闭对话框；关着时不渲染", () => {
    const onClose = vi.fn();
    const { rerender } = render(<TableInsertDialog open onClose={onClose} onInsert={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    rerender(<TableInsertDialog open={false} onClose={onClose} onInsert={vi.fn()} />);
    expect(screen.queryByRole("dialog", { name: "插入表格" })).not.toBeInTheDocument();
  });
});

describe("插入选项卡里的表格入口", () => {
  it("「表格」是带下拉的大按钮：网格里点一格就按行列数插入", async () => {
    const { actions } = renderInsertTab();
    const trigger = screen.getByRole("button", { name: "表格" });
    expect(trigger).toBeEnabled();
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "表格" });
    fireEvent.mouseEnter(within(menu).getByRole("button", { name: "3 × 2" }));
    fireEvent.click(within(menu).getByRole("button", { name: "3 × 2" }));
    expect(actions.insertTable).toHaveBeenCalledWith(3, 2, false);
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
  });

  it("「插入表格选项…」打开对话框：填行列数、勾表头后插入", async () => {
    const { actions } = renderInsertTab();
    fireEvent.click(screen.getByRole("button", { name: "表格" }));
    const menu = await screen.findByRole("menu", { name: "表格" });
    fireEvent.click(within(menu).getByRole("button", { name: "插入表格选项…" }));
    const dialog = await screen.findByRole("dialog", { name: "插入表格" });
    // 下拉先收起，对话框还在
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "行数" }), {
      target: { value: "2" },
    });
    fireEvent.change(within(dialog).getByRole("spinbutton", { name: "列数" }), {
      target: { value: "2" },
    });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "包含表头行" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "插入" }));
    expect(actions.insertTable).toHaveBeenCalledWith(2, 2, true);
    expect(screen.queryByRole("dialog", { name: "插入表格" })).not.toBeInTheDocument();
  });
});
