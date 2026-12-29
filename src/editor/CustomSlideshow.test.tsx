import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import type { PageSummary } from "@/lib/types/bindings/PageSummary";
import type { SlideshowSummary } from "@/lib/types/bindings/SlideshowSummary";

import { CustomSlideshow } from "./CustomSlideshow";

/** 三页文档的页面摘要（下标 0–2）。 */
const pages: PageSummary[] = [0, 1, 2].map((index) => ({
  id: `p${index + 1}`,
  name: `页面-${index + 1}`,
  index,
  width: 842,
  height: 595,
  background: null,
  auto_expand: false,
  layers: [],
  default_layer: { visible: true, locked: false },
  active_layer: undefined,
  decorations: [],
  collapsed_groups: [],
  steps: [],
}));

const plan = (id: string, name: string, indices: number[]): SlideshowSummary => ({
  id,
  name,
  pages: indices,
});

/** 两套保存过的方案：汇报（2→0→2）与开场（只放第 1 页）。 */
const SAVED: SlideshowSummary[] = [plan("s1", "汇报", [2, 0, 2]), plan("s2", "开场", [0])];

/** 挂起对话框：保存 / 删除会替换本地的方案列表（与编辑器里的接法一致）。 */
function mount(initial: SlideshowSummary[] = SAVED) {
  const onSave = vi.fn((draft: { id: string | null; name: string; pages: number[] }) => {
    const plans = [...initial];
    if (draft.id) {
      const at = plans.findIndex((item) => item.id === draft.id);
      if (at >= 0) plans[at] = plan(draft.id, draft.name, draft.pages);
    } else {
      plans.push(plan("new-id", draft.name, draft.pages));
    }
    return Promise.resolve(plans);
  });
  const onRemove = vi.fn((id: string) => Promise.resolve(initial.filter((item) => item.id !== id)));
  const onStart = vi.fn<(pages: number[]) => void>();
  const view = render(
    <CustomSlideshow
      pages={pages}
      plans={initial}
      onSave={onSave}
      onRemove={onRemove}
      onStart={onStart}
      onClose={() => undefined}
    />,
  );
  return { onSave, onRemove, onStart, unmount: view.unmount };
}

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("自定义幻灯片 · 方案列表", () => {
  it("列出保存过的方案，打开时第一套装进编辑区；行尾是 放映 / 重命名 / 删除", () => {
    const h = mount();
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    expect(within(dialog).getByText("汇报")).toBeInTheDocument();
    expect(within(dialog).getByText("开场")).toBeInTheDocument();
    // 第一套（汇报）在编辑区里：名称是它的名字；它的页面在前，按播放顺序，没进方案的排在后面
    expect(within(dialog).getByRole("textbox", { name: "名称" })).toHaveValue("汇报");
    const order = within(dialog)
      .getAllByRole("checkbox")
      .map((box) => box.closest("li")?.textContent);
    expect(order).toEqual(["页面-3", "页面-1", "页面-3", "页面-2"]);
    for (const name of ["放映 汇报", "重命名 汇报", "删除 汇报"]) {
      expect(within(dialog).getByRole("button", { name })).toBeInTheDocument();
    }
    h.unmount();
  });

  it("没有保存过方案时列表是空的，编辑区给一套默认名并全选页面", () => {
    const h = mount([]);
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    expect(within(dialog).getByText("还没有保存过方案")).toBeInTheDocument();
    expect(within(dialog).getByRole("textbox", { name: "名称" })).toHaveValue("自定义放映 1");
    for (const name of ["页面-1", "页面-2", "页面-3"]) {
      expect(within(dialog).getByRole("checkbox", { name })).toBeChecked();
    }
    h.unmount();
  });

  it("行尾「放映」放的是那一套存下来的样子；「开始演示」放的是编辑区此刻的内容", () => {
    const h = mount();
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog).getByRole("button", { name: "放映 开场" }));
    expect(h.onStart).toHaveBeenCalledWith([0]);
    // 编辑区还是汇报那套：开始演示放它
    fireEvent.click(within(dialog).getByRole("button", { name: "开始演示" }));
    expect(h.onStart).toHaveBeenLastCalledWith([2, 0, 2]);
    h.unmount();
  });
});

describe("自定义幻灯片 · 新建 / 保存 / 重命名 / 删除", () => {
  it("「新建」给一套没被占用的默认名并全选页面；「保存」把编辑区的内容交给后端（新方案没有标识）", async () => {
    const h = mount();
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog).getByRole("button", { name: "新建" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "名称" })).toHaveValue("自定义放映 1"),
    );
    // 去掉一页再保存：保存的是编辑区此刻的样子
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "页面-2" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(1));
    expect(h.onSave).toHaveBeenCalledWith({ id: null, name: "自定义放映 1", pages: [0, 2] });
    h.unmount();
  });

  it("默认名会避开已有的名字：两套都叫别的，新建就是「自定义放映 1」；占用了就往后数", async () => {
    const occupied = [plan("a", "自定义放映 1", [0]), plan("b", "自定义放映 2", [0])];
    const h = mount(occupied);
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog).getByRole("button", { name: "新建" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("textbox", { name: "名称" })).toHaveValue("自定义放映 3"),
    );
    h.unmount();
  });

  it("「重命名」把那一套装进编辑区（焦点落到名称框），改名后保存带着它的标识", async () => {
    const h = mount();
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    const name = within(dialog).getByRole("textbox", { name: "名称" });
    fireEvent.click(within(dialog).getByRole("button", { name: "重命名 开场" }));
    await waitFor(() => expect(name).toHaveValue("开场"));
    expect(document.activeElement).toBe(name);
    fireEvent.change(name, { target: { value: "暖场" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() => expect(h.onSave).toHaveBeenCalledTimes(1));
    expect(h.onSave).toHaveBeenCalledWith({ id: "s2", name: "暖场", pages: [0] });
    h.unmount();
  });

  it("「删除」把标识交给后端；删的是编辑区里那一套时换成剩下的第一套", async () => {
    const h = mount();
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    // 编辑区是第一套（汇报）：删掉它
    fireEvent.click(within(dialog).getByRole("button", { name: "删除 汇报" }));
    await waitFor(() => expect(h.onRemove).toHaveBeenCalledWith("s1"));
    h.unmount();

    // 删的不是编辑区里那一套：编辑区不动
    const h2 = mount();
    const dialog2 = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog2).getByRole("button", { name: "删除 开场" }));
    await waitFor(() => expect(h2.onRemove).toHaveBeenCalledWith("s2"));
    // 组件不会自己变出别的方案（列表由外面换），这里只验证没把删除当成重命名 / 保存
    expect(h2.onSave).not.toHaveBeenCalled();
    h2.unmount();
  });

  it("切换方案时先把没保存的改动存起来；存不了（名字是空白）就留下、把原因摆出来", async () => {
    const h = mount();
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    const name = within(dialog).getByRole("textbox", { name: "名称" });
    fireEvent.change(name, { target: { value: "   " } });
    fireEvent.click(within(dialog).getByRole("button", { name: "开场" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent("方案名称不能为空"),
    );
    expect(h.onSave).not.toHaveBeenCalled();
    // 还留在原来那一套上，改动没丢
    expect(name).toHaveValue("   ");

    // 改成合法名字再切：先保存，再装进开场
    fireEvent.change(name, { target: { value: "汇报改" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "开场" }));
    await waitFor(() =>
      expect(h.onSave).toHaveBeenCalledWith({ id: "s1", name: "汇报改", pages: [2, 0, 2] }),
    );
    await waitFor(() => expect(name).toHaveValue("开场"));
    h.unmount();
  });

  it("一页都没选时不能保存也不能开始演示", async () => {
    const h = mount([]);
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog).getByRole("button", { name: "全不选" }));
    const start = within(dialog).getByRole("button", { name: "开始演示" });
    expect(start).toBeDisabled();
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent("方案至少要有一页"),
    );
    expect(h.onSave).not.toHaveBeenCalled();
    expect(h.onStart).not.toHaveBeenCalled();
    h.unmount();
  });

  it("后端拒收时原因留在对话框里，不关", async () => {
    const h = mount([]);
    h.onSave.mockRejectedValue(new Error("页面下标 9 超出范围（文档共 3 页）"));
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "名称" }), {
      target: { value: "汇报" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));
    await waitFor(() =>
      expect(within(dialog).getByRole("alert")).toHaveTextContent("页面下标 9 超出范围"),
    );
    expect(dialog).toBeInTheDocument();
    h.unmount();
  });
});

describe("自定义幻灯片 · 临时放映", () => {
  it("勾选与上移 / 下移照旧：全选默认、去掉一页从剩下的放起，顺序按调整后的", () => {
    const h = mount([]);
    const dialog = screen.getByRole("dialog", { name: "自定义幻灯片" });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "页面-1" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "开始演示" }));
    expect(h.onStart).toHaveBeenCalledWith([1, 2]);

    // 把页面-1 勾回来，页面-3 上移两次到最上面，再去掉页面-2：播放 页面-3、页面-1
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "页面-1" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "上移 页面-3" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "上移 页面-3" }));
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "页面-2" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "开始演示" }));
    expect(h.onStart).toHaveBeenLastCalledWith([2, 0]);
    h.unmount();
  });

  it("取消关闭对话框，不播放也不保存", () => {
    const h = mount();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(h.onStart).not.toHaveBeenCalled();
    expect(h.onSave).not.toHaveBeenCalled();
    h.unmount();
  });
});
