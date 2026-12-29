import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { EditorActionsContext, type EditorActions } from "@/lib/editorActions";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { changeLanguage } from "@/i18n";

import { testScene, makeActions as makeBaseActions } from "./testActions";

import { ClipboardGroup, ToolsGroup } from "./homeTools";
import {
  MediumButtonTrigger,
  RibbonMenu,
  RibbonMenuCheckItem,
  RibbonMenuIconItem,
  RibbonMenuRadioItem,
  RibbonMenuSearch,
  RibbonMenuSeparator,
  SplitTrigger,
} from "./RibbonMenu";

/** 一份全是空动作的编辑器契约；用例按需要覆盖其中几项（公共字段来自共享夹具，这里只补工具组用到的）。 */
function makeActions(overrides: Partial<EditorActions> = {}): EditorActions {
  return {
    ...makeBaseActions(),
    selectAll: vi.fn(),
    selectByKind: vi.fn(),
    openSelectByKind: vi.fn(),
    nestedPick: false,
    setNestedPick: vi.fn(),
    drawTool: "rectangle",
    setDrawTool: vi.fn(),
    connectorKind: "orthogonal",
    setConnectorKind: vi.fn(),
    repeatTool: false,
    setRepeatTool: vi.fn(),
    avoidObstacles: true,
    setAvoidObstacles: vi.fn(),
    setTextProps: vi.fn(),
    formatBrushLocked: false,
    lockFormatBrush: vi.fn(),
    openPasteSpecial: vi.fn(),
    pasteSpecial: vi.fn(),
    setSketchRecognize: vi.fn(),
    ...overrides,
  };
}

/** 场景替身：只带分组会读的字段（选择集与渲染项的种类、文字块属性、避障）。 */
function sceneOf(items: RenderItem[], ids: string[] = items.map((item) => item.id)) {
  return { selection: ids.length ? { ids } : null, items } as unknown as SceneDto;
}

/** 渲染项替身：种类 + 可选的文字块属性 / 避障。 */
function item(
  fields: Pick<RenderItem, "id" | "kind"> &
    Partial<Pick<RenderItem, "text" | "text_wrap" | "auto_fit" | "avoid">>,
): RenderItem {
  return { text: [], ...fields } as RenderItem;
}

const LINE = (id: string, avoid?: boolean) => item({ id, kind: "connector", avoid });

/** 渲染分组并返回这份动作替身。 */
function mount(node: ReactNode, overrides: Partial<EditorActions> = {}) {
  const actions = makeActions(overrides);
  render(<EditorActionsContext.Provider value={actions}>{node}</EditorActionsContext.Provider>);
  return actions;
}

/** 点分体按钮的箭头打开下拉，等浮层出来。 */
async function openMenu(name: string) {
  fireEvent.click(screen.getByRole("button", { name: `${name}更多选项` }));
  const menu = await screen.findByRole("menu", { name });
  expect(screen.getByRole("button", { name: `${name}更多选项` })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  return menu;
}

describe("功能区 · 工具分组", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("四个分体按钮：主体用当前工具，箭头点开下拉（箭头带「更多选项」名与 menu 角色）", async () => {
    const actions = mount(<ToolsGroup />);

    // 主体不带下拉语义，箭头才带；主体用 aria-pressed 表示「当前就是它」
    const select = screen.getByRole("button", { name: "选择" });
    expect(select).toHaveAttribute("aria-pressed", "true");
    expect(select).not.toHaveAttribute("aria-haspopup");
    const shapes = screen.getByRole("button", { name: "形状" });
    expect(shapes).toHaveAttribute("aria-pressed", "false");
    for (const name of ["选择", "形状", "文本", "连接线"]) {
      const arrow = screen.getByRole("button", { name: `${name}更多选项` });
      expect(arrow).toHaveAttribute("aria-haspopup", "menu");
      expect(arrow).toHaveAttribute("aria-expanded", "false");
    }

    fireEvent.click(shapes);
    expect(actions.setDrawTool).toHaveBeenCalledWith("rectangle");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "文本" }));
    expect(actions.setTool).toHaveBeenLastCalledWith("text");
    fireEvent.click(screen.getByRole("button", { name: "连接线" }));
    expect(actions.setConnectorKind).toHaveBeenCalledWith("orthogonal");
    fireEvent.click(select);
    expect(actions.setTool).toHaveBeenLastCalledWith("select");
  });

  it("选择▾：选择 / 套索 / 按种类选择 / 更多选择", async () => {
    const actions = mount(<ToolsGroup />);

    let menu = await openMenu("选择");
    const current = within(menu).getByRole("menuitem", { name: "选择" });
    expect(current).toHaveAttribute("aria-current", "true");
    fireEvent.click(current);
    expect(actions.setTool).toHaveBeenCalledWith("select");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    menu = await openMenu("选择");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual([
      "选择",
      "套索选择",
      "油漆桶",
      "橡皮擦",
      "选中全部",
      "选择所有连接线",
      "选择所有形状",
      "选择所有文本框",
      "更多选择",
    ]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "套索选择" }));
    expect(actions.setTool).toHaveBeenCalledWith("lasso");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    menu = await openMenu("选择");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "油漆桶" }));
    expect(actions.setTool).toHaveBeenCalledWith("bucket");
    menu = await openMenu("选择");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "橡皮擦" }));
    expect(actions.setTool).toHaveBeenCalledWith("eraser");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    menu = await openMenu("选择");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "选中全部" }));
    expect(actions.selectAll).toHaveBeenCalledTimes(1);

    menu = await openMenu("选择");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "更多选择" }));
    expect(actions.openSelectByKind).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("套索选择激活时，主体点击退出套索", async () => {
    const actions = mount(<ToolsGroup />, { tool: "lasso" });
    const menu = await openMenu("选择");
    expect(within(menu).getByRole("menuitem", { name: "套索选择" })).toHaveAttribute(
      "aria-current",
      "true",
    );
    fireEvent.click(screen.getByRole("button", { name: "选择" }));
    expect(menu).not.toBeInTheDocument();
    expect(actions.setTool).toHaveBeenCalledWith("select");
  });

  it("形状▾：矩形 / 椭圆 / 线条是绘图工具，主体图标跟着换", async () => {
    const actions = mount(<ToolsGroup />);
    // 默认画矩形：主体画的是矩形
    expect(screen.getByRole("button", { name: "形状" }).querySelector("svg rect")).not.toBeNull();

    let menu = await openMenu("形状");
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((entry) => entry.textContent);
    expect(names).toEqual(["矩形工具", "椭圆工具", "线条工具", "贝塞尔曲线工具"]);
    // 不是当前工具：不标
    expect(within(menu).getByRole("menuitem", { name: "矩形工具" })).not.toHaveAttribute(
      "aria-current",
    );
    fireEvent.click(within(menu).getByRole("menuitem", { name: "椭圆工具" }));
    expect(actions.setDrawTool).toHaveBeenCalledWith("ellipse");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 线条工具：用两头没有箭头的直线承载，主体图标换成一条线
    menu = await openMenu("形状");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "线条工具" }));
    expect(actions.setDrawTool).toHaveBeenLastCalledWith("line");

    // 换成线条工具后：主体图标是一条带端点的线
    cleanup();
    mount(<ToolsGroup />, { tool: "draw", drawTool: "line" });
    const lineMain = screen.getByRole("button", { name: "形状" });
    expect(lineMain).toHaveAttribute("aria-pressed", "true");
    expect(lineMain.querySelector("svg path")).not.toBeNull();
    expect(lineMain.querySelector("svg rect")).toBeNull();
  });

  it("形状▾：「手绘识别」勾选框只在铅笔工具时出现，切换识别开关", async () => {
    mount(<ToolsGroup />);
    let menu = await openMenu("形状");
    expect(within(menu).queryByRole("menuitemcheckbox", { name: "手绘识别" })).toBeNull();
    cleanup();
    const actions = mount(<ToolsGroup />, { drawTool: "pencil" });
    menu = await openMenu("形状");
    const sketch = within(menu).getByRole("menuitemcheckbox", { name: "手绘识别" });
    expect(sketch).toHaveAttribute("aria-checked", "false");
    fireEvent.click(sketch);
    expect(actions.setSketchRecognize).toHaveBeenCalledWith(true);
  });

  it("形状▾：当前就是某个绘图工具时，主体高亮、下拉里标出它", async () => {
    mount(<ToolsGroup />, { tool: "draw", drawTool: "ellipse" });
    expect(screen.getByRole("button", { name: "形状" })).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "形状" }).querySelector("svg ellipse"),
    ).not.toBeNull();

    const menu = await openMenu("形状");
    expect(within(menu).getByRole("menuitem", { name: "椭圆工具" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("形状▾：贝塞尔项切到曲线绘制并收起", async () => {
    const actions = mount(<ToolsGroup />);
    const menu = await openMenu("形状");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "贝塞尔曲线工具" }));
    expect(actions.setDrawTool).toHaveBeenCalledWith("bezier");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("形状▾：☐ 重复当前工具——开着时打勾", async () => {
    const actions = mount(<ToolsGroup />);
    const menu = await openMenu("形状");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "重复当前工具" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "重复当前工具" }));
    expect(actions.setRepeatTool).toHaveBeenCalledWith(true);

    cleanup();
    mount(<ToolsGroup />, { repeatTool: true });
    const again = await openMenu("形状");
    expect(within(again).getByRole("menuitemcheckbox", { name: "重复当前工具" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(screen.getByRole("menu", { name: "形状" })).toBeInTheDocument();
  });

  it("文本▾：不自动调整 / 根据文字调整（二选一）/ ☑ 自动换行，反映文字目标的现状", async () => {
    const textBox = item({
      id: "t1",
      kind: "text",
      text: [
        {
          content: "你好",
          x: 0,
          y: 0,
          width: 10,
          height: 12,
          baseline_shift: 0,
          highlight: null,
          style: null,
        } as unknown as RenderItem["text"][number],
      ],
      text_wrap: false,
      auto_fit: "resize_shape",
    });
    const actions = mount(<ToolsGroup />, { scene: sceneOf([textBox]) });

    let menu = await openMenu("文本");
    expect(
      within(menu).getByRole("menuitemradio", { name: "不自动调整文本框大小" }),
    ).toHaveAttribute("aria-checked", "false");
    expect(
      within(menu).getByRole("menuitemradio", { name: "根据文字调整文本框大小" }),
    ).toHaveAttribute("aria-checked", "true");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "自动换行" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "自动换行" }));
    expect(actions.setTextProps).toHaveBeenLastCalledWith({ wrap: true });

    menu = await openMenu("文本");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "不自动调整文本框大小" }));
    expect(actions.setTextProps).toHaveBeenLastCalledWith({ auto_fit: "none" });

    menu = await openMenu("文本");
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "根据文字调整文本框大小" }));
    expect(actions.setTextProps).toHaveBeenLastCalledWith({ auto_fit: "resize_shape" });
  });

  it("文本▾：混选时自适应没有统一值，换行呈半选并能统一打开", async () => {
    const actions = mount(<ToolsGroup />, {
      scene: sceneOf([
        item({ id: "a", kind: "text", auto_fit: "resize_shape", text_wrap: true }),
        item({ id: "b", kind: "shape", auto_fit: "none", text_wrap: false }),
        LINE("connector"),
      ]),
    });
    const menu = await openMenu("文本");
    const wrap = within(menu).getByRole("menuitemcheckbox", { name: "自动换行" });
    expect(wrap).toHaveAttribute("aria-checked", "mixed");
    for (const radio of within(menu).getAllByRole("menuitemradio")) {
      expect(radio).toHaveAttribute("aria-checked", "false");
    }
    fireEvent.click(wrap);
    expect(actions.setTextProps).toHaveBeenCalledWith({ wrap: true });
  });

  it("文本▾：空选区设置新文本框，有选区但无文字目标时禁用", async () => {
    mount(<ToolsGroup />);
    let menu = await openMenu("文本");
    for (const [role, name] of [
      ["menuitemradio", "不自动调整文本框大小"],
      ["menuitemradio", "根据文字调整文本框大小"],
      ["menuitemcheckbox", "自动换行"],
    ] as const) {
      expect(within(menu).getByRole(role, { name })).not.toHaveAttribute("aria-disabled");
    }

    cleanup();
    // 只选了一条没有标注的连接线：同样不可用
    const readOnly = mount(<ToolsGroup />, { scene: sceneOf([LINE("c1")]) });
    menu = await openMenu("文本");
    const first = within(menu).getAllByRole("menuitemradio")[0];
    expect(first).toHaveFocus();
    fireEvent.click(first);
    expect(readOnly.setTextProps).not.toHaveBeenCalled();
    expect(within(menu).getByRole("menuitemcheckbox", { name: "自动换行" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    fireEvent.keyDown(first, { key: "Escape" });
    expect(screen.getByRole("button", { name: "文本更多选项" })).toHaveFocus();
  });

  it("文本▾：选中的图形还没有文字时也可用（属性先记下，之后输入的文字用它）", async () => {
    const actions = mount(<ToolsGroup />, { scene: sceneOf([item({ id: "s1", kind: "shape" })]) });
    const menu = await openMenu("文本");
    const wrap = within(menu).getByRole("menuitemcheckbox", { name: "自动换行" });
    expect(wrap).not.toHaveAttribute("aria-disabled");
    // 没写过的属性按默认值显示：自动换行开着
    expect(wrap).toHaveAttribute("aria-checked", "true");
    fireEvent.click(wrap);
    expect(actions.setTextProps).toHaveBeenCalledWith({ wrap: false });
  });

  it("连接线▾：直角连接线 / 曲线 / 直线，自由曲线是开关、连接点工具是工具切换", async () => {
    const actions = mount(<ToolsGroup />);
    expect(screen.getByRole("button", { name: "连接线" }).querySelector("svg path")).not.toBeNull();

    let menu = await openMenu("连接线");
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((entry) => entry.textContent);
    expect(names).toEqual([
      "连接线",
      "曲线连接线",
      "直线连接线",
      "自由曲线连接线",
      "连接点工具",
      "设置连接点",
    ]);
    expect(within(menu).getByRole("menuitem", { name: "设置连接点" })).toHaveAttribute(
      "aria-disabled",
      "true",
    );
    // 自由曲线：当前关着，点一下打开（同一份开关状态）
    fireEvent.click(within(menu).getByRole("menuitem", { name: "自由曲线连接线" }));
    expect(actions.setFreehandConnector).toHaveBeenCalledWith(true);
    // 连接点工具：点一下切到该工具
    menu = await openMenu("连接线");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "连接点工具" }));
    expect(actions.setTool).toHaveBeenCalledWith("ports");

    menu = await openMenu("连接线");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "曲线连接线" }));
    expect(actions.setConnectorKind).toHaveBeenCalledWith("curved");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    menu = await openMenu("连接线");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "直线连接线" }));
    expect(actions.setConnectorKind).toHaveBeenLastCalledWith("straight");

    menu = await openMenu("连接线");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "连接线" }));
    expect(actions.setConnectorKind).toHaveBeenLastCalledWith("orthogonal");
  });

  it("退出手绘后不把上次线型标成活动工具，点击主体仍可继续手绘", async () => {
    const actions = mount(<ToolsGroup />, { tool: "select", freehandConnector: true });
    const menu = await openMenu("连接线");
    expect(menu.querySelectorAll('[aria-current="true"]')).toHaveLength(0);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "连接线" }));
    expect(actions.setTool).toHaveBeenCalledWith("connector");
  });

  it("连接点工具开启时，只高亮连接点，保留上次手绘模式", async () => {
    const actions = mount(<ToolsGroup />, { tool: "ports", freehandConnector: true });
    const menu = await openMenu("连接线");
    expect(menu.querySelectorAll('[aria-current="true"]')).toHaveLength(1);
    expect(within(menu).getByRole("menuitem", { name: "连接点工具" })).toHaveFocus();
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    fireEvent.click(screen.getByRole("button", { name: "连接线" }));
    expect(actions.setTool).toHaveBeenCalledWith("connector");
  });

  it("连接线▾：当前线型在主体图标与下拉里标出", async () => {
    mount(<ToolsGroup />, { tool: "connector", connectorKind: "curved" });
    const main = screen.getByRole("button", { name: "连接线" });
    expect(main).toHaveAttribute("aria-pressed", "true");
    // 曲线图标包含两段平滑相接的贝塞尔曲线和两个实心端点
    expect(main.querySelector("svg path")?.getAttribute("d")).toMatch(/C.+S/);
    expect(main.querySelectorAll("svg circle")).toHaveLength(2);

    const menu = await openMenu("连接线");
    expect(within(menu).getByRole("menuitem", { name: "曲线连接线" })).toHaveAttribute(
      "aria-current",
      "true",
    );
  });

  it("连接线▾：☐ 重复当前工具 与 ☑ 自动避障（新线默认值）", async () => {
    const actions = mount(<ToolsGroup />);
    let menu = await openMenu("连接线");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "重复当前工具" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "重复当前工具" }));
    expect(actions.setRepeatTool).toHaveBeenCalledWith(true);

    menu = await openMenu("连接线");
    const avoid = within(menu).getByRole("menuitemcheckbox", { name: "自动避障" });
    expect(avoid).toHaveAttribute("aria-checked", "true");
    fireEvent.click(avoid);
    // 没选中连接线：只是改新线的默认值，不发样式请求
    expect(actions.setAvoidObstacles).toHaveBeenCalledWith(false);
    expect(actions.setStyle).not.toHaveBeenCalled();
  });

  it("自动避障只读时保留当前值，混选时按可改的连接线回显", async () => {
    const locked = { ...LINE("c1", true), locked: true };
    const actions = mount(<ToolsGroup />, { scene: sceneOf([locked]) });
    const avoid = async () =>
      within(await openMenu("连接线")).getByRole("menuitemcheckbox", { name: "自动避障" });
    const control = await avoid();
    expect(control).toHaveAttribute("aria-checked", "true");
    expect(control).toHaveAttribute("aria-disabled", "true");
    fireEvent.click(control);
    expect(actions.setAvoidObstacles).not.toHaveBeenCalled();
    expect(actions.setStyle).not.toHaveBeenCalled();
    cleanup();
    mount(<ToolsGroup />, { scene: sceneOf([locked, LINE("c2", false)]) });
    const active = await avoid();
    expect(active).not.toHaveAttribute("aria-disabled", "true");
    expect(active).toHaveAttribute("aria-checked", "false");
  });

  it("连接线▾：选中的全是连接线时，自动避障反映那几条的现状，改的是它们", async () => {
    const actions = mount(<ToolsGroup />, {
      scene: sceneOf([LINE("c1", true), LINE("c2", false)]),
    });

    let menu = await openMenu("连接线");
    // 两条一条避、一条不避，显示半选
    expect(within(menu).getByRole("menuitemcheckbox", { name: "自动避障" })).toHaveAttribute(
      "aria-checked",
      "mixed",
    );
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "自动避障" }));
    expect(actions.setAvoidObstacles).toHaveBeenCalledWith(true);
    // 样式请求只带 avoid，其余样式字段都是「不改」
    expect(actions.setStyle).toHaveBeenCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
      avoid: true,
    });

    cleanup();
    // 选中的不全是连接线：回到「新线默认值」的开关，不发样式请求
    const mixed = mount(<ToolsGroup />, {
      scene: sceneOf([LINE("c1", false), item({ id: "s1", kind: "shape" })]),
      avoidObstacles: false,
    });
    menu = await openMenu("连接线");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "自动避障" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(menu).getByRole("menuitemcheckbox", { name: "自动避障" }));
    expect(mixed.setAvoidObstacles).toHaveBeenCalledWith(true);
    expect(mixed.setStyle).not.toHaveBeenCalled();
  });
});

describe("功能区 · 剪贴板分组", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("四宫格：左上剪切、右上格式刷、左下复制、右下粘贴（分体）；组名「剪贴板」", async () => {
    mount(<ClipboardGroup />);
    expect(screen.getByText("剪贴板")).toBeInTheDocument();

    const cells = [
      ...(screen.getByText("剪贴板").parentElement?.querySelector(".grid")?.children ?? []),
    ];
    expect(cells).toHaveLength(4);
    expect(cells[0]).toHaveAttribute("aria-label", "剪切");
    expect(cells[1]).toHaveAttribute("aria-label", "复制");
    expect(cells[2]).toHaveAttribute("aria-label", "格式刷");
    expect(cells[3]?.querySelector('[aria-label="粘贴"]')).not.toBeNull();
  });

  it("粘贴：主体直接粘；箭头点开「粘贴 / 选择性粘贴…」", async () => {
    const actions = mount(<ClipboardGroup />, {
      scene: testScene({ doc: { ...testScene().doc, can_paste: true } }),
    });

    const main = screen.getByRole("button", { name: "粘贴" });
    expect(main).not.toHaveAttribute("aria-haspopup");
    fireEvent.click(main);
    expect(actions.clipboard).toHaveBeenCalledWith("paste");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    const menu = await openMenu("粘贴");
    const names = within(menu)
      .getAllByRole("menuitem")
      .map((entry) => entry.textContent);
    expect(names).toEqual(["粘贴", "选择性粘贴…"]);
    fireEvent.click(within(menu).getByRole("menuitem", { name: "粘贴" }));
    expect(actions.clipboard).toHaveBeenLastCalledWith("paste");

    const again = await openMenu("粘贴");
    fireEvent.click(within(again).getByRole("menuitem", { name: "选择性粘贴…" }));
    expect(actions.openPasteSpecial).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("剪切 / 复制：没选中元素时不可用，选中后走剪贴板命令", () => {
    mount(<ClipboardGroup />);
    expect(screen.getByRole("button", { name: "剪切" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "复制" })).toBeDisabled();

    cleanup();
    const withSelection = mount(<ClipboardGroup />, {
      scene: sceneOf([item({ id: "s1", kind: "shape" })]),
    });
    fireEvent.click(screen.getByRole("button", { name: "剪切" }));
    expect(withSelection.clipboard).toHaveBeenLastCalledWith("cut");
    fireEvent.click(screen.getByRole("button", { name: "复制" }));
    expect(withSelection.clipboard).toHaveBeenLastCalledWith("copy");
  });

  it("格式刷：点一下吸取样式（高亮），进行中再点一下解除", () => {
    const actions = mount(<ClipboardGroup />, {
      scene: sceneOf([item({ id: "s1", kind: "shape" })]),
    });
    const brush = screen.getByRole("button", { name: "格式刷" });
    expect(brush).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(brush);
    expect(actions.armFormatBrush).toHaveBeenCalledTimes(1);
    expect(actions.cancelFormatBrush).not.toHaveBeenCalled();

    cleanup();
    const brushing = mount(<ClipboardGroup />, {
      scene: sceneOf([item({ id: "s1", kind: "shape" })]),
      formatBrush: "s1",
    });
    const armed = screen.getByRole("button", { name: "格式刷" });
    expect(armed).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(armed);
    expect(brushing.cancelFormatBrush).toHaveBeenCalledTimes(1);
    expect(brushing.armFormatBrush).not.toHaveBeenCalled();
  });

  it("格式刷：没选中元素时不可用；双击 = 锁定", () => {
    mount(<ClipboardGroup />);
    expect(screen.getByRole("button", { name: "格式刷" })).toBeDisabled();

    cleanup();
    const actions = mount(<ClipboardGroup />, {
      scene: sceneOf([item({ id: "s1", kind: "shape" })]),
    });
    fireEvent.doubleClick(screen.getByRole("button", { name: "格式刷" }));
    expect(actions.lockFormatBrush).toHaveBeenCalledTimes(1);

    // 锁定了但还没选到源元素：按钮保持高亮、可点，点了解除
    cleanup();
    const locked = mount(<ClipboardGroup />, { formatBrushLocked: true });
    const button = screen.getByRole("button", { name: "格式刷" });
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button);
    expect(locked.cancelFormatBrush).toHaveBeenCalledTimes(1);
  });
});

describe("功能区下拉的基础件", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
  });

  it("分隔线、带图标项、复选项、单选项：角色与状态", async () => {
    const onPick = vi.fn();
    render(
      <RibbonMenu
        label="示例"
        items={[{ label: "打开", onPick }]}
        trigger={SplitTrigger}
        triggerProps={{ onMain: () => undefined, arrowLabel: "示例更多选项" }}
      >
        <RibbonMenuSeparator />
        <RibbonMenuIconItem label="矩形" active iconNode={<span>□</span>} onPick={onPick} />
        <RibbonMenuIconItem label="钢笔" disabled onPick={onPick} />
        <RibbonMenuSeparator />
        <RibbonMenuCheckItem label="重复" checked icon="check" onPick={onPick} />
        <RibbonMenuRadioItem label="曲线" checked onPick={onPick} />
        <RibbonMenuRadioItem label="直线" checked={false} onPick={onPick} />
      </RibbonMenu>,
    );
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "示例更多选项" }));
    const menu = await screen.findByRole("menu", { name: "示例" });
    expect(within(menu).getAllByRole("separator")).toHaveLength(2);

    // 自绘的图形内容也读进名字里
    const rect = within(menu).getByRole("menuitem", { name: "□矩形" });
    expect(rect).toHaveAttribute("aria-current", "true");
    expect(rect).toHaveTextContent("□");
    const pen = within(menu).getByRole("menuitem", { name: "钢笔" });
    expect(pen).toHaveAttribute("aria-disabled", "true");
    expect(pen).toHaveAttribute("title", "钢笔");
    expect(within(menu).getByRole("menuitemcheckbox", { name: "重复" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(menu).getByRole("menuitemradio", { name: "曲线" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(menu).getByRole("menuitemradio", { name: "直线" })).toHaveAttribute(
      "aria-checked",
      "false",
    );

    // 选中即执行并收起；不可用的点了没反应、菜单不收
    fireEvent.click(pen);
    expect(onPick).not.toHaveBeenCalled();
    fireEvent.click(within(menu).getByRole("menuitemradio", { name: "曲线" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("键盘：上下方向键在各项之间循环挪焦点（跳过不可用的），Esc 收起", async () => {
    const onPick = vi.fn();
    render(
      <RibbonMenu
        label="键盘"
        trigger={SplitTrigger}
        triggerProps={{ onMain: () => undefined, arrowLabel: "键盘更多选项" }}
      >
        <RibbonMenuIconItem label="甲" onPick={onPick} />
        <RibbonMenuCheckItem label="乙" checked onPick={onPick} />
        <RibbonMenuIconItem label="丙" disabled onPick={onPick} />
        <RibbonMenuRadioItem label="丁" checked={false} onPick={onPick} />
      </RibbonMenu>,
    );
    fireEvent.click(screen.getByRole("button", { name: "键盘更多选项" }));
    const menu = await screen.findByRole("menu", { name: "键盘" });

    const [first, second, , fourth] = [...menu.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
    if (!first || !second || !fourth) throw new Error("菜单项没有渲染出来");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(document.activeElement).toBe(second);
    // 复选项、单选项都在同一串里；不可用的跳过
    fireEvent.keyDown(second, { key: "ArrowDown" });
    expect(document.activeElement).toBe(fourth);
    // 到头循环（与样式 / 排列下拉的浮层同一套键盘行为）
    fireEvent.keyDown(fourth, { key: "ArrowDown" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowUp" });
    expect(document.activeElement).toBe(fourth);
    fireEvent.keyDown(fourth, { key: "ArrowUp" });
    expect(document.activeElement).toBe(second);

    fireEvent.keyDown(second, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(onPick).not.toHaveBeenCalled();
  });

  it("搜索框：打开即聚焦，输入交给浮层；回车选中第一项，方向键下把焦点交给第一项", async () => {
    const onPick = vi.fn();
    const onChange = vi.fn();
    render(
      <RibbonMenu
        label="符号"
        trigger={SplitTrigger}
        triggerProps={{ onMain: () => undefined, arrowLabel: "符号更多选项" }}
      >
        <RibbonMenuSearch value="" onChange={onChange} label="搜索" placeholder="输入以筛选" />
        <RibbonMenuIconItem label="第一个" onPick={onPick} />
      </RibbonMenu>,
    );
    expect(screen.queryByRole("searchbox")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "符号更多选项" }));

    const search = await screen.findByRole("searchbox", { name: "搜索" });
    expect(search).toHaveAttribute("placeholder", "输入以筛选");
    expect(document.activeElement).toBe(search);
    fireEvent.change(search, { target: { value: "矩" } });
    expect(onChange).toHaveBeenCalledWith("矩");

    fireEvent.keyDown(search, { key: "ArrowDown" });
    const first = screen.getByRole("menuitem", { name: "第一个" });
    expect(document.activeElement).toBe(first);

    search.focus();
    fireEvent.keyDown(search, { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("分体按钮三档：主体 aria-pressed、不带下拉语义；箭头 aria-haspopup / aria-expanded；small 只画图标", () => {
    const onMain = vi.fn();
    const toggle = vi.fn();
    const { container, rerender } = render(
      <SplitTrigger
        label="粘贴"
        icon="paste"
        open={false}
        toggle={toggle}
        onMain={onMain}
        active
        arrowLabel="粘贴更多选项"
      />,
    );
    const [main, arrow] = [...container.querySelectorAll("button")] as [
      HTMLButtonElement,
      HTMLButtonElement,
    ];
    expect(main).toHaveAccessibleName("粘贴");
    expect(main).toHaveAttribute("aria-pressed", "true");
    expect(main).not.toHaveAttribute("aria-haspopup");
    expect(main).toHaveTextContent("粘贴");
    expect(arrow).toHaveAccessibleName("粘贴更多选项");
    expect(arrow).toHaveAttribute("aria-haspopup", "menu");
    expect(arrow).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(main);
    fireEvent.click(arrow);
    expect(onMain).toHaveBeenCalledTimes(1);
    expect(toggle).toHaveBeenCalledTimes(1);

    rerender(
      <SplitTrigger
        label="粘贴"
        icon="paste"
        open
        toggle={toggle}
        onMain={onMain}
        size="large"
        iconNode={<svg data-testid="glyph" viewBox="0 0 24 24" />}
      />,
    );
    const [largeMain, largeArrow] = [...container.querySelectorAll("button")] as [
      HTMLButtonElement,
      HTMLButtonElement,
    ];
    expect(largeMain).toHaveTextContent("粘贴");
    expect(largeMain.querySelector('[data-testid="glyph"]')).not.toBeNull();
    expect(largeMain).toHaveAttribute("aria-label", "粘贴");
    expect(largeArrow).toHaveAttribute("aria-expanded", "true");
    expect(largeArrow).toHaveAttribute("aria-label", "粘贴");

    rerender(
      <SplitTrigger
        label="粘贴"
        icon="paste"
        open={false}
        toggle={toggle}
        onMain={onMain}
        size="small"
        disabled
      />,
    );
    const [smallMain] = [...container.querySelectorAll("button")] as [HTMLButtonElement];
    expect(smallMain).toHaveTextContent("");
    expect(smallMain).toBeDisabled();
  });

  it("整块下拉的触发器（点整颗按钮展开）：仍可直接当 RibbonMenu 的 trigger", async () => {
    const onPick = vi.fn();
    render(
      <RibbonMenu
        label="形状"
        icon="shapes"
        trigger={MediumButtonTrigger}
        items={[{ label: "圆柱", onPick }]}
      />,
    );
    const trigger = screen.getByRole("button", { name: "形状" });
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.click(trigger);
    const menu = await screen.findByRole("menu", { name: "形状" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: "圆柱" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});
