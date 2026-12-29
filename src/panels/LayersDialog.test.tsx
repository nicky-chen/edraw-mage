import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext, useEditorActions, type EditorActions } from "@/lib/editorActions";
import type { LayerSummary } from "@/lib/types/bindings/LayerSummary";

import { LayersDialog } from "./LayersDialog";

/** 图层替身：`id` 为 null 是默认层（名字是空串，界面叫它「默认图层」）。 */
const layer = (overrides: Partial<LayerSummary> = {}): LayerSummary => ({
  id: null,
  name: "",
  visible: true,
  locked: false,
  active: false,
  view_hidden: false,
  ...overrides,
});

/** 画布上有选中的场景替身（对话框只看 `selection.ids`）；null 是没选中。 */
const sceneOf = (ids: string[] | null) =>
  ({
    page: { id: "page-1" },
    selection: ids ? { ids } : null,
  }) as unknown as EditorActions["scene"];

/** 给对话框一份动作：没给的用空实现。 */
function Harness({ actions, children }: { actions?: Partial<EditorActions>; children: ReactNode }) {
  const base = useEditorActions();
  return (
    <EditorActionsContext.Provider value={{ ...base, ...actions }}>
      {children}
    </EditorActionsContext.Provider>
  );
}

/**
 * 渲染图层对话框：`layers` 是引擎顺序（自下而上，默认层在前），`currentLayer` 是当前层。
 * 返回动作替身，方便断言每个控件发了什么。
 */
function renderDialog({
  layers = [layer({ active: true })],
  currentLayer = null,
  selection = null,
  readOnly = false,
}: {
  layers?: LayerSummary[];
  currentLayer?: string | null;
  selection?: string[] | null;
  /** 只读查看：图层的写操作全部禁用。 */
  readOnly?: boolean;
} = {}) {
  const layerAction = vi.fn(() => Promise.resolve(null));
  const onClose = vi.fn();
  const actions: Partial<EditorActions> = {
    // 只读时场景也带着只读标志（调用方就是从它取的 `readOnly`）
    scene: readOnly ? ({ ...sceneOf(selection), read_only: true } as unknown as EditorActions["scene"]) : sceneOf(selection),
    layers,
    currentLayer,
    layerAction,
  };
  const view = render(
    <Harness actions={actions}>
      <LayersDialog onClose={onClose} readOnly={readOnly} />
    </Harness>,
  );
  return { layerAction, onClose, unmount: view.unmount };
}

/** 某个图层的行（按行的 aria-label 找）。 */
const rowOf = (name: string) => screen.getByRole("listitem", { name });

describe("图层对话框", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("眼睛旁的「仅本视图」只发 view_only，不改文档级可见性", () => {
    const { layerAction } = renderDialog({
      layers: [layer({ active: true }), layer({ id: "a", name: "标注" })],
    });
    const button = within(rowOf("标注")).getByRole("button", { name: "仅本视图" });
    expect(button).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button);
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "a", view_only: true });
  });

  it("顶部按钮：新建发 add；删除发的是当前层，默认层是当前层时删不了（提示挂在外层）", () => {
    const first = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "新建图层" }));
    expect(first.layerAction).toHaveBeenLastCalledWith({ kind: "add" });
    const remove = screen.getByRole("button", { name: "删除图层" });
    expect(remove).toBeDisabled();
    expect(remove.parentElement).toHaveAttribute("title", "默认图层不能删除");
    first.unmount();

    // 当前层是「标注」：删的就是它
    const second = renderDialog({
      layers: [layer({ active: true }), layer({ id: "a", name: "标注", active: false })],
      currentLayer: "a",
    });
    fireEvent.click(screen.getByRole("button", { name: "删除图层" }));
    expect(second.layerAction).toHaveBeenLastCalledWith({ kind: "remove", id: "a" });
  });

  it("非空层先确认，默认保留，取消不发命令，转移只能到可见且未锁定的其他层", async () => {
    const { layerAction, onClose } = renderDialog({
      layers: [
        layer(),
        layer({ id: "a", name: "图纸", active: true, count: 3 }),
        layer({ id: "b", name: "标注" }),
        layer({ id: "locked", name: "锁定", locked: true }),
        layer({ id: "hidden", name: "隐藏", visible: false }),
      ],
      currentLayer: "a",
      selection: ["e1"],
    });
    for (const name of ["锁定", "隐藏"]) {
      expect(within(rowOf(name)).getByRole("button", { name: /移到图层/ })).toBeDisabled();
    }
    const remove = screen.getByRole("button", { name: "删除图层" });
    fireEvent.click(remove);
    expect(screen.getByRole("radio", { name: "将图形转移到其他图层" })).toBeChecked();
    expect(screen.getByRole("combobox")).toHaveValue("");
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["默认图层", "标注"]);
    fireEvent.keyDown(screen.getByRole("combobox"), { key: "Escape" });
    expect(layerAction).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(remove);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "b" } });
    fireEvent.click(screen.getByRole("button", { name: "转移并删层" }));
    expect(layerAction).toHaveBeenCalledWith({ kind: "remove", id: "a", destination: "b" });
    await waitFor(() => expect(screen.queryByRole("combobox")).toBeNull());
  });

  it("无可用目标不会代选删除，主动选择后带上数量，失败保留对话框并允许取消", async () => {
    const { layerAction } = renderDialog({
      layers: [layer({ locked: true }), layer({ id: "a", name: "草稿", count: 2, active: true })],
      currentLayer: "a",
    });
    layerAction.mockRejectedValueOnce(new Error("protected"));
    fireEvent.click(screen.getByRole("button", { name: "删除图层" }));
    expect(screen.getByRole("button", { name: "转移并删层" })).toBeDisabled();
    const radio = screen.getByRole("radio", { name: "同时删除图形" });
    expect(radio).not.toBeChecked();
    fireEvent.click(radio);
    const confirm = screen.getByRole("button", { name: "删除图层和 2 个图形" });
    fireEvent.click(confirm);
    expect(confirm).toBeDisabled();
    expect(layerAction).toHaveBeenCalledWith({ kind: "remove", id: "a", delete_count: 2 });
    expect(await screen.findByRole("alert")).toHaveTextContent("请检查图形和连接线保护");
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(layerAction).toHaveBeenCalledTimes(1);
  });

  it("行自上而下是从前到后：底稿盖住标注、标注盖住默认层；最上面的不能上移，贴着默认层的不能下移", () => {
    renderDialog({
      layers: [
        layer({ active: true }),
        layer({ id: "a", name: "标注" }),
        layer({ id: "b", name: "底稿" }),
      ],
    });
    expect(screen.getAllByRole("listitem").map((row) => row.getAttribute("aria-label"))).toEqual([
      "底稿",
      "标注",
      "默认图层",
    ]);
    expect(within(rowOf("底稿")).getByRole("button", { name: /上移/ })).toBeDisabled();
    expect(within(rowOf("标注")).getByRole("button", { name: /下移/ })).toBeDisabled();
  });

  it("每一行的开关都发对应的动作；移到这一层不给 ids（引擎取当前选择集）", () => {
    const { layerAction } = renderDialog({
      layers: [
        layer({ active: true }),
        layer({ id: "a", name: "标注" }),
        layer({ id: "b", name: "底稿", visible: false, locked: true }),
      ],
      selection: ["e1"],
    });
    // 眼睛：可见的藏起来、藏着的显示出来
    fireEvent.click(within(rowOf("标注")).getByRole("button", { name: "隐藏图层「标注」" }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "a", visible: false });
    fireEvent.click(within(rowOf("底稿")).getByRole("button", { name: "显示图层「底稿」" }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "b", visible: true });
    // 锁：没锁的锁上、锁着的解开
    fireEvent.click(within(rowOf("标注")).getByRole("button", { name: "锁定图层「标注」" }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "a", locked: true });
    fireEvent.click(within(rowOf("底稿")).getByRole("button", { name: "解锁图层「底稿」" }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "b", locked: false });
    // 点名字：设为当前层（默认层已经是当前层，点了不发）
    fireEvent.click(within(rowOf("标注")).getByRole("button", { name: "标注" }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "a", active: true });
    const calls = layerAction.mock.calls.length;
    fireEvent.click(within(rowOf("默认图层")).getByRole("button", { name: "默认图层" }));
    expect(layerAction.mock.calls.length).toBe(calls);
    // 移到这一层、上移、下移
    fireEvent.click(within(rowOf("标注")).getByRole("button", { name: /移到图层「标注」/ }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "move_elements", layer: "a" });
    fireEvent.click(within(rowOf("标注")).getByRole("button", { name: /上移/ }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "reorder", id: "a", order: "up" });
    fireEvent.click(within(rowOf("底稿")).getByRole("button", { name: /下移/ }));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "reorder", id: "b", order: "down" });
    // 底部报出当前层
    expect(screen.getByText("当前层：默认图层。新插入的元素进这一层")).toBeInTheDocument();
  });

  it("当前层高亮（aria-current + 底色）；藏在 / 锁着的层点名字只提示、不发请求", () => {
    const { layerAction } = renderDialog({
      layers: [
        layer({ active: true }),
        layer({ id: "a", name: "标注", active: false }),
        layer({ id: "b", name: "底稿", visible: false, locked: true }),
      ],
    });
    const active = within(rowOf("默认图层")).getByRole("button", { name: "默认图层" });
    expect(active).toHaveAttribute("aria-current", "true");
    expect(rowOf("默认图层")).toHaveClass("bg-accent");
    expect(within(rowOf("标注")).getByRole("button", { name: "标注" })).not.toHaveAttribute(
      "aria-current",
    );

    fireEvent.click(within(rowOf("底稿")).getByRole("button", { name: "底稿" }));
    expect(screen.getByRole("status")).toHaveTextContent("隐藏或锁定的图层不能设为当前层");
    expect(layerAction).not.toHaveBeenCalled();
  });

  it("默认层：删不掉（当前层是它时）、改不了名（双击不出输入框）、挪不动（上下移禁用带提示）", () => {
    renderDialog();
    fireEvent.doubleClick(within(rowOf("默认图层")).getByRole("button", { name: "默认图层" }));
    expect(screen.queryByRole("textbox", { name: "图层名称" })).not.toBeInTheDocument();
    for (const direction of [/上移/, /下移/]) {
      const move = within(rowOf("默认图层")).getByRole("button", { name: direction });
      expect(move).toBeDisabled();
      expect(move.parentElement).toHaveAttribute("title", "默认图层始终在最下面，不能挪动");
    }
  });

  it("改名：双击出输入框，回车提交、Esc 取消、清空保持原名；F2 也能开始改", () => {
    const { layerAction } = renderDialog({
      layers: [layer({ active: true }), layer({ id: "a", name: "标注" })],
    });
    const name = () => within(rowOf("标注")).getByRole("button", { name: "标注" });

    // Esc 取消：输入框没了，什么都没发
    fireEvent.doubleClick(name());
    const input = screen.getByRole("textbox", { name: "图层名称" });
    expect(input).toHaveValue("标注");
    fireEvent.keyDown(input, { key: "Escape" });
    expect(screen.queryByRole("textbox", { name: "图层名称" })).not.toBeInTheDocument();
    expect(layerAction).not.toHaveBeenCalled();

    // 清空提交：保持原名
    fireEvent.doubleClick(name());
    fireEvent.change(screen.getByRole("textbox", { name: "图层名称" }), {
      target: { value: "   " },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "图层名称" }), { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: "图层名称" })).not.toBeInTheDocument();
    expect(layerAction).not.toHaveBeenCalled();

    // F2 开始改名，改成「注解」回车提交
    fireEvent.keyDown(name(), { key: "F2" });
    fireEvent.change(screen.getByRole("textbox", { name: "图层名称" }), {
      target: { value: "注解" },
    });
    fireEvent.keyDown(screen.getByRole("textbox", { name: "图层名称" }), { key: "Enter" });
    expect(screen.queryByRole("textbox", { name: "图层名称" })).not.toBeInTheDocument();
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "rename", id: "a", name: "注解" });
  });

  it("双击改名不切层，未确认的输入法候选失焦不落库，下一次单击在画布按下前生效", () => {
    vi.useFakeTimers();
    try {
      const { layerAction, unmount } = renderDialog({
        layers: [layer({ active: true }), layer({ id: "a", name: "标注" })],
      });
      const name = () => within(rowOf("标注")).getByRole("button", { name: "标注" });
      fireEvent.click(name(), { detail: 1 });
      fireEvent.pointerDown(name());
      fireEvent.click(name(), { detail: 2 });
      fireEvent.doubleClick(name());
      const input = screen.getByRole("textbox", { name: "图层名称" });
      fireEvent.compositionStart(input);
      fireEvent.change(input, { target: { value: "zhu" } });
      fireEvent.blur(input);
      vi.advanceTimersByTime(1000);
      expect(layerAction).not.toHaveBeenCalled();

      fireEvent.click(name(), { detail: 1 });
      fireEvent.pointerDown(document.body);
      expect(layerAction).toHaveBeenCalledWith({ kind: "set", id: "a", active: true });
      fireEvent.click(name(), { detail: 1 });
      unmount();
      vi.advanceTimersByTime(1000);
      expect(layerAction).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("没选中元素时「移到这一层」禁用，提示挂在外层", () => {
    renderDialog({ layers: [layer({ active: true }), layer({ id: "a", name: "标注" })] });
    const move = within(rowOf("标注")).getByRole("button", { name: /移到图层「标注」/ });
    expect(move).toBeDisabled();
    expect(move.parentElement).toHaveAttribute("title", "先在画布上选中元素，再把它移到这一层");
  });

  it("只读查看：写操作全部禁用（新建 / 删除 / 显隐 / 锁定 / 当前层 / 排序 / 打印 / 移到这一层 / 改名），「仅本视图」照常", async () => {
    // 两层、选了元素、当前层是「标注」：可写时这些控件都是可点的
    const layers = [
      layer(),
      layer({ id: "a", name: "标注", active: true }),
      layer({ id: "b", name: "底稿" }),
    ];
    const writable = renderDialog({ layers, currentLayer: "a", selection: ["e1"] });
    for (const name of ["新建图层", "删除图层"]) expect(screen.getByRole("button", { name })).toBeEnabled();
    const moveOf = () => within(rowOf("底稿")).getByRole("button", { name: /移到图层「底稿」/ });
    expect(moveOf()).toBeEnabled();
    writable.unmount();

    const { layerAction } = renderDialog({ layers, currentLayer: "a", selection: ["e1"], readOnly: true });
    for (const name of ["新建图层", "删除图层"]) expect(screen.getByRole("button", { name })).toBeDisabled();
    expect(moveOf()).toBeDisabled();
    // 每一行：显隐、锁定、设为当前层、上移 / 下移、打印、名字都禁用
    for (const name of ["标注", "底稿", "默认图层"]) {
      const row = within(rowOf(name));
      for (const button of row.getAllByRole("button")) {
        if (button.getAttribute("aria-label") === "仅本视图") continue;
        expect(button, `${name}：${button.getAttribute("aria-label") ?? button.textContent}`).toBeDisabled();
      }
      expect(row.getByRole("button", { name: "仅本视图" })).toBeEnabled();
    }
    // 双击名字、F2 都不进改名
    fireEvent.doubleClick(within(rowOf("标注")).getByRole("button", { name: "标注" }));
    fireEvent.keyDown(within(rowOf("底稿")).getByRole("button", { name: "底稿" }), { key: "F2" });
    expect(screen.queryByRole("textbox", { name: "图层名称" })).not.toBeInTheDocument();

    // 「仅本视图」是会话状态：照常发
    fireEvent.click(within(rowOf("标注")).getByRole("button", { name: "仅本视图" }));
    await waitFor(() => expect(layerAction).toHaveBeenCalledTimes(1));
    expect(layerAction).toHaveBeenLastCalledWith({ kind: "set", id: "a", view_only: true });
  });

  it("引擎拒收时原因留在浮窗里，浮窗不关", async () => {
    const { layerAction, onClose } = renderDialog({
      layers: [layer({ active: true }), layer({ id: "a", name: "标注", active: true })],
    });
    layerAction.mockRejectedValueOnce(new Error("图层名称不能为空"));
    fireEvent.click(screen.getByRole("button", { name: "新建图层" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("图层名称不能为空");
    expect(screen.getByRole("dialog", { name: "图层" })).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("关闭按钮关掉浮窗", () => {
    const { onClose } = renderDialog();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("浮窗里的 Esc 关掉它（焦点落在哪个控件上都一样）", () => {
    const { onClose } = renderDialog();
    fireEvent.keyDown(
      within(rowOf("默认图层")).getByRole("button", { name: "隐藏图层「默认图层」" }),
      { key: "Escape" },
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
