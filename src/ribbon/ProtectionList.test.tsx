import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { EditorActionsContext, type EditorActions } from "@/lib/editorActions";
import { protectionState, someProtection } from "@/lib/selectionCaps";
import type { Protection } from "@/lib/types/bindings/Protection";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

import { ArrangeGroup } from "./arrangeGroup";

/**
 * 「锁定」下拉里的保护清单：回显（勾 / 半选 / 空）、勾选调用 `set_protection`、连接线与文字
 * 专属项的出现条件、「取消所有保护」、无选区时整个下拉（连同清单）禁用。
 */

/** 一份开了若干项的保护清单。 */
const protection = (on: Partial<Protection>): Protection => ({
  width: false,
  height: false,
  aspect: false,
  x: false,
  y: false,
  rotation: false,
  start: false,
  end: false,
  ungroup: false,
  text: false,
  select: false,
  delete: false,
  connect: false,
  style: false,
  group_style: false,
  group_fill: false,
  theme: false,
  edge_pick: false,
  ...on,
});

/** 测试用的渲染项（字段与引擎下发的一致；`protection` 可缺省——旧场景数据就没有它）。 */
const item = (overrides: Partial<RenderItem>): RenderItem => ({
  id: "s1",
  kind: "shape",
  text_style: null,
  x: 100,
  y: 100,
  width: 120,
  height: 80,
  rotation: 0,
  flip_h: false,
  flip_v: false,
  path: "M0 0H120V80H0Z",
  marker_path: null,
  detail_path: null,
  fill: "#ffffff",
  fill_opacity: 1,
  text_box: { min_x: 0, min_y: 0, max_x: 120, max_y: 80 },
  gradient: null,
  stroke: "#191919",
  stroke_width: 1,
  stroke_opacity: 1,
  stroke_dasharray: null,
  dash: "solid",
  shadow: null,
  locked: false,
  group_id: null,
  shape: "rectangle",
  stencil: null,
  connector_kind: null,
  begin_arrow: null,
  end_arrow: null,
  text: [],
  raw_text: null,
  ends: [],
  ...overrides,
});
const shape = (overrides: Partial<RenderItem> = {}) => item(overrides);
const connector = (overrides: Partial<RenderItem> = {}) =>
  item({
    id: "c1",
    kind: "connector",
    path: "M0 0H100",
    fill: null,
    shape: null,
    connector_kind: "straight",
    begin_arrow: "none",
    end_arrow: "triangle",
    ...overrides,
  });

/** 只有选择集与渲染项的场景。 */
const sceneOf = (items: RenderItem[]): SceneDto =>
  ({
    doc: { id: "d1", title: "", page_count: 1, active_page: 0, can_undo: true, can_redo: false, dirty: false },
    page: { id: "p1", name: "", index: 0, width: 842, height: 595, background: null, auto_expand: false },
    items,
    selection: { ids: items.map((entry) => entry.id), geometry: null },
  }) as unknown as SceneDto;

/** 渲染排列组，动作是替身。 */
function setup(items: RenderItem[]) {
  const actions = { arrange: vi.fn() };
  const value = {
    scene: sceneOf(items),
    ...actions,
    keepRatio: false,
    symbols: [],
  } as unknown as EditorActions;
  const view = render(
    <EditorActionsContext.Provider value={value}>
      <ArrangeGroup />
    </EditorActionsContext.Provider>,
  );
  return { actions, unmount: view.unmount };
}

/** 打开「锁定」下拉（有选中时箭头可点），返回浮层；全部锁定时主区叫「解除锁定」。 */
function openList(items: RenderItem[], locked = items.every((item) => item.locked)) {
  const view = setup(items);
  fireEvent.click(
    screen.getByRole("button", { name: `${locked ? "解除锁定" : "锁定"}：更多选项` }),
  );
  return { ...view, list: screen.getByRole("menu", { name: locked ? "解除锁定" : "锁定" }) };
}

const checkbox = (name: string) => screen.getByRole("menuitemcheckbox", { name });

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("排列 · 保护清单", () => {
  it("按分组列出 15 项通用保护；勾选即调 set_protection（浮层不收，可以连续勾）", () => {
    const { actions, list } = openList([shape()]);
    const rows = within(list).getAllByRole("menuitemcheckbox");
    expect(rows.map((node) => node.getAttribute("aria-label"))).toEqual([
      "锁定宽度",
      "锁定高度",
      "锁定纵横比",
      "锁定水平位置",
      "锁定垂直位置",
      "锁定旋转",
      "阻止取消组合",
      "阻止选中",
      "阻止删除",
      "阻止边缘拾取",
      "阻止连接",
      "锁定样式",
      "锁定组合样式",
      "锁定组合填充",
      "锁定主题",
    ]);
    for (const row of rows) expect(row).toHaveAttribute("aria-checked", "false");

    fireEvent.click(checkbox("锁定宽度"));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "set_protection",
      aspect: "width",
      on: true,
    });
    // 浮层还开着：接着勾第二项
    fireEvent.click(checkbox("锁定纵横比"));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "set_protection",
      aspect: "aspect",
      on: true,
    });
    expect(screen.getByRole("menu", { name: "锁定" })).toBeInTheDocument();
  });

  it("回显当前选区的状态：勾、空、半选；半选再点是全开，全开再点是全关", () => {
    const { actions } = openList([
      shape({ protection: protection({ width: true, delete: true }) }),
      shape({ id: "s2", x: 300, protection: protection({ width: true }) }),
    ]);
    expect(checkbox("锁定宽度")).toHaveAttribute("aria-checked", "true");
    expect(checkbox("阻止删除")).toHaveAttribute("aria-checked", "mixed");
    expect(checkbox("锁定高度")).toHaveAttribute("aria-checked", "false");
    // 半选 → 全开；全开 → 全关
    fireEvent.click(checkbox("阻止删除"));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "set_protection",
      aspect: "delete",
      on: true,
    });
    fireEvent.click(checkbox("锁定宽度"));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "set_protection",
      aspect: "width",
      on: false,
    });
  });

  it("没带 protection 的旧场景数据按全不保护回显", () => {
    const plain = shape();
    expect(plain.protection).toBeUndefined();
    openList([plain]);
    expect(checkbox("锁定样式")).toHaveAttribute("aria-checked", "false");
  });

  it("选了连接线才出现「锁定起点 / 终点」；带了文字的元素才出现「阻止编辑文本」", () => {
    const only = openList([shape()]);
    expect(within(only.list).queryByRole("menuitemcheckbox", { name: "锁定起点" })).not.toBeInTheDocument();
    expect(within(only.list).queryByRole("menuitemcheckbox", { name: "阻止编辑文本" })).not.toBeInTheDocument();
    only.unmount();

    const withConnector = openList([
      shape({ raw_text: "开始" }),
      connector({ protection: protection({ start: true }) }),
    ]);
    // 起点只有连接线开着：对整个选区是半选；终点两项都没开
    expect(within(withConnector.list).getByRole("menuitemcheckbox", { name: "锁定起点" })).toHaveAttribute(
      "aria-checked",
      "mixed",
    );
    expect(within(withConnector.list).getByRole("menuitemcheckbox", { name: "锁定终点" })).toBeInTheDocument();
    expect(within(withConnector.list).getByRole("menuitemcheckbox", { name: "阻止编辑文本" })).toBeInTheDocument();
    fireEvent.click(within(withConnector.list).getByRole("menuitemcheckbox", { name: "锁定起点" }));
    expect(withConnector.actions.arrange).toHaveBeenLastCalledWith({
      kind: "set_protection",
      aspect: "start",
      on: true,
    });
    withConnector.unmount();
  });

  it("「取消所有保护」：有保护时可点并收起浮层，调 clear_protection；一项都没开时禁用", () => {
    const guarded = openList([shape({ protection: protection({ rotation: true }) })]);
    const clear = screen.getByRole("menuitem", { name: "取消所有保护" });
    expect(clear).toBeEnabled();
    fireEvent.click(clear);
    expect(guarded.actions.arrange).toHaveBeenLastCalledWith({ kind: "clear_protection" });
    expect(screen.queryByRole("menu", { name: "锁定" })).not.toBeInTheDocument();
    guarded.unmount();

    const clean = openList([shape()]);
    expect(screen.getByRole("menuitem", { name: "取消所有保护" })).toBeDisabled();
    clean.unmount();
  });

  it("没有选中元素时「锁定」整个置灰：下拉（连同保护清单）打不开", () => {
    const { actions } = setup([]);
    const arrow = screen.getByRole("button", { name: "锁定：更多选项" });
    expect(arrow).toBeDisabled();
    fireEvent.click(arrow);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(actions.arrange).not.toHaveBeenCalled();
  });

  it("全部选中元素都锁定时，保护清单照常可看可改", () => {
    const { actions } = openList([shape({ locked: true, protection: protection({ width: true }) })]);
    // 主区显示「解除锁定」，下拉照旧打得开
    expect(checkbox("锁定宽度")).toHaveAttribute("aria-checked", "true");
    fireEvent.click(checkbox("锁定高度"));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "set_protection",
      aspect: "height",
      on: true,
    });
  });
});

describe("protectionState / someProtection（纯函数）", () => {
  it("三态聚合与「有没有任何保护」", () => {
    const a = shape({ protection: protection({ width: true }) });
    const b = shape({ id: "s2", protection: protection({ height: true }) });
    const state = protectionState([a, b]);
    expect(state.width).toBe("mixed");
    expect(state.height).toBe("mixed");
    expect(state.delete).toBe(false);
    expect(state.style).toBe(false);
    // 单元素：开就是开
    expect(protectionState([a]).width).toBe(true);
    expect(protectionState([a]).height).toBe(false);
    // 空选区 / 旧数据：全空
    expect(protectionState([]).width).toBe(false);
    expect(protectionState([shape()]).width).toBe(false);
    expect(someProtection([a, b])).toBe(true);
    expect(someProtection([shape()])).toBe(false);
    expect(someProtection([])).toBe(false);
  });
});
