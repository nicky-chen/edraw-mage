import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import documentColors from "@/lib/documentColors.json";
import type { TextStyle } from "@/lib/types/bindings/TextStyle";
import { type EditorActions, EditorActionsContext, mergeTextPreset, textPresetPreview, textStylePatch } from "@/lib/editorActions";

import { makeActions } from "./testActions";
import { clearRecentColors } from "@/lib/recentColors";
import { clearRecentFonts, pushRecentFont } from "@/lib/recentFonts";

import { Ribbon } from "./Ribbon";
import { FontSizeCombo } from "./fontGroup";

/** 新文字的默认样式（与引擎的 `TextStyle::default()` 一致）。 */
const TEXT_DEFAULTS: TextStyle = {
  font_family: "Microsoft YaHei",
  font_size: 10,
  color: "#191919",
  bold: false,
  italic: false,
  underline: false,
  align: "center",
  v_align: "middle",
  line_height: 1,
  list: "none",
  script: "none",
  highlight: null,
  strike: false,
  list_format: null,
};

/** 一个 120×80 的矩形渲染项；`overrides` 覆盖任意字段。 */
function itemOf(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "e1",
    kind: "shape",
    x: 100,
    y: 100,
    width: 120,
    height: 80,
    rotation: 0,
    flip_h: false,
    flip_v: false,
    path: "M0 0 H120 V80 H0 Z",
    marker_path: null,
    fill: "#ffffff",
    stroke: "#191919",
    stroke_width: 1,
    stroke_dasharray: null,
    dash: "solid",
    shadow: null,
    detail_path: null,
    shape: "rectangle",
    connector_kind: null,
    begin_arrow: null,
    end_arrow: null,
    text: [],
    text_style: null,
    raw_text: null,
    ends: [],
    ...overrides,
  };
}

/** 一页场景：`ids` 是选中的元素；空数组表示没有选中。 */
function sceneOf(items: Array<Record<string, unknown>>, ids: string[] = ["e1"]) {
  return {
    doc: { id: "d1", title: "未命名文档", page_count: 1, active_page: 0, can_undo: false, can_redo: false, dirty: false },
    page: { id: "p1", name: "页面-1", index: 0, width: 842, height: 595, background: null, auto_expand: false },
    items,
    selection: ids.length ? { ids, geometry: {}, resizable: true } : null,
    marquee: null,
    guides: [],
    pages: [],
    glue_points: [],
    waypoints: [],
    text_defaults: TEXT_DEFAULTS,
    content_bounds: null,
  };
}

/** 渲染「开始」选项卡；所有命令都回同一份场景，`setTextStyle` 记录发出的补丁。 */
function renderHome(scene: unknown, actions: Record<string, unknown> = {}) {
  const setTextStyle = vi.fn();
  // 「开始」选项卡里样式 / 排列两组也要一份完整的动作上下文：从共用的替身起手，只改这条用例关心的
  const value = {
    ...makeActions(),
    scene,
    setTextStyle,
    fonts: ["Arial", "Helvetica", "Georgia"],
    loadFonts: vi.fn(),
    ...actions,
  } as unknown as EditorActions;
  const view = render(
    <EditorActionsContext.Provider value={value}>
      <Ribbon activeTab="home" onTabChange={() => {}} onBack={() => {}} />
    </EditorActionsContext.Provider>,
  );
  /** 最后一次发出的文字样式补丁。 */
  const lastPatch = () => {
    const call = setTextStyle.mock.lastCall as unknown as [Record<string, unknown>] | undefined;
    return call?.[0];
  };
  return { ...view, setTextStyle, lastPatch };
}

const button = (name: string) => screen.getByRole("button", { name });

describe("功能区「字体和段落」分组", () => {
  beforeEach(async () => {
    await changeLanguage("zh");
    window.localStorage.setItem("language", "zh");
    clearRecentColors();
    clearRecentFonts();
  });

  it("设置窗口使用独立字号档位，小数未改不提交，缩进与行距按界面单位递增", () => {
    const {lastPatch}=renderHome(sceneOf([itemOf({text_style:{...TEXT_DEFAULTS,font_size:10.5}})]));
    fireEvent.click(button("文本设置"));
    const sizes = within(screen.getByRole("listbox",{name:"可选字号"}));
    expect(sizes.getAllByRole("option").map(o=>Number(o.textContent))).toEqual([9,10,11,12,13,14,18,24,36,48,64,72,96,144,288]);
    expect(screen.getByRole("spinbutton",{name:"大小(S)"})).toHaveValue(10.5);
    fireEvent.click(screen.getByRole("tab",{name:"段落"}));
    fireEvent.click(button("增加 左侧"));
    expect(screen.getByRole("textbox",{name:"左侧"})).toHaveValue("1.00");
    fireEvent.click(button("增加 段前"));
    const line=screen.getByRole("textbox",{name:"行间距"});
    fireEvent.keyDown(line,{key:"ArrowUp"});
    expect(line).toHaveValue("110");
    fireEvent.change(line,{target:{value:"140"}});
    fireEvent.keyDown(line,{key:"ArrowUp"});
    expect(line).toHaveValue("150");
    fireEvent.click(button("确定"));
    expect(lastPatch()).toMatchObject({font_size:null, line_height:1.5,space_before:1});
  });

  it("文本设置逐字段显示混合值，显式选择首项的常规风格也能应用到全部对象", () => {
    const { lastPatch } = renderHome(sceneOf([
      itemOf({ text_style: { ...TEXT_DEFAULTS, font_size: 12 } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, font_family: "Arial", font_size: 18,
        bold: true, underline: true, align: "right", line_height: 1.5 } }),
    ], ["e1", "e2"]));
    fireEvent.click(button("文本设置"));
    const dialog = within(screen.getByRole("dialog", { name: "文本设置" }));
    expect(dialog.getByRole("textbox", { name: "字体风格(Y)" })).toHaveValue("");
    expect(dialog.getByRole("spinbutton", { name: "大小(S)" })).toHaveValue(null);
    expect(dialog.getByRole("combobox", { name: "中文字体(F)" })).toHaveTextContent("多种值");
    expect(dialog.getByRole("combobox", { name: "西文字体" })).toHaveTextContent("默认");
    expect(dialog.getByLabelText("下划线(U)")).toBePartiallyChecked();
    expect(dialog.queryAllByRole("option", { selected: true })).toHaveLength(0);
    fireEvent.click(dialog.getByRole("option", { name: "Regular" }));
    fireEvent.click(dialog.getByRole("tab", { name: "段落" }));
    expect(dialog.getByRole("textbox", { name: "行间距" })).toHaveValue("");
    const align = dialog.getByRole("combobox", { name: "水平对齐" });
    expect(align).toHaveTextContent("多种值");
    fireEvent.click(align);
    expect(dialog.queryAllByRole("option", { selected: true })).toHaveLength(0);
    fireEvent.keyDown(align, { key: "Escape" });
    fireEvent.click(button("确定"));
    expect(lastPatch()).toMatchObject({ bold: false, italic: false, font_size: null,
      font_family: null, underline: null, align: null, line_height: null });
  });

  it("混选字号未编辑时可确定，输入后清空须先修正，勾选半选项时统一打开", () => {
    const { lastPatch } = renderHome(sceneOf([
      itemOf({ text_style: { ...TEXT_DEFAULTS, underline: true } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, font_size: 20 } }),
    ], ["e1", "e2"]));
    fireEvent.click(button("文本设置"));
    expect(button("确定")).toBeEnabled();
    const size = screen.getByRole("spinbutton", { name: "大小(S)" });
    fireEvent.change(size, { target: { value: "12" } });
    fireEvent.change(size, { target: { value: "" } });
    expect(button("确定")).toBeDisabled();
    fireEvent.change(size, { target: { value: "10.5" } });
    fireEvent.click(screen.getByLabelText("下划线(U)"));
    fireEvent.click(button("确定"));
    expect(lastPatch()).toMatchObject({ underline: true, font_size: 10.5 });
  });

  it("文本设置切页不提交，确认只提交改过的字段，取消不改选区", () => {
    const {setTextStyle,lastPatch} = renderHome(sceneOf([itemOf()]));
    fireEvent.click(button("文本设置"));
    const dialog = within(screen.getByRole("dialog",{name:"文本设置"}));
    const face = dialog.getByRole("textbox",{name:"字体风格(Y)"});
    fireEvent.change(face,{target:{value:"italic"}});
    expect(dialog.getByRole("option",{name:"Italic",selected:true})).toBeVisible();
    fireEvent.blur(face);
    expect(face).toHaveValue("Italic");
    const fonts = dialog.getByRole("combobox",{name:"西文字体"});
    fireEvent.click(fonts);
    fireEvent.keyDown(fonts,{key:"g"});
    fireEvent.keyDown(fonts,{key:"Escape"});
    expect(fonts).toHaveTextContent("默认");
    fireEvent.keyDown(fonts,{key:"g"});
    fireEvent.keyDown(fonts,{key:"Enter"});
    expect(fonts).toHaveTextContent("Georgia");
    fireEvent.click(dialog.getByLabelText("上划线"));
    fireEvent.click(dialog.getByRole("tab",{name:"段落"}));
    const left=dialog.getByRole("textbox",{name:"左侧"});
    expect(left).toHaveValue("0.00");
    fireEvent.change(left,{target:{value:"12.7"}});
    fireEvent.blur(left);
    fireEvent.click(dialog.getByRole("tab",{name:"字体"}));
    expect(dialog.getByLabelText("上划线")).toBeChecked();
    expect(setTextStyle).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("button",{name:"确定"}));
    expect(setTextStyle).toHaveBeenCalledTimes(1);
    expect(lastPatch()).toMatchObject({western_font:"Georgia",overline:true,indent_left:36,font_family:null,bold:false,italic:true});
    fireEvent.click(button("文本设置"));
    fireEvent.click(screen.getByLabelText("上划线"));
    fireEvent.click(button("取消"));
    expect(setTextStyle).toHaveBeenCalledTimes(1);
  });

  it("两行布局：第一行字体 / 字号 / 增大 / 减小 / 文本对齐 / 加粗 / 斜体 / 下划线 / 删除线 / 上标 / 下标 / 文本在路径上；第二行行间距 / 项目符号或编号 / 高光 / 字体颜色", () => {
    renderHome(sceneOf([itemOf()]));
    for (const name of [
      "字体",
      "字号",
      "增大字号",
      "减小字号",
      "文本对齐",
      "加粗",
      "斜体",
      "下划线",
      "删除线",
      "上标",
      "下标",
      "行间距",
      "项目符号或编号",
      "文本高光颜色",
      "字体颜色",
    ]) {
      expect(button(name), name).toBeEnabled();
    }
    // 字体组合框带放大镜图标（放大镜 + 下拉箭头两个图标），字号框只有下拉箭头
    expect(button("字体").querySelectorAll("svg")).toHaveLength(2);
    expect(button("字号").querySelectorAll("svg")).toHaveLength(1);
    // 原来的「项目符号」「编号」两个独立按钮没有了，合成一个分体按钮
    expect(screen.queryByRole("button", { name: "项目符号" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "编号" })).not.toBeInTheDocument();
    expect(button("项目符号或编号选项")).toBeInTheDocument();
  });

  it("文本对齐：3×4 宫格十二项，当前格高亮，点一格同时定水平与垂直", () => {
    const style = { ...TEXT_DEFAULTS, align: "center", v_align: "middle" };
    const { lastPatch } = renderHome(sceneOf([itemOf({ text_style: style })]));
    fireEvent.click(button("文本对齐"));
    const grid = screen.getByRole("group", { name: "文本对齐" });
    expect(within(grid).getAllByRole("menuitem").map((cell) => cell.getAttribute("aria-label"))).toEqual([
      "左上对齐",
      "顶部居中",
      "右上对齐",
      "顶部两端对齐",
      "中间左对齐",
      "居中",
      "中间右对齐",
      "中间两端对齐",
      "底部左对齐",
      "底部居中",
      "底部右对齐",
      "底部两端对齐",
    ]);
    expect(within(grid).getByRole("menuitem", { name: "居中" })).toHaveAttribute("aria-pressed", "true");
    expect(within(grid).getByRole("menuitem", { name: "左上对齐" })).toHaveAttribute("aria-pressed", "false");
    expect(grid).toHaveClass("grid-cols-4");

    fireEvent.click(within(grid).getByRole("menuitem", { name: "左上对齐" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ align: "left", v_align: "top" }));
    // 选完收起
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("文本对齐：多选时全部一致才标当前格，不一致一格都不标", () => {
    const scene = (first: string, second: string) =>
      sceneOf(
        [
          itemOf({ id: "e1", text_style: { ...TEXT_DEFAULTS, align: first } }),
          itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, align: second } }),
        ],
        ["e1", "e2"],
      );
    const mixed = renderHome(scene("left", "right"));
    fireEvent.click(button("文本对齐"));
    const pressed = () =>
      screen.getAllByRole("menuitem").filter((cell) => cell.getAttribute("aria-pressed") === "true");
    expect(pressed()).toEqual([]);
    mixed.unmount();

    renderHome(scene("left", "left"));
    fireEvent.click(button("文本对齐"));
    expect(pressed().map((cell) => cell.getAttribute("aria-label"))).toEqual(["中间左对齐"]);
  });

  it("模态框内按下字号项保留菜单，松开点击后仅应用一次", () => {
    const pick = vi.fn();
    render(
      <div role="dialog" aria-modal="true" tabIndex={-1}>
        <FontSizeCombo value={12} disabled={false} onPick={pick} />
      </div>,
    );
    fireEvent.click(button("字号"));
    const option = screen.getByRole("option", { name: "24" });
    expect(fireEvent.mouseDown(option, { button: 0 })).toBe(false);
    expect(option).toHaveFocus();
    expect(pick).not.toHaveBeenCalled();
    fireEvent.mouseUp(option);
    fireEvent.click(option);
    expect(pick).toHaveBeenCalledTimes(1);
    expect(pick).toHaveBeenCalledWith(24);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("字号从输入框向上展开，翻页只移动焦点，退出不改文字", () => {
    const {setTextStyle}=renderHome(sceneOf([itemOf()]));
    fireEvent.keyDown(screen.getByRole("textbox",{name:"自定义字号"}),{key:"ArrowUp"});
    const list=screen.getByRole("listbox",{name:"字号"});
    const active=within(list).getByRole("option",{name:"10"});
    expect(active).toHaveFocus();
    fireEvent.keyDown(active,{key:"PageDown"});
    const next=within(list).getByRole("option",{name:"10.5"});
    expect(next).toHaveFocus();
    fireEvent.keyDown(next,{key:"PageUp"});
    expect(active).toHaveFocus();
    fireEvent.keyDown(active,{key:"Escape"});
    expect(button("字号")).toHaveFocus();
    expect(setTextStyle).not.toHaveBeenCalled();
  });

  it("旧文档与最近使用里的小写字体使用系统拼写，搜索返回后可清空", () => {
    pushRecentFont("arial");
    pushRecentFont("ARIAL");
    renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, font_family: "arial" } })]));
    expect(button("字体")).toHaveTextContent("Arial");
    fireEvent.click(button("字体"));
    const search = screen.getByRole("textbox", { name: "搜索字体" });
    fireEvent.change(search, { target: { value: "ari" } });
    const rows = screen.getAllByRole("option");
    expect(rows.map((row) => row.textContent)).toEqual(["Arial", "Arial"]);
    expect(rows.every((row) => row.getAttribute("aria-selected") === "true")).toBe(true);
    fireEvent.keyDown(search, { key: "ArrowDown" });
    expect(rows[0]).toHaveFocus();
    fireEvent.keyDown(rows[0], { key: "ArrowUp" });
    expect(search).toHaveFocus();
    fireEvent.click(button("清空字体搜索"));
    expect(search).toHaveValue("");
    expect(screen.getByRole("option", { name: "Georgia" })).toBeVisible();
  });

  it("字体下拉：打开即聚焦搜索框，分最近使用字体 / 所有字体两段，每项用自己的字体", () => {
    pushRecentFont("Georgia");
    const loadFonts = vi.fn();
    renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, font_family: "Helvetica" } })]), { loadFonts });
    const trigger = button("字体");
    // 当前字体显示在组合框里
    expect(trigger).toHaveTextContent("Helvetica");
    fireEvent.click(trigger);
    expect(loadFonts).toHaveBeenCalledTimes(1);
    const search = screen.getByRole("textbox", { name: "搜索字体" });
    expect(search).toHaveFocus();

    const list = screen.getByRole("listbox", { name: "字体" });
    const recent = within(list).getByRole("group", { name: "最近使用字体" });
    expect(within(recent).getAllByRole("option").map((option) => option.textContent)).toEqual(["Georgia"]);
    const all = within(list).getByRole("group", { name: "所有字体" });
    expect(within(all).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "Arial",
      "Helvetica",
      "Georgia",
    ]);
    const current = within(all).getByRole("option", { name: "Helvetica" });
    expect(current).toHaveAttribute("aria-selected", "true");
    expect(current).toHaveStyle({ fontFamily: '"Helvetica"' });
  });

  it("字体搜索：按名称子串过滤（不分大小写），回车选第一项并记进最近使用；搜不到有提示", () => {
    const { lastPatch } = renderHome(sceneOf([itemOf()]));
    fireEvent.click(button("字体"));
    const search = screen.getByRole("textbox", { name: "搜索字体" });
    fireEvent.change(search, { target: { value: "HEL" } });
    const list = screen.getByRole("listbox", { name: "字体" });
    expect(within(list).getAllByRole("option").map((option) => option.textContent)).toEqual(["Helvetica"]);
    // 回车选中第一个匹配项
    fireEvent.keyDown(search, { key: "Enter" });
    expect(lastPatch()).toEqual(expect.objectContaining({ font_family: "Helvetica" }));
    expect(screen.queryByRole("listbox")).not.toBeInTheDocument();

    // 再打开：选过的字体进了最近使用
    fireEvent.click(button("字体"));
    const recent = within(screen.getByRole("listbox", { name: "字体" })).getByRole("group", { name: "最近使用字体" });
    expect(within(recent).getByRole("option", { name: "Helvetica" })).toBeInTheDocument();

    // 搜不到
    fireEvent.change(screen.getByRole("textbox", { name: "搜索字体" }), { target: { value: "楷体" } });
    expect(screen.queryByRole("option")).not.toBeInTheDocument();
    expect(screen.getByText("没有找到与「楷体」匹配的字体")).toBeInTheDocument();
  });

  it("字体下拉：当前字体系统没装也列在最前", () => {
    renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, font_family: "楷体" } })]));
    fireEvent.click(button("字体"));
    const all = within(screen.getByRole("listbox", { name: "字体" })).getByRole("group", { name: "所有字体" });
    expect(within(all).getAllByRole("option").map((option) => option.textContent)).toEqual([
      "楷体",
      "Arial",
      "Helvetica",
      "Georgia",
    ]);
  });

  it("行间距：竖排六档，当前值高亮；行间距选项可用", () => {
    const { lastPatch } = renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, line_height: 1.15 } })]));
    fireEvent.click(button("行间距"));
    const list = screen.getByRole("group", { name: "行间距" });
    expect(within(list).getAllByRole("button").map((option) => option.textContent)).toEqual([
      "1",
      "1.15",
      "1.5",
      "2",
      "2.5",
      "3",
    ]);
    expect(within(list).getByRole("button", { name: "1.15" })).toHaveAttribute("aria-pressed", "true");
    expect(within(list).getByRole("button", { name: "2.5" })).toHaveAttribute("aria-pressed", "false");

    const options = screen.getByRole("menuitem", { name: "行间距选项…" });
    expect(options).toBeEnabled();

    fireEvent.click(within(list).getByRole("button", { name: "2.5" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ line_height: 2.5 }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("行间距自定义只在确认后提交一次",()=>{
    const {lastPatch}=renderHome(sceneOf([itemOf()]));
    fireEvent.click(button("行间距"));
    fireEvent.click(screen.getByRole("menuitem",{name:"行间距选项…"}));
    const field=screen.getByRole("spinbutton",{name:"行距倍数"});
    fireEvent.change(field,{target:{value:"4.1"}});
    expect(button("确定")).toBeDisabled();
    fireEvent.change(field,{target:{value:"1.35"}});
    fireEvent.click(button("确定"));
    expect(lastPatch()).toEqual(expect.objectContaining({line_height:1.35}));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("项目符号或编号：主体在默认项目符号与不成列表之间切换；箭头点开无 / 项目符号三种 / 编号六种", () => {
    const { lastPatch } = renderHome(sceneOf([itemOf()]));
    const main = button("项目符号或编号");
    expect(main).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(main);
    expect(lastPatch()).toEqual(expect.objectContaining({ list: "bullet", list_format: "dot" }));

    fireEvent.click(button("项目符号或编号选项"));
    const menu = screen.getByRole("menu", { name: "项目符号或编号选项" });
    // 命令还没回新场景：元素仍不成列表，「无」是当前项
    expect(within(menu).getByRole("menuitem", { name: "无" })).toHaveAttribute("aria-pressed", "true");
    const bullets = within(menu).getByRole("group", { name: "项目符号" });
    expect(within(bullets).getAllByRole("menuitem").map((item) => item.getAttribute("aria-pressed"))).toEqual([
      "false",
      "false",
      "false",
    ]);
    // 每一项用标记的前三项做预览
    expect(within(bullets).getAllByRole("menuitem").map((item) => item.getAttribute("aria-label"))).toEqual([
      "• • • 列表文字",
      "◦ ◦ ◦ 列表文字",
      "▪ ▪ ▪ 列表文字",
    ]);
    const numbers = within(menu).getByRole("group", { name: "编号" });
    expect(within(numbers).getAllByRole("menuitem").map((item) => item.getAttribute("aria-label"))).toEqual([
      "1. 2. 3. 列表文字",
      "1) 2) 3) 列表文字",
      "① ② ③ 列表文字",
      "a. b. c. 列表文字",
      "i. ii. iii. 列表文字",
      "一、二、三、 列表文字",
    ]);

    fireEvent.click(within(numbers).getByRole("menuitem", { name: "① ② ③ 列表文字" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ list: "decimal", list_format: "decimal_circle" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("项目符号或编号：当前样式高亮，主体亮着；预览用当前字体", () => {
    const { lastPatch } = renderHome(
      sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, font_family: "Georgia", list: "bullet", list_format: "circle" } })]),
    );
    expect(button("项目符号或编号")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("项目符号或编号选项"));
    const menu = screen.getByRole("menu", { name: "项目符号或编号选项" });
    expect(within(menu).getByRole("menuitem", { name: "◦ ◦ ◦ 列表文字" })).toHaveAttribute("aria-pressed", "true");
    expect(within(menu).getByRole("menuitem", { name: "• • • 列表文字" })).toHaveAttribute("aria-pressed", "false");
    expect(within(menu).getByRole("menuitem", { name: "◦ ◦ ◦ 列表文字" })).toHaveStyle({ fontFamily: '"Georgia"' });

    // 选「无」
    fireEvent.click(within(menu).getByRole("menuitem", { name: "无" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ list: "none" }));
  });

  it("项目符号或编号：格式与种类对不上时按种类的默认格式高亮", () => {
    renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, list: "decimal", list_format: "circle" } })]));
    fireEvent.click(button("项目符号或编号选项"));
    const menu = screen.getByRole("menu", { name: "项目符号或编号选项" });
    expect(within(menu).getByRole("menuitem", { name: "1. 2. 3. 列表文字" })).toHaveAttribute("aria-pressed", "true");
    expect(within(menu).getByRole("menuitem", { name: "◦ ◦ ◦ 列表文字" })).toHaveAttribute("aria-pressed", "false");
  });

  it("删除线：点一下开、再点一下关；请求只带 strike", () => {
    const off = renderHome(sceneOf([itemOf()]));
    expect(button("删除线")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("删除线"));
    expect(off.lastPatch()).toEqual(expect.objectContaining({ strike: true }));
    // 不涉及列表样式的请求不带 list_format 键
    expect(off.lastPatch()).not.toHaveProperty("list_format");
    off.unmount();

    const on = renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, strike: true } })]));
    expect(button("删除线")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("删除线"));
    expect(on.lastPatch()).toEqual(expect.objectContaining({ strike: false }));
  });

  it("多选混合态：全部选中元素都开着才亮；混合态点一下全开、全开时点一下全关", () => {
    const scene = sceneOf([
      itemOf({ id: "e1", text_style: { ...TEXT_DEFAULTS, bold: true } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, bold: false } }),
    ], ["e1", "e2"]);
    const first = renderHome(scene);
    expect(button("加粗")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("加粗"));
    expect(first.lastPatch()).toEqual(expect.objectContaining({ bold: true }));
    expect(first.lastPatch()).not.toHaveProperty("strike");
    first.unmount();

    // 上标混合：一个上标、一个下标 → 两个按钮都不亮；点「上标」全设成上标
    const scripts = sceneOf([
      itemOf({ id: "e1", text_style: { ...TEXT_DEFAULTS, script: "superscript" } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, script: "subscript" } }),
    ], ["e1", "e2"]);
    const mixed = renderHome(scripts);
    expect(button("上标")).toHaveAttribute("aria-pressed", "false");
    expect(button("下标")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("上标"));
    expect(mixed.lastPatch()).toEqual(expect.objectContaining({ script: "superscript" }));
  });

  it("多选全开：点了就全关", () => {
    const scene = sceneOf([
      itemOf({ id: "e1", text_style: { ...TEXT_DEFAULTS, italic: true, underline: true } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, italic: true, underline: true } }),
    ], ["e1", "e2"]);
    const { lastPatch } = renderHome(scene);
    expect(button("斜体")).toHaveAttribute("aria-pressed", "true");
    expect(button("下划线")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("下划线"));
    expect(lastPatch()).toEqual(expect.objectContaining({ underline: false }));
  });

  it("与图片一起选中时保留可编辑文字的字体、字号和加粗状态", () => {
    renderHome(sceneOf([
      itemOf({ id: "photo", kind: "image" }),
      itemOf({ text_style: { ...TEXT_DEFAULTS, font_family: "Arial", font_size: 16, bold: true } }),
    ], ["photo", "e1"]));
    expect(button("字体")).toHaveTextContent("Arial");
    expect(screen.getByRole("textbox", { name: "自定义字号" })).toHaveValue("16");
    expect(button("加粗")).toHaveAttribute("aria-pressed", "true");
  });

  it("字号与字体混合时分别留空，输入首项字号仍统一多选内容", () => {
    const multi = (family: string, size: number) => renderHome(sceneOf([
      itemOf({ text_style: { ...TEXT_DEFAULTS, font_family: "Arial", font_size: 10 } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, font_family: family, font_size: size } }),
    ], ["e1", "e2"]));
    const first = multi("Georgia", 14);
    expect(button("字体").textContent).toBe("");
    const input = screen.getByRole("textbox", {name:"自定义字号"});
    expect(input).toHaveValue("");
    fireEvent.change(input, {target:{value:"10"}});
    fireEvent.blur(input);
    expect(first.lastPatch()).toMatchObject({font_size:10});
    fireEvent.click(button("字号"));
    expect(screen.queryAllByRole("option",{selected:true})).toHaveLength(0);
    first.unmount();
    multi("Georgia",10);
    expect(button("字体").textContent).toBe("");
    expect(screen.getByRole("textbox",{name:"自定义字号"})).toHaveValue("10");
  });

  it("回显：图形还没有文字时，字号框与加粗按它挂着的文字样式显示", () => {
    renderHome(sceneOf([itemOf({ text: [], text_style: { ...TEXT_DEFAULTS, font_size: 20, bold: true } })]));
    expect(screen.getByRole("textbox",{name:"自定义字号"})).toHaveValue("20");
    expect(button("加粗")).toHaveAttribute("aria-pressed", "true");
    expect(button("字体")).toHaveTextContent("Microsoft YaHei");
  });

  it("回显：有文字行的元素照样回显，上下标按原字号显示；没有文字样式回落到默认值", () => {
    const line = { content: "x", x: 0, y: 0, width: 10, baseline_shift: 3.3, highlight: null, style: { ...TEXT_DEFAULTS, font_size: 6 } };
    const styled = renderHome(sceneOf([itemOf({ text: [line], text_style: { ...TEXT_DEFAULTS, font_size: 10, script: "superscript" } })]));
    expect(screen.getByRole("textbox",{name:"自定义字号"})).toHaveValue("10");
    styled.unmount();

    // 旧场景数据没有 text_style：退回第一行的样式
    const legacy = renderHome(sceneOf([itemOf({ text: [{ ...line, style: { ...TEXT_DEFAULTS, font_size: 14 } }] })]));
    expect(screen.getByRole("textbox",{name:"自定义字号"})).toHaveValue("14");
    legacy.unmount();

    renderHome(sceneOf([itemOf()]));
    expect(screen.getByRole("textbox",{name:"自定义字号"})).toHaveValue("10");
    expect(button("字体")).toHaveTextContent("Microsoft YaHei");
    expect(button("加粗")).toHaveAttribute("aria-pressed", "false");
  });

  it("回显：连接线没有标注，改过文字样式后照样回显", () => {
    const connector = itemOf({ id: "c1", kind: "connector", text_style: { ...TEXT_DEFAULTS, font_size: 16, color: "#ff0000" } });
    renderHome(sceneOf([connector], ["c1"]));
    expect(screen.getByRole("textbox",{name:"自定义字号"})).toHaveValue("16");
    // 按钮里第一个带 aria-hidden 的是图标；色条是它后面那个 span
    const bar = button("字体颜色").querySelector("span[aria-hidden]");
    expect(bar).toHaveStyle({ backgroundColor: "#ff0000" });
  });

  it("字体颜色：按钮底部色条是当前色；菜单是主题颜色 / 最近使用颜色 / 更多颜色…", () => {
    const first = renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, color: "#e74c3c" } })]));
    const lastPatch = first.lastPatch;
    expect(button("字体颜色").querySelector("span[aria-hidden]")).toHaveStyle({ backgroundColor: "#e74c3c" });
    fireEvent.click(button("字体颜色：更多选项"));
    const menu = screen.getByRole("menu", { name: "字体颜色" });
    expect(within(menu).getByRole("group", { name: "主题颜色" })).toBeInTheDocument();
    // 字体颜色没有「无颜色」
    expect(within(menu).queryByRole("menuitem", { name: "无颜色" })).not.toBeInTheDocument();
    expect(within(menu).getByRole("button", { name: "#e74c3c" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(within(menu).getByRole("button", { name: "#c0392b" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ color: "#c0392b" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 用过的色进最近使用；色条跟着变
    first.unmount();
    const next = renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, color: "#c0392b" } })]));
    fireEvent.click(button("字体颜色：更多选项"));
    const recent = within(screen.getByRole("menu")).getByRole("group", { name: "最近使用颜色" });
    expect(within(recent).getByRole("button", { name: "最近使用颜色 #c0392b" })).toBeInTheDocument();
    next.unmount();
  });

  it("字体颜色：「更多颜色…」收起菜单打开取色器，确定后回传并记进最近使用", () => {
    const { lastPatch } = renderHome(sceneOf([itemOf()]));
    fireEvent.click(button("字体颜色：更多选项"));
    fireEvent.click(screen.getByRole("menuitem", { name: "更多颜色…" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    const dialog = screen.getByRole("dialog", { name: "更多颜色" });
    // 对话框挂在 body 下铺满窗口：功能区的分组是定位元素，挂在它里面会被框在那一小块里
    expect(dialog.parentElement?.parentElement).toBe(document.body);
    expect(dialog.closest('[role="tabpanel"]')).toBeNull();
    fireEvent.change(within(dialog).getByRole("textbox", { name: "十六进制" }), { target: { value: "#1A2B3C" } });
    fireEvent.keyDown(within(dialog).getByRole("textbox", { name: "十六进制" }), { key: "Enter" });
    fireEvent.click(within(dialog).getByRole("button", { name: "确定" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ color: "#1a2b3c" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    fireEvent.click(button("字体颜色：更多选项"));
    const recent = within(screen.getByRole("menu")).getByRole("group", { name: "最近使用颜色" });
    expect(within(recent).getByRole("button", { name: "最近使用颜色 #1a2b3c" })).toBeInTheDocument();
  });

  it("文本高光颜色：按钮底色是当前高光色；主题颜色是柔和的荧光色系，标准颜色是原来的纯色；「无高光」取消", () => {
    const { lastPatch } = renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, highlight: "#fff2a8" } })]));
    expect(button("文本高光颜色")).toHaveStyle({ backgroundColor: "#fff2a8" });
    fireEvent.click(button("文本高光颜色：更多选项"));
    const menu = screen.getByRole("menu", { name: "文本高光颜色" });
    const theme = within(menu).getByRole("group", { name: "主题颜色" });
    for (const color of documentColors.highlight.theme) {
      expect(within(theme).getByRole("button", { name: color })).toBeInTheDocument();
    }
    expect(within(theme).getByRole("button", { name: "#fff2a8" })).toHaveAttribute("aria-pressed", "true");
    const standard = within(menu).getByRole("group", { name: "标准颜色" });
    expect(within(standard).getByRole("button", { name: "#ffff00" })).toBeInTheDocument();
    const none = within(menu).getByRole("menuitem", { name: "无高光" });
    expect(none).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(within(standard).getByRole("button", { name: "#ffff00" }));
    expect(lastPatch()).toEqual(expect.objectContaining({ highlight: { color: "#ffff00" } }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("文本高光颜色：没有高光时「无高光」高亮，点它取消", () => {
    const { lastPatch } = renderHome(sceneOf([itemOf()]));
    expect(button("文本高光颜色")).not.toHaveStyle({ backgroundColor: "#fff2a8" });
    fireEvent.click(button("文本高光颜色：更多选项"));
    const none = screen.getByRole("menuitem", { name: "无高光" });
    expect(none).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(none);
    expect(lastPatch()).toEqual(expect.objectContaining({ highlight: { color: null } }));
  });

  it("普通形状禁用路径文字", () => {
    renderHome(sceneOf([itemOf()]));
    expect(button("文本在路径上")).toBeDisabled();
  });

  it("连接线可选择路径文字，回显并在应用后收起", () => {
    const {lastPatch}=renderHome(sceneOf([itemOf({kind:"connector", text_style:{...TEXT_DEFAULTS,text_path:"above"}})]));
    fireEvent.click(button("文本在路径上"));
    expect(screen.getByRole("menuitemradio",{name:"路径上方"})).toHaveAttribute("aria-checked","true");
    fireEvent.click(screen.getByRole("menuitemradio",{name:"路径下方"}));
    expect(lastPatch()).toMatchObject({text_path:"below"});
    expect(screen.queryByRole("menuitemradio")).toBeNull();
  });

  it("空选时预设新文字，路径、上下标和列表仍需要选区", () => {
    const setTextDefaults = vi.fn();
    const { setTextStyle } = renderHome(sceneOf([itemOf()], []), {
      setTextDefaults,
      textDefaults: { wrap: false, style: textStylePatch({ font_size: 18, bold: true }) },
    });
    for (const name of [
      "字体", "字号", "增大字号", "减小字号", "文本对齐", "加粗", "斜体", "下划线",
      "删除线", "行间距", "文本高光颜色", "字体颜色", "文本设置",
    ]) expect(button(name), name).toBeEnabled();
    for (const name of ["上标", "下标", "文本在路径上", "项目符号或编号", "项目符号或编号选项"])
      expect(button(name), name).toBeDisabled();
    expect(screen.getByRole("textbox", { name: "自定义字号" })).toHaveValue("18");
    expect(button("加粗")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("加粗"));
    expect(setTextDefaults.mock.lastCall?.[0]).toMatchObject({
      wrap: false, style: { font_size: 18, bold: false },
    });
    expect(setTextStyle).not.toHaveBeenCalled();
  });

  it.each([{kind: "image"}, {locked: true}, {protection: {style: true}}])(
    "不可写选区不会误入新文字预设 %o", (item) => {
      renderHome(sceneOf([itemOf(item)]));
      for (const name of ["加粗", "字号", "行间距", "文本设置"]) expect(button(name)).toBeDisabled();
    },
  );

  it("预设合并保留未改项，允许取消高光、加粗和字距", () => {
    const first = textStylePatch({ bold: true, color: "#223344", highlight: { color: "#abcdff" }, letter_spacing: 2 });
    const next = mergeTextPreset(first, textStylePatch({ bold: false, highlight: { color: null }, letter_spacing: 0 }));
    expect(textPresetPreview(TEXT_DEFAULTS, next)).toMatchObject({
      bold: false, color: "#223344", letter_spacing: 0, highlight: null, font_size: 10,
    });
    expect(textPresetPreview(TEXT_DEFAULTS, first).highlight).toBe("#abcdff");
  });

  it("首个字号到达上下限时，混选仍可对其他可写对象相对增减", () => {
    const { lastPatch } = renderHome(sceneOf([
      itemOf({ text_style: { ...TEXT_DEFAULTS, font_size: 400 } }),
      itemOf({ id: "e2", text_style: { ...TEXT_DEFAULTS, font_size: 1 } }),
    ], ["e1", "e2"]));
    for (const [label, delta] of [["增大字号", 2], ["减小字号", -2]] as const) {
      expect(button(label)).toBeEnabled();
      fireEvent.click(button(label));
      expect(lastPatch()).toMatchObject({ font_size: null, font_size_delta: delta });
    }
  });

  it("到达上限后，受保护的较小字号不会启用增大按钮", () => {
    renderHome(sceneOf([
      itemOf({ text_style: { ...TEXT_DEFAULTS, font_size: 400 } }),
      itemOf({ id: "e2", protection: { text: true }, text_style: TEXT_DEFAULTS }),
    ], ["e1", "e2"]));
    expect(button("增大字号")).toBeDisabled();
    expect(button("减小字号")).toBeEnabled();
  });

  it.each([[399, "增大字号", 400], [2, "减小字号", 1]] as const)(
    "字号 %s 从按钮调整时与输入框范围一致", (font_size, name, expected) => {
      const { lastPatch } = renderHome(sceneOf([itemOf({ text_style: { ...TEXT_DEFAULTS, font_size } })]));
      fireEvent.click(button(name));
      expect(lastPatch()).toMatchObject({ font_size: expected });
    },
  );
});
