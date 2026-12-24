import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext, useEditorActions, type EditorActions } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";

import { LibraryPane } from "./LibraryPane";
import { SaveSymbolDialog } from "./SaveSymbolDialog";

const BOX = {
  id: "my_library/s_box",
  name: "我的方框",
  width: 80,
  height: 60,
  path: "M0 0 H80 V60 H0 Z",
  details: "",
  filled: true,
};
const TAG = { ...BOX, id: "my_library/s_tag", name: "标签", width: 60, height: 30 };
const MINE: SymbolGroup = { category: "pack/my_library", name: "", symbols: [BOX, TAG] };

/** 给面板一份动作：没给的用空实现（没有编辑器时的占位）。 */
function Harness({ actions, children }: { actions?: Partial<EditorActions>; children: ReactNode }) {
  const base = useEditorActions();
  return (
    <EditorActionsContext.Provider value={{ ...base, ...actions }}>
      {children}
    </EditorActionsContext.Provider>
  );
}

/** 只带选区与渲染项种类的场景（面板只看这两样来判断能不能「存为符号」）。 */
function sceneSelecting(...items: { id: string; kind: string }[]) {
  return {
    selection: items.length ? { ids: items.map((item) => item.id) } : null,
    items,
  } as unknown as SceneDto;
}

const renderPane = (actions: Partial<EditorActions>) =>
  render(
    <Harness actions={actions}>
      <LibraryPane onOpenDialog={() => undefined} />
    </Harness>,
  );

describe("符号库面板 ·「我的库」", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("右键「我的库」里的符号可以插入；删除要先确认，确认后才调删除", async () => {
    const insertSymbol = vi.fn();
    const removeLibrarySymbol = vi.fn(() => Promise.resolve());
    renderPane({
      symbols: [MINE],
      libraryCategories: ["pack/my_library"],
      insertSymbol,
      removeLibrarySymbol,
    });
    const section = screen.getByText("我的库").closest("section") as HTMLElement;
    // 分区头右侧是符号计数；两个符号都在
    expect(section.querySelector("button[aria-expanded]")).toHaveTextContent(/我的库\s*2/);
    const tile = within(section).getByRole("button", { name: "我的方框" });
    expect(within(section).getByRole("button", { name: "标签" })).toBeInTheDocument();

    // 菜单第一项是「插入到画布」
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 80 });
    const menu = await screen.findByRole("menu", { name: "我的库" });
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["插入到画布", "编辑符号…", "导出符号…", "从我的库删除"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "插入到画布" }));
    expect(insertSymbol).toHaveBeenCalledWith("my_library/s_box");
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    // Esc 只收菜单，焦点回到被右键的那个缩略图
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 80 });
    fireEvent.keyDown(await screen.findByRole("menu", { name: "我的库" }), { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());
    expect(tile).toHaveFocus();
    // 点外面也收
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 80 });
    await screen.findByRole("menu", { name: "我的库" });
    fireEvent.pointerDown(screen.getByRole("heading", { name: "符号" }));
    await waitFor(() => expect(screen.queryByRole("menu")).not.toBeInTheDocument());

    // 删除：先确认，说明会波及画布上的图形
    fireEvent.contextMenu(tile, { clientX: 40, clientY: 80 });
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "我的库" })).getByRole("menuitem", {
        name: "从我的库删除",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "删除符号" });
    expect(dialog).toHaveTextContent(
      "从「我的库」里删掉「我的方框」？画布上用到它的图形会变回矩形",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(removeLibrarySymbol).not.toHaveBeenCalled();

    fireEvent.contextMenu(tile, { clientX: 40, clientY: 80 });
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "我的库" })).getByRole("menuitem", {
        name: "从我的库删除",
      }),
    );
    fireEvent.click(
      within(await screen.findByRole("dialog", { name: "删除符号" })).getByRole("button", {
        name: "删除",
      }),
    );
    expect(removeLibrarySymbol).toHaveBeenCalledWith("my_library/s_box");
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
  });

  it("删除失败：原因留在对话框里，不关，也没有再试的机会被堵死", async () => {
    const removeLibrarySymbol = vi
      .fn()
      .mockRejectedValueOnce(new Error("读写本地文件失败: my-library.json：权限不够"))
      .mockResolvedValue(undefined);
    renderPane({ symbols: [MINE], libraryCategories: ["pack/my_library"], removeLibrarySymbol });
    fireEvent.contextMenu(screen.getByRole("button", { name: "我的方框" }), {
      clientX: 40,
      clientY: 80,
    });
    fireEvent.click(
      within(await screen.findByRole("menu", { name: "我的库" })).getByRole("menuitem", {
        name: "从我的库删除",
      }),
    );
    const dialog = await screen.findByRole("dialog", { name: "删除符号" });
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("权限不够");
    expect(screen.getByRole("dialog", { name: "删除符号" })).toBeInTheDocument();
    // 再点一次删除：这回成了
    fireEvent.click(within(dialog).getByRole("button", { name: "删除" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(removeLibrarySymbol).toHaveBeenCalledTimes(2);
  });

  it("「存为符号」恰好选中一个图形时才可用；点了打开命名对话框", () => {
    const saveSelectionAsSymbol = vi.fn();
    const { unmount } = renderPane({
      symbols: [],
      libraryCategories: [],
      scene: sceneSelecting(),
      saveSelectionAsSymbol,
    });
    expect(screen.getByRole("button", { name: "存为符号" })).toBeDisabled();
    // 还没存过符号：「我的库」提示从画布拖入，引导里带「导入符号」的入口
    expect(screen.getByText("拖拽图形到此处或者")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "AI 生成符号" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "导入符号" })).toBeEnabled();
    unmount();

    const shape = renderPane({
      symbols: [],
      libraryCategories: [],
      scene: sceneSelecting({ id: "a", kind: "shape" }),
      saveSelectionAsSymbol,
    });
    fireEvent.click(screen.getByRole("button", { name: "存为符号" }));
    expect(saveSelectionAsSymbol).toHaveBeenCalledTimes(1);
    shape.unmount();

    // 选中的是连接线 / 文本框，或选了两个：都不可用
    renderPane({
      symbols: [],
      libraryCategories: [],
      scene: sceneSelecting({ id: "a", kind: "text" }),
      saveSelectionAsSymbol,
    });
    expect(screen.getByRole("button", { name: "存为符号" })).toBeDisabled();
  });

  it("「我的库」在库目录对话框里被取消勾选后，面板里不再单列它", () => {
    renderPane({
      symbols: [MINE],
      // 目录里有它，但没在显示着的分类里
      libraryCategories: ["basic"],
    });
    expect(screen.queryByText("我的库")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "我的方框" })).not.toBeInTheDocument();
  });
});

describe("「存为符号」对话框", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("名称必填；与已有符号同名时提示会替换；确定时把去掉首尾空白的名称交出去并关闭", async () => {
    const onSave = vi.fn(() => Promise.resolve());
    const onClose = vi.fn();
    render(<SaveSymbolDialog existingNames={["我的方框"]} onSave={onSave} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "存为符号" });
    const input = within(dialog).getByRole("textbox", { name: "符号名称" });
    expect(input).toHaveFocus();

    fireEvent.submit(within(dialog).getByRole("textbox", { name: "符号名称" }).closest("form")!);
    expect(await within(dialog).findByRole("alert")).toHaveTextContent("请输入符号名称");
    expect(onSave).not.toHaveBeenCalled();

    // 同名：提示会替换
    fireEvent.change(input, { target: { value: "我的方框" } });
    expect(
      within(dialog).getByText("「我的库」里已有同名符号，保存会替换它。"),
    ).toBeInTheDocument();
    // 换个名字：提示消失；回车提交
    fireEvent.change(input, { target: { value: "  新符号 " } });
    expect(within(dialog).queryByText(/同名符号/)).not.toBeInTheDocument();
    fireEvent.submit(within(dialog).getByRole("textbox").closest("form")!);
    await waitFor(() => expect(onSave).toHaveBeenCalledWith("新符号"));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("引擎拒收（比如选中的是组合里的图形）：原因留在对话框里，不关；取消才关", async () => {
    const onSave = vi.fn(() =>
      Promise.reject(new Error("无效输入: 组合里的图形不能存成符号：请先取消组合")),
    );
    const onClose = vi.fn();
    render(<SaveSymbolDialog existingNames={[]} onSave={onSave} onClose={onClose} />);
    const dialog = screen.getByRole("dialog", { name: "存为符号" });
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "组合" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    expect(await within(dialog).findByRole("alert")).toHaveTextContent(
      "组合里的图形不能存成符号：请先取消组合",
    );
    expect(onClose).not.toHaveBeenCalled();
    // 接着改名字，错误提示清掉
    fireEvent.change(within(dialog).getByRole("textbox"), { target: { value: "组合2" } });
    expect(within(dialog).queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
