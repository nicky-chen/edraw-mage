import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import {
  EditorActionsContext,
  strokePatch,
  type EditorActions,
  type LastUsedStyle,
} from "@/lib/editorActions";
import { shadowPresetPatch } from "@/lib/shadowPresets";
import { withShadowKind } from "@/lib/shadowKinds";
import { gradientFill, shadeColor, solidFill } from "@/lib/styleOptions";
import type { QuickStyle } from "@/lib/types/bindings/QuickStyle";
import type { QuickStyleCatalog } from "@/lib/types/bindings/QuickStyleCatalog";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

import { ArrangeGroup } from "./arrangeGroup";
import { StyleGroup } from "./styleGroup";

// 替换形状的符号选择器要整个符号目录，这里只关心按钮可不可用、弹层开不开
vi.mock("./SymbolPicker", () => ({
  SymbolPicker: () => <div data-symbol-picker />,
}));

// 图案 / 纹理的样式目录走 IPC：给一份最小目录（图案两种、纹理一种，够画网格）
vi.mock("@/lib/ipc", () => ({
  fillTileCatalog: () =>
    Promise.resolve([
      {
        kind: "pattern",
        style: "diagonal",
        width: 8,
        height: 8,
        shapes: [{ d: "M-2 10L10 -2", stroke: 1 }],
      },
      {
        kind: "pattern",
        style: "dots",
        width: 8,
        height: 8,
        shapes: [{ d: "M1 2a1 1 0 1 0 2 0a1 1 0 1 0 -2 0", stroke: null }],
      },
      {
        kind: "texture",
        style: "weave",
        width: 16,
        height: 16,
        shapes: [{ d: "M0 4H16", stroke: 1 }],
      },
    ]),
}));

// ---------------------------------------------------------------------------
// 替身
// ---------------------------------------------------------------------------

/** 测试用的渲染项（字段与引擎下发的一致）。 */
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
const textBox = (overrides: Partial<RenderItem> = {}) =>
  item({ id: "t1", kind: "text", path: null, shape: null, ...overrides });
/** 两个散的图形（第二个另起 id）。 */
const duo = (second: Partial<RenderItem> = {}): RenderItem[] => [
  shape(),
  shape({ id: "s2", x: 300, ...second }),
];
/** 成组的两个图形。 */
const grouped = (): RenderItem[] => [
  shape({ group_id: "g1" }),
  shape({ id: "s2", x: 300, group_id: "g1" }),
];

/** 主题颜色：两个基准色 × 5 档（与引擎下发的顺序一致：每个基准色连续 5 档）。 */
const themeColors = [
  ...[60, 30, 0, -30, -45].map((amount) => shadeColor("#0b5ed7", amount)),
  ...[60, 30, 0, -30, -45].map((amount) => shadeColor("#c0392b", amount)),
];

const NO_FILL = { kind: "none", color: null, opacity: 1, gradient: null } as const;
const LINE = { color: "#191919", width: 1, dash: "solid", opacity: 1 } as const;
const preset = (
  id: string,
  fill: QuickStyle["fill"],
  stroke: QuickStyle["stroke"] = LINE,
  text = "#191919",
  begin_arrow: QuickStyle["begin_arrow"] = null,
  end_arrow: QuickStyle["end_arrow"] = null,
): QuickStyle => ({ id, fill, stroke, text, begin_arrow, end_arrow });
const BLUE_LINE = { color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 } as const;
const SOLID = preset("solid", solidFill("#4892ff"), BLUE_LINE, "#ffffff");
/** 快速样式目录替身：图形 12 套、连接线 11 套、文本框 10 套（都多于一屏的 7 个）。 */
const CATALOG: QuickStyleCatalog = {
  shape: [
    preset("outline", NO_FILL),
    preset("tint_light", solidFill("#e8f1fd")),
    preset("tint", solidFill("#d9ecff")),
    preset("mid", solidFill("#8fc7ff")),
    SOLID,
    preset("deep", solidFill("#0b5ed7"), BLUE_LINE, "#ffffff"),
    preset("gray_light", solidFill("#e1e1e1")),
    preset("gray_dark", solidFill("#515a6e"), LINE, "#ffffff"),
    preset("gradient", gradientFill("#8fc7ff", "#0b5ed7"), BLUE_LINE),
    preset("accent", solidFill("#4892ff"), {
      color: "#c0392b",
      width: 1,
      dash: "solid",
      opacity: 1,
    }),
    preset("accent_light", solidFill("#e8f1fd"), {
      color: "#c0392b",
      width: 1,
      dash: "solid",
      opacity: 1,
    }),
    preset("dashed", NO_FILL, { color: "#191919", width: 1, dash: "dash", opacity: 1 }),
  ],
  connector: [
    preset(
      "thin",
      NO_FILL,
      { color: "#191919", width: 0.5, dash: "solid", opacity: 1 },
      "#191919",
      "none",
      "triangle",
    ),
    preset("standard", NO_FILL, LINE, "#191919", "none", "triangle"),
    preset(
      "thick",
      NO_FILL,
      { color: "#191919", width: 3, dash: "solid", opacity: 1 },
      "#191919",
      "none",
      "triangle",
    ),
    preset(
      "dashed",
      NO_FILL,
      { color: "#191919", width: 1, dash: "dash", opacity: 1 },
      "#191919",
      "none",
      "triangle",
    ),
    preset(
      "dotted",
      NO_FILL,
      { color: "#191919", width: 1, dash: "dot", opacity: 1 },
      "#191919",
      "none",
      "triangle",
    ),
    preset(
      "dash_dot",
      NO_FILL,
      { color: "#191919", width: 1, dash: "dash_dot", opacity: 1 },
      "#191919",
      "none",
      "triangle",
    ),
    preset(
      "long_dash",
      NO_FILL,
      { color: "#191919", width: 1, dash: "long_dash", opacity: 1 },
      "#191919",
      "none",
      "triangle",
    ),
    preset("double", NO_FILL, LINE, "#191919", "triangle", "triangle"),
    preset(
      "dark",
      NO_FILL,
      { color: "#515a6e", width: 2, dash: "solid", opacity: 1 },
      "#515a6e",
      "none",
      "triangle",
    ),
    preset(
      "accent",
      NO_FILL,
      { color: "#4892ff", width: 1, dash: "solid", opacity: 1 },
      "#0b5ed7",
      "none",
      "triangle",
    ),
    preset(
      "accent_cool",
      NO_FILL,
      { color: "#8fc7ff", width: 1, dash: "solid", opacity: 1 },
      "#0b5ed7",
      "none",
      "triangle",
    ),
  ],
  text: [
    preset("plain", NO_FILL, { color: "#191919", width: 0, dash: "solid", opacity: 1 }),
    preset("tint", solidFill("#e8f1fd"), { color: "#191919", width: 0, dash: "solid", opacity: 1 }),
    preset("outline", NO_FILL),
    SOLID,
    preset("deep", solidFill("#0b5ed7"), BLUE_LINE, "#ffffff"),
    preset("gray", solidFill("#e1e1e1"), { color: "#515a6e", width: 1, dash: "solid", opacity: 1 }),
    preset("accent", NO_FILL, BLUE_LINE, "#0b5ed7"),
    preset("gradient", gradientFill("#e8f1fd", "#8fc7ff"), BLUE_LINE),
    preset(
      "ink",
      solidFill("#515a6e"),
      { color: "#515a6e", width: 1, dash: "solid", opacity: 1 },
      "#ffffff",
    ),
    preset(
      "note",
      solidFill("#fff8ef", 0.6),
      { color: "#e67e22", width: 1, dash: "dash", opacity: 1 },
      "#4a2b12",
    ),
  ],
};
/** 一套「大阴影」（预置 large）。 */
const LARGE = (() => {
  const patch = shadowPresetPatch("large");
  return patch.kind === "set" ? patch : null;
})();

/** 只有选择集与渲染项的场景。 */
const sceneOf = (items: RenderItem[], ids: string[]): SceneDto =>
  ({
    doc: {
      id: "d1",
      title: "",
      page_count: 1,
      active_page: 0,
      can_undo: true,
      can_redo: false,
      dirty: false,
    },
    page: {
      id: "p1",
      name: "",
      index: 0,
      width: 842,
      height: 595,
      background: null,
      auto_expand: false,
    },
    items,
    selection:
      ids.length > 0
        ? {
            ids,
            geometry: {
              bounds: { min_x: 100, min_y: 100, max_x: 420, max_y: 180 },
              corners: [
                { x: 100, y: 100 },
                { x: 420, y: 100 },
                { x: 420, y: 180 },
                { x: 100, y: 180 },
              ],
              rotation: 0,
              center: { x: 260, y: 140 },
              handles: [],
              rotate_handle: { x: 260, y: 95 },
            },
            resizable: true,
          }
        : null,
  }) as unknown as SceneDto;

interface Options {
  selection?: Partial<NonNullable<SceneDto["selection"]>>;
  ids?: string[];
  lastUsed?: Partial<LastUsedStyle>;
  keepRatio?: boolean;
  quickStyles?: QuickStyleCatalog | null;
}

/** 渲染样式组 + 排列组，动作都是替身。 */
function setup(items: RenderItem[], options: Options = {}) {
  const ids = options.ids ?? items.map((entry) => entry.id);
  const actions = {
    setStyle: vi.fn(),
    arrange: vi.fn(),
    openLayout: vi.fn(),
    openPanel: vi.fn(),
    openStyleTab: vi.fn(),
    rememberLastUsed: vi.fn(),
    setKeepRatio: vi.fn(),
  };
  const scene = sceneOf(items, ids);
  if (scene.selection) Object.assign(scene.selection, options.selection);
  const value = {
    scene,
    ...actions,
    lastUsed: { fill: null, stroke: null, shadow: null, ...options.lastUsed },
    themeColors,
    themeFills: ["#e8f1fd"],
    themeLine: "#0b5ed7",
    quickStyles: "quickStyles" in options ? options.quickStyles : CATALOG,
    keepRatio: options.keepRatio ?? false,
    symbols: [],
  } as unknown as EditorActions;
  const view = render(
    <EditorActionsContext.Provider value={value}>
      <StyleGroup />
      <ArrangeGroup />
    </EditorActionsContext.Provider>,
  );
  return { ...actions, unmount: view.unmount };
}

const button = (name: string) => screen.getByRole("button", { name });
const menu = (name: string) => screen.getByRole("menu", { name });
const menuItem = (name: string | RegExp) => screen.getByRole("menuitem", { name });
const inGroup = (group: string, name: string) =>
  within(screen.getByRole("group", { name: group })).getByRole("button", { name });
/** 样式没动的那几个字段。 */
const UNTOUCHED = { begin_arrow: null, end_arrow: null, connector_kind: null, shadow: null };

beforeEach(async () => {
  await changeLanguage("zh");
});

// ---------------------------------------------------------------------------
// 可用条件矩阵
// ---------------------------------------------------------------------------

/** 矩阵的行：一种选择集。 */
const ROWS: Array<[string, RenderItem[]]> = [
  ["没选中", []],
  ["单个图形", [shape()]],
  ["单个连接线", [connector()]],
  ["单个文本框", [textBox()]],
  ["文本框 + 连接线", [textBox(), connector()]],
  ["图形 + 连接线", [shape(), connector()]],
  ["两个图形", duo()],
  ["三个图形", [shape(), shape({ id: "s2", x: 300 }), shape({ id: "s3", x: 500 })]],
  ["成组的两个图形", grouped()],
  ["一个组 + 一个散的图形", [...grouped(), shape({ id: "s3", x: 500 })]],
  ["锁定的图形", [shape({ locked: true })]],
  ["两个图形，其中一个锁定", duo({ locked: true })],
];

/**
 * 期望表（T = 可用）。列序：
 * 样式 4 格（填充、线条、快速样式、阴影）+ 排列 14 格
 * （位置、组合、已成组、翻转、旋转、对齐、对齐到选区、分布、大小、旋转角度、调整为一样、锁定、已全部锁定、替换形状）。
 * 「已成组」「已全部锁定」说的不是可不可用，是主区显示哪个名字（取消组合 / 解除锁定）。
 * 对齐到选区 / 分布 / 调整为一样 / 旋转角度是弹层里各项的事，在下面的用例里单独断言。
 */
const TABLE: Record<string, string> = {
  没选中: "F F F F | F F F F F F F F F F F F F F",
  单个图形: "T T T T | T F F T T T F F T T F T F T",
  单个连接线: "F T T F | T F F F T T F F F F F T F F",
  单个文本框: "T T T F | T F F F T T F F T T F T F F",
  "文本框 + 连接线": "T T T F | T T F F T T T F T T F T F F",
  "图形 + 连接线": "T T T T | T T F T T T T F T T F T F F",
  两个图形: "T T T T | T T F T T T T F T T T T F F",
  三个图形: "T T T T | T T F T T T T T T T T T F F",
  成组的两个图形: "T T T T | T F T T T T F F T T T T F F",
  "一个组 + 一个散的图形": "T T T T | T T T T T T T F T T T T F F",
  锁定的图形: "F F F F | F F F F F F F F F F F T T F",
  "两个图形，其中一个锁定": "T T T T | T T F T T T T F T T T T F F",
};

describe("可用条件矩阵 · 逐格断言界面上的 disabled", () => {
  it.each(ROWS.map(([name, items]) => [name, items] as const))("%s", (name, items) => {
    setup(items);
    const cells = TABLE[name].replace(" | ", " ").split(" ");
    const at = (index: number) => cells[index] === "T";
    const check = (node: HTMLElement, enabled: boolean, what: string) => {
      if (enabled) expect(node, what).toBeEnabled();
      else expect(node, what).toBeDisabled();
    };
    // 样式：主体与箭头一起
    check(button("填充"), at(0), "填充");
    check(button("填充：更多选项"), at(0), "填充箭头");
    check(button("线条"), at(1), "线条");
    check(button("线条：更多选项"), at(1), "线条箭头");
    check(button("快速样式 1"), at(2), "快速样式");
    check(button("阴影"), at(3), "阴影");
    check(button("阴影：更多选项"), at(3), "阴影箭头");
    // 排列
    check(button("位置"), at(4), "位置");
    const isGrouped = at(6);
    const isLocked = at(16);
    const groupLabel = isGrouped ? "取消组合" : "组合";
    const lockLabel = isLocked ? "解除锁定" : "锁定";
    // 已成组时主区是「取消组合」，照样可点
    const groupEnabled = at(5) || isGrouped;
    check(button(groupLabel), groupEnabled, "组合主体");
    check(button(`${groupLabel}：更多选项`), groupEnabled, "组合箭头");
    check(button("翻转"), at(7), "翻转");
    check(button("旋转"), at(8), "旋转");
    check(button("对齐"), at(9), "对齐");
    check(button("大小"), at(12), "大小");
    check(button(lockLabel), at(15), "锁定主体");
    check(button(`${lockLabel}：更多选项`), at(15), "锁定箭头");
    check(button("替换形状"), at(17), "替换形状");
    // 成组 / 已锁定：主区的名字与高亮
    expect(button(groupLabel)).toHaveAttribute("aria-pressed", String(isGrouped));
    expect(button(lockLabel)).toHaveAttribute("aria-pressed", String(isLocked));
  });
});

// ---------------------------------------------------------------------------
// 分离按钮
// ---------------------------------------------------------------------------

describe("分离按钮 · 主体套用上次使用的值，箭头开弹层", () => {
  it("没用过：主体套当前主题的默认值（第一个填充色 / 线条色 / 第一个阴影预置），不开弹层", () => {
    const actions = setup([shape()]);
    const fill = button("填充");
    // aria-haspopup / aria-expanded 只挂在箭头上
    expect(fill).not.toHaveAttribute("aria-haspopup");
    expect(fill).not.toHaveAttribute("aria-expanded");
    const arrow = button("填充：更多选项");
    expect(arrow).toHaveAttribute("aria-haspopup", "menu");
    expect(arrow).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(fill);
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: solidFill("#e8f1fd"),
      stroke: null,
      ...UNTOUCHED,
    });
    expect(actions.rememberLastUsed).toHaveBeenLastCalledWith({ fill: solidFill("#e8f1fd") });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(button("线条"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: { color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 },
      ...UNTOUCHED,
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    fireEvent.click(button("阴影"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      ...UNTOUCHED,
      shadow: { kind: "set", color: "#000000", opacity: 0.3, blur: 6, offset_x: 3, offset_y: 3 },
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("用过：主体套上次使用的值", () => {
    const fill = solidFill("#c0392b", 0.5);
    const stroke = { color: "#084297", width: 3, dash: "dash", opacity: 0.8 } as const;
    const shadow = {
      kind: "set",
      color: "#191919",
      opacity: 0.6,
      blur: 2,
      offset_x: 1,
      offset_y: 2,
    } as const;
    const actions = setup([shape()], { lastUsed: { fill, stroke, shadow } });
    fireEvent.click(button("填充"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({ fill }));
    fireEvent.click(button("线条"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({ stroke }));
    fireEvent.click(button("阴影"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({ shadow }));
  });

  it("点箭头只开弹层、不下发；Esc 收起并把焦点还给箭头", () => {
    const actions = setup([shape()]);
    const arrow = button("填充：更多选项");
    fireEvent.click(arrow);
    expect(menu("填充")).toBeInTheDocument();
    expect(arrow).toHaveAttribute("aria-expanded", "true");
    expect(actions.setStyle).not.toHaveBeenCalled();
    expect(menu("填充").querySelector('[data-palette-chip][aria-pressed="true"]')).toHaveFocus();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(arrow).toHaveAttribute("aria-expanded", "false");
    expect(arrow).toHaveFocus();
  });

  /** 分离按钮的主体（按显示文字找）。 */
  const mainOf = (label: string) => screen.getAllByText(label)[0].closest("button") as HTMLElement;

  it.each([
    { name: "空选", items: [] },
    { name: "无填充与边框", items: [shape({ fill: null, stroke_width: 0 })] },
    { name: "混选", items: [shape(), shape({ id: "s2", fill: null, stroke: "#084297" })] },
  ])("$name 时样式按钮各有一个独立图标，不叠加色条", ({ items }) => {
    setup(items);
    for (const label of ["填充", "线条", "阴影"]) {
      const main = mainOf(label);
      expect(main.querySelectorAll("svg")).toHaveLength(1);
      expect(main.querySelector(":scope > svg")).not.toBeNull();
      expect(main.querySelector("[data-color-bar]")).toBeNull();
    }
  });

  it("有明确颜色时在各自图标内部回显，阴影独立", () => {
    setup([shape({ fill: "#c0392b", stroke: "#084297" })]);
    expect(mainOf("填充").querySelector("[data-color-bar]")).toHaveStyle({ backgroundColor: "#c0392b" });
    expect(mainOf("线条").querySelector("[data-color-bar]")).toHaveStyle({ backgroundColor: "#084297" });
    expect(mainOf("阴影").querySelector("[data-color-bar]")).toBeNull();
  });

  it("带说明的按钮使用提示卡和无障碍描述，不再叠加浏览器默认提示", () => {
    setup([shape()]);
    for (const name of ["填充","填充：更多选项","线条","阴影","位置","翻转","旋转","对齐","大小","替换形状","快速样式 1"]) {
      expect(button(name).getAttribute("aria-description"),name).toMatch(/.+。$/);
      expect(button(name)).not.toHaveAttribute("title");
    }
  });

  it("样式与排列启动器分别打开面板和自动布局", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("打开样式面板"));
    expect(actions.openPanel).toHaveBeenCalledWith("style");
    const groupOf = (label: string) =>
      screen.getByText(label).closest("div.relative") as HTMLElement;
    expect(groupOf("样式").querySelectorAll(":scope > button")).toHaveLength(1);
    expect(groupOf("排列").querySelectorAll(":scope > button")).toHaveLength(1);
    fireEvent.click(button("自动布局"));
    expect(actions.openLayout).toHaveBeenCalledTimes(1);
    expect(actions.arrange).not.toHaveBeenCalled();
  });

  it("空页禁用自动布局", () => {
    setup([]);
    expect(button("自动布局").hasAttribute("disabled")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 填充 / 线条 / 阴影弹层
// ---------------------------------------------------------------------------

describe("填充弹层", () => {
  it("当前值高亮；每个可用项的请求体", () => {
    const actions = setup([shape({ fill: "#0b5ed7", fill_opacity: 0.8 })]);
    fireEvent.click(button("填充：更多选项"));
    expect(inGroup("主题颜色", "#0b5ed7")).toHaveAttribute("aria-pressed", "true");
    for (const label of ["最近使用颜色", "标准颜色"])
      expect(
        within(screen.getByRole("group", { name: label })).getAllByRole("button"),
      ).toHaveLength(10);
    expect(screen.queryByRole("slider")).toBeNull();
    // 取色：保留透明度；弹层收起；记成上次使用的值
    fireEvent.click(inGroup("主题颜色", "#c0392b"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#c0392b", opacity: 0.8, gradient: null },
      stroke: null,
      ...UNTOUCHED,
    });
    expect(actions.rememberLastUsed).toHaveBeenLastCalledWith({
      fill: { kind: "solid", color: "#c0392b", opacity: 0.8, gradient: null },
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 无填充
    fireEvent.click(button("填充：更多选项"));
    fireEvent.click(menuItem("无填充"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({ fill: NO_FILL }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
  it("「填充选项…」打开右侧样式面板的填充页签", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("填充：更多选项"));
    fireEvent.click(menuItem("填充选项…"));
    expect(actions.openStyleTab).toHaveBeenCalledWith("fill");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("键盘：方向键在可点的项之间循环（跳过置灰的），并且不冒泡到编辑器", () => {
    setup([shape()]);
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    try {
      fireEvent.click(button("填充：更多选项"));
      const first = menu("填充").querySelector<HTMLElement>("[data-palette-chip]")!;
      fireEvent.keyDown(document.activeElement!, { key: "Home" });
      expect(first).toHaveFocus();
      fireEvent.keyDown(first, { key: "ArrowUp" });
      expect(menuItem("填充选项…")).toHaveFocus();
      fireEvent.keyDown(document.activeElement as Element, { key: "ArrowDown" });
      expect(first).toHaveFocus();
      fireEvent.click(button("固定菜单"));
      fireEvent.click(inGroup("主题颜色", "#c0392b"));
      fireEvent.pointerDown(document.body);
      expect(menu("填充")).toBeInTheDocument();
      fireEvent.click(button("取消固定"));
      expect(screen.queryByRole("menu")).toBeNull();
      expect(onWindowKey).not.toHaveBeenCalled();
    } finally {
      window.removeEventListener("keydown", onWindowKey);
    }
  });
});

describe("线条弹层", () => {
  it("连接线：无线条 / 粗细 / 线型 / 透明度 / 两端的箭头，每个可用项的请求体", () => {
    const actions = setup([connector({ stroke: "#0b5ed7" })]);
    fireEvent.click(button("线条：更多选项"));
    expect(inGroup("主题颜色", "#0b5ed7")).toHaveAttribute("aria-pressed", "true");
    fireEvent.mouseMove(menuItem("粗细"));
    expect(inGroup("粗细", "1 pt")).toHaveAttribute("aria-pressed", "true");
    // 粗细：只下发宽度；「上次使用的线条」记回显对象改完的整套
    fireEvent.click(inGroup("粗细", "3 pt"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: { color: null, width: 3, dash: null },
      ...UNTOUCHED,
    });
    expect(actions.rememberLastUsed).toHaveBeenLastCalledWith({
      stroke: { color: "#0b5ed7", width: 3, dash: "solid", opacity: 1 },
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();

    // 线型（四种之外多了长划线、双点划线）
    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("虚线"));
    expect(inGroup("虚线", "实线")).toHaveAttribute("aria-pressed", "true");
    for (const label of ["实线", "虚线", "点线", "点划线", "长划线", "双点划线"]) {
      expect(inGroup("虚线", label)).toBeEnabled();
    }
    fireEvent.click(inGroup("虚线", "长划线"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ stroke: { color: null, width: null, dash: "long_dash" } }),
    );

    // 起点箭头
    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("箭头"));
    expect(inGroup("起点箭头", "无")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(inGroup("起点箭头", "菱形"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: "diamond",
      end_arrow: null,
      connector_kind: null,
      shadow: null,
    });
    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("箭头"));
    expect(inGroup("终点箭头", "三角")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(inGroup("终点箭头", "无"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ begin_arrow: null, end_arrow: "none" }),
    );

    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("粗细"));
    // 自定义粗细
    const custom = screen.getByRole("textbox", { name: "自定义粗细" });
    fireEvent.focus(custom);
    fireEvent.change(custom, { target: { value: "2.5" } });
    fireEvent.blur(custom);
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ stroke: { color: null, width: 2.5, dash: null } }),
    );

    // 无线条
    fireEvent.click(menuItem("无边框"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ stroke: { color: null, width: 0, dash: null } }),
    );

    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("线条选项…"));
    expect(actions.openStyleTab).toHaveBeenCalledWith("line");
  });
  it("混选只回显可编辑线的布线，部分避障点击统一开启", () => {
    const actions = setup([shape(), connector({avoid:false}), connector({id:"b",avoid:true})]);
    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("线型"));
    const avoid = screen.getByRole("menuitemcheckbox", {name:"自动避障"});
    expect(avoid).toHaveAttribute("aria-checked", "mixed");
    fireEvent.click(avoid);
    expect(actions.setStyle).toHaveBeenCalledWith(expect.objectContaining({avoid:true,stroke:null}));
    actions.unmount();
    setup([shape(), connector({ protection: { style: true } as RenderItem["protection"] })]);
    fireEvent.click(button("线条：更多选项"));
    expect(menuItem("箭头")).toBeDisabled();
    expect(menuItem("线型")).toBeDisabled();
  });
  it("不同的端点、倍率和粗细独立回显，锁定对象不参与比较", () => {
    setup([connector({ begin_arrow_scale: 1.5 }), connector({ id: "c2", end_arrow: "none", stroke_width: 2 }),
      connector({ id: "c3", locked: true, begin_arrow: "triangle", end_arrow_scale: 2 })]);
    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("粗细"));
    expect(screen.getByRole("textbox", {name: "自定义粗细"})).toHaveValue("");
    fireEvent.click(menuItem("箭头"));
    expect(inGroup("起点箭头", "无")).toHaveAttribute("aria-pressed","true");
    expect(screen.getByRole("group",{name:"终点箭头"}).querySelector('[aria-pressed=true]')).toBeNull();
    expect(button("100%")).toHaveAttribute("aria-pressed","false");
    fireEvent.click(button("终点"));
    expect(button("100%")).toHaveAttribute("aria-pressed","true");
  });
  it("没有连接线时隐藏箭头，图形在末尾仍按连接线高亮", () => {
    const first = setup([textBox()]);
    fireEvent.click(button("线条：更多选项"));
    expect(screen.queryByRole("group", { name: "起点箭头" })).not.toBeInTheDocument();
    first.unmount();

    setup([connector(), shape({ id: "s2", x: 300 })]);
    fireEvent.click(button("线条：更多选项"));
    fireEvent.click(menuItem("箭头"));
    const end = screen.getByRole("group", { name: "终点箭头" });
    expect(end).toBeInTheDocument();
    expect(inGroup("起点箭头", "无")).toHaveAttribute("aria-pressed","true");
    expect(inGroup("终点箭头", "三角")).toHaveAttribute("aria-pressed","true");
    fireEvent.click(within(end).getByRole("button", { name: "圆形" }));
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });
});

describe("阴影弹层", () => {
  it("无阴影 + 三组各五个预置；当前预置高亮；种类可切换（保留参数）；「阴影选项…」", () => {
    const actions = setup([shape({ shadow: LARGE })]);
    fireEvent.click(button("阴影：更多选项"));
    const directions=["右下阴影","左下阴影","右上阴影","左上阴影","大阴影"];
    const labels = within(menu("阴影")).getAllByRole("button")
      .map(node=>node.getAttribute("aria-label")??node.title);
    expect(labels).toEqual(["固定菜单","无阴影","外阴影",...directions,
      "内阴影",...directions.map(d=>"内阴影 · "+d),
      "透视阴影",...directions.map(d=>"透视阴影 · "+d)]);
    expect(button("大阴影")).toHaveAttribute("aria-pressed", "true");
    expect(button("外阴影")).toHaveAttribute("aria-pressed", "true");

    // 换种类：颜色 / 不透明度 / 模糊 / 偏移都留着，只改种类
    fireEvent.click(button("内阴影"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      ...UNTOUCHED,
      shadow: withShadowKind(LARGE, "inner"),
    });

    fireEvent.click(button("阴影：更多选项"));
    fireEvent.click(button("左上阴影"));
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      ...UNTOUCHED,
      shadow: shadowPresetPatch("topLeft"),
    });
    expect(actions.rememberLastUsed).toHaveBeenLastCalledWith({
      shadow: shadowPresetPatch("topLeft"),
    });
    fireEvent.click(button("阴影：更多选项"));
    fireEvent.click(button("无阴影"));
    expect(actions.setStyle).toHaveBeenLastCalledWith(
      expect.objectContaining({ shadow: { kind: "none" } }),
    );
    fireEvent.click(button("阴影：更多选项"));
    fireEvent.click(menuItem("阴影选项…"));
    expect(actions.openStyleTab).toHaveBeenCalledWith("shadow");
  });

  it("图片与形状按同一规则比较，套用内阴影与透视预设时带上种类", () => {
    const actions=setup(duo({kind:"image",shadow:LARGE??undefined}));
    fireEvent.click(button("阴影：更多选项"));
    expect(button("大阴影")).toHaveAttribute("aria-pressed","false");
    for(const [label,kind] of [["内阴影","inner"],["透视阴影","perspective"]]) {
      fireEvent.click(button(label+" · 左上阴影"));
      expect(actions.setStyle).toHaveBeenLastCalledWith(expect.objectContaining({shadow:{...shadowPresetPatch("topLeft"),shadow_kind:kind}}));
      fireEvent.click(button("阴影：更多选项"));
    }
  });

  it("无阴影和外阴影混选时，预置和种类都不高亮", () => {
    setup(duo({ shadow: LARGE ?? undefined }));
    fireEvent.click(button("阴影：更多选项"));
    expect(within(menu("阴影")).queryAllByRole("button", { pressed: true })).toHaveLength(0);
  });

  it("两种尺寸的外阴影混选时，只高亮共同种类", () => {
    const items = duo({shadow:LARGE});
    items[0] = shape({shadow: LARGE && {...LARGE,size:120}});
    setup(items);
    fireEvent.click(button("阴影：更多选项"));
    const pressed = within(menu("阴影"))
      .getAllByRole("button")
      .filter((node) => node.getAttribute("aria-pressed") === "true");
    expect(pressed.map((node) => node.getAttribute("aria-label"))).toEqual(["外阴影"]);
  });
});

// ---------------------------------------------------------------------------
// 快速样式
// ---------------------------------------------------------------------------

describe("快速样式画廊", () => {
  const thumbs = () => screen.getAllByRole("button", { name: /^快速样式 \d+$/ });
  const pressed = () => thumbs().filter((node) => node.getAttribute("aria-pressed") === "true");

  it("按选择集的类型换套；没选中时置灰", () => {
    const none = setup([]);
    expect(thumbs()).toHaveLength(CATALOG.shape.length);
    for (const node of thumbs()) expect(node).toBeDisabled();
    expect(button("下一组快速样式")).toBeDisabled();
    none.unmount();

    const wired = setup([connector()]);
    expect(thumbs()).toHaveLength(CATALOG.connector.length);
    // 缩略图按真实色值画：连接线类是一段线
    expect(thumbs()[7]?.querySelector("svg line")).not.toBeNull();
    wired.unmount();
  });

  it("文本框类", () => {
    setup([textBox()]);
    expect(thumbs()).toHaveLength(CATALOG.text.length);
  });

  it("缩略图按真实色值画：渐变的那套带渐变定义，单色是实色", () => {
    setup([shape()]);
    const gradient = thumbs()[8]?.querySelector("svg") as SVGSVGElement;
    expect(gradient.querySelector("linearGradient stop")).toHaveAttribute("stop-color", "#8fc7ff");
    const solid = thumbs()[4]?.querySelector("svg rect") as SVGRectElement;
    expect(solid).toHaveAttribute("fill", "#4892ff");
    expect(solid).toHaveAttribute("stroke", "#0b5ed7");
  });

  it("套用：填充、线条、文字色一次下发（一步撤销），并记成上次使用的值", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("快速样式 5"));
    expect(actions.setStyle).toHaveBeenCalledTimes(1);
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: SOLID.fill,
      stroke: strokePatch(SOLID.stroke),
      begin_arrow: null,
      end_arrow: null,
      text_color: "#ffffff",
      connector_kind: null,
      shadow: null,
    });
    expect(actions.rememberLastUsed).toHaveBeenLastCalledWith({
      fill: SOLID.fill,
      stroke: strokePatch(SOLID.stroke),
    });
  });

  it("连接线类：只管线条与两端的箭头", () => {
    const actions = setup([connector()]);
    fireEvent.click(button("快速样式 8"));
    const double = CATALOG.connector[7];
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: NO_FILL,
      stroke: strokePatch(double.stroke),
      begin_arrow: "triangle",
      end_arrow: "triangle",
      text_color: "#191919",
      connector_kind: null,
      shadow: null,
    });
  });

  it("当前套高亮（填充与线条都对上才算）", () => {
    const matched = setup([shape({ fill: "#4892ff", stroke: "#0b5ed7" })]);
    expect(pressed().map((node) => node.getAttribute("aria-label"))).toEqual(["快速样式 5"]);
    matched.unmount();
    setup([shape({ fill: "#4892ff", stroke: "#191919" })]);
    expect(pressed()).toHaveLength(0);
  });

  it("预设多于一屏才有滚动箭头：一次滚一组，两头到头就置灰", () => {
    setup([shape()]);
    const track = button("快速样式 1").parentElement as HTMLElement;
    Object.defineProperty(track, "scrollWidth", { configurable: true, get: () => 1080 });
    Object.defineProperty(track, "clientWidth", { configurable: true, get: () => 280 });
    Object.defineProperty(track, "scrollLeft", { configurable: true, writable: true, value: 0 });
    const original = HTMLElement.prototype.scrollBy;
    HTMLElement.prototype.scrollBy = function mock(this: HTMLElement, options: ScrollToOptions) {
      this.scrollLeft += options.left ?? 0;
      this.dispatchEvent(new Event("scroll"));
    } as typeof HTMLElement.prototype.scrollBy;
    try {
      expect(button("上一组快速样式")).toBeDisabled();
      fireEvent.click(button("下一组快速样式"));
      // 一屏 = 7 × (32 + 8)
      expect(track.scrollLeft).toBe(280);
      expect(button("上一组快速样式")).toBeEnabled();
      expect(button("下一组快速样式")).toBeEnabled();
      // 滚到底
      track.scrollLeft = 800;
      fireEvent.scroll(track);
      expect(button("下一组快速样式")).toBeDisabled();
    } finally {
      HTMLElement.prototype.scrollBy = original;
    }
  });

  it("预设不超过一屏：滚动箭头置灰", () => {
    setup([shape()], {
      quickStyles: { shape: CATALOG.shape.slice(0, 7), connector: [], text: [] },
    });
    expect(button("上一组快速样式")).toBeDisabled();
    expect(button("下一组快速样式")).toBeDisabled();
  });

  it("目录还没取到：画廊空着", () => {
    setup([shape()], { quickStyles: null });
    expect(screen.queryAllByRole("button", { name: /^快速样式 \d+$/ })).toHaveLength(0);
    expect(button("下一组快速样式")).toBeDisabled();
  });
});

// ---------------------------------------------------------------------------
// 排列
// ---------------------------------------------------------------------------

describe("排列 · 位置 / 翻转 / 旋转 / 替换形状", () => {
  it("位置：置于顶层 / 置于底层 / 上移一层 / 下移一层，带图标与快捷键提示", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("位置"));
    const entries = within(menu("位置")).getAllByRole("menuitem");
    expect(entries.map((node) => node.textContent)).toEqual(["置于顶层","置于底层","上移一层","下移一层"]);
    expect(entries.map((node) => node.title)).toEqual([
      "置于顶层 Ctrl+Shift+]",
      "置于底层 Ctrl+Shift+[",
      "上移一层 Ctrl+]",
      "下移一层 Ctrl+[",
    ]);
    for (const entry of entries)
      expect(entry.querySelector("svg"), entry.textContent ?? "").not.toBeNull();
    fireEvent.click(menuItem(/^置于底层/));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "reorder", order: "to_back" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(button("位置"));
    fireEvent.click(menuItem(/^上移一层/));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "reorder", order: "forward" });
  });

  it("翻转：水平 / 垂直，带图标与快捷键提示", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("翻转"));
    const mirrors = within(menu("翻转")).getAllByRole("menuitem");
    expect(mirrors.map((el) => el.title)).toEqual([
      "水平翻转 Ctrl+Shift+H",
      "垂直翻转 Ctrl+Shift+V",
    ]);
    expect(mirrors.every((el) => el.querySelector("svg"))).toBe(true);
    fireEvent.click(menuItem(/^垂直翻转/));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "flip", horizontal: false });
    fireEvent.click(button("翻转"));
    fireEvent.click(menuItem(/^水平翻转/));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "flip", horizontal: true });
  });

  it("旋转：顺时针 / 逆时针 90°", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("旋转"));
    fireEvent.click(menuItem(/^顺时针旋转 90°/));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "rotate", degrees: 90 });
    fireEvent.click(button("旋转"));
    fireEvent.click(menuItem(/^逆时针旋转 90°/));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "rotate", degrees: -90 });
  });

  it("角度盘与数值框在旋转弹层内直接设置角度", () => {
    const actions = setup([shape({ rotation: 30 })]);
    fireEvent.click(button("旋转"));
    const control = screen.getByRole("slider", { name: "角度盘" });
    expect(control).toHaveAttribute("aria-valuenow", "30");
    fireEvent.keyDown(control, { key: "ArrowRight", shiftKey: true });
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_rotation", degrees: 45 });
    const degrees = screen.getByRole("textbox", { name: "角度" });
    fireEvent.change(degrees, { target: { value: "-35.5" } });
    fireEvent.blur(degrees);
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_rotation", degrees: -35.5 });
    expect(menu("旋转")).toBeInTheDocument();
  });

  it("替换形状：选中的是图形时打开符号选择器", () => {
    setup([shape()]);
    fireEvent.click(button("替换形状"));
    expect(menu("替换形状").querySelector("[data-symbol-picker]")).not.toBeNull();
  });
});

describe("排列 · 组合 / 锁定", () => {
  it("组合是分离按钮：主体直接组合；弹层两项按状态置灰", () => {
    const actions = setup(duo());
    const main = button("组合");
    expect(main).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(main);
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "group" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(button("组合：更多选项"));
    expect(menuItem("组合")).toBeEnabled();
    expect(menuItem("取消组合")).toBeDisabled();
    fireEvent.click(menuItem("组合"));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "group" });
  });

  it("已成组：主区是「取消组合」并高亮；弹层里「取消组合」是当前项、「组合」置灰", () => {
    const actions = setup(grouped());
    const main = button("取消组合");
    expect(main).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(main);
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "ungroup" });
    fireEvent.click(button("取消组合：更多选项"));
    expect(menuItem("组合")).toBeDisabled();
    expect(menuItem("取消组合")).toHaveAttribute("aria-current", "true");
    fireEvent.click(menuItem("取消组合"));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "ungroup" });
  });

  it("锁定：主体在锁定 / 解除锁定之间切换并高亮；下拉里带保护清单（详见 ProtectionList 测试）", () => {
    const actions = setup([shape()]);
    expect(button("锁定")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("锁定"));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "lock" });
    fireEvent.click(button("锁定：更多选项"));
    expect(menuItem("锁定")).toBeEnabled();
    expect(menuItem("解除锁定")).toBeDisabled();
    // 保护清单就在这个下拉里：没带文字的图形不出现「阻止编辑文本」，也没选连接线就没有起点 / 终点
    const lockMenu = menu("锁定");
    expect(within(lockMenu).getByRole("menuitemcheckbox", { name: "锁定宽度" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    expect(
      within(lockMenu).queryByRole("menuitemcheckbox", { name: "锁定起点" }),
    ).not.toBeInTheDocument();
    expect(
      within(lockMenu).queryByRole("menuitemcheckbox", { name: "阻止编辑文本" }),
    ).not.toBeInTheDocument();
  });

  it("已锁定：主区是「解除锁定」并高亮；弹层里「解除锁定」可点", () => {
    const actions = setup([shape({ locked: true })]);
    expect(button("解除锁定")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(button("解除锁定：更多选项"));
    expect(menuItem("锁定")).toBeDisabled();
    expect(menuItem("解除锁定")).toBeEnabled();
    fireEvent.click(menuItem("解除锁定"));
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "unlock" });
  });

  it("一部分锁定：主区是「锁定」，弹层两项都可点", () => {
    setup(duo({ locked: true }));
    expect(button("锁定")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(button("锁定：更多选项"));
    expect(menuItem("锁定")).toBeEnabled();
    expect(menuItem("解除锁定")).toBeEnabled();
  });
});

describe("排列 · 对齐与分布", () => {
  /** 弹层里的三组：对齐 / 等距分布 / 间距。 */
  const sections = () =>
    within(menu("对齐"))
      .getAllByRole("group")
      .map((node) => within(node));

  it("对齐到选区至少两个单元、分布至少三个；相对页面的对齐单个元素也能用", () => {
    const single = setup([shape()]);
    fireEvent.click(button("对齐"));
    const [align, distribute, spacing] = sections();
    expect(align.getAllByRole("menuitem").map((node) => node.getAttribute("aria-label"))).toEqual([
      "左对齐",
      "水平居中",
      "右对齐",
      "上对齐",
      "垂直居中",
      "底部对齐",
    ]);
    expect(screen.getByRole("checkbox", { name: "相对页面" })).toBeChecked();
    for (const node of distribute.getAllByRole("menuitem")) expect(node).toBeDisabled();
    for (const field of spacing.getAllByRole("textbox")) expect(field).toBeDisabled();
    expect(screen.getByRole("checkbox", { name: "相对页面" })).toBeDisabled();
    for (const node of align.getAllByRole("menuitem")) expect(node).toBeEnabled();
    for (const node of distribute.getAllByRole("menuitem")) expect(node).toBeDisabled();
    fireEvent.click(align.getByRole("menuitem", { name: "底部对齐" }));
    expect(single.arrange).toHaveBeenLastCalledWith({
      kind: "align",
      alignment: "bottom",
      target: "page",
    });
    single.unmount();

    const pair = setup(duo());
    fireEvent.click(button("对齐"));
    const [alignTwo, distributeTwo, pairSpacing] = sections();
    for (const node of alignTwo.getAllByRole("menuitem")) expect(node).toBeEnabled();
    for (const node of distributeTwo.getAllByRole("menuitem")) expect(node).toBeDisabled();
    const horizontal = pairSpacing.getByRole("textbox", { name: "横向间距" });
    fireEvent.change(horizontal, { target: { value: "25.4" } });
    fireEvent.blur(horizontal);
    expect(pair.arrange).toHaveBeenLastCalledWith({ kind: "set_gap", axis: "horizontal", gap: 72 });

    fireEvent.click(alignTwo.getByRole("menuitem", { name: "水平居中" }));
    expect(pair.arrange).toHaveBeenLastCalledWith({
      kind: "align",
      alignment: "center",
      target: "selection",
    });
    pair.unmount();

    // 成组的两个图形是一个单元：对齐到选区不可用；组 + 散的图形是两个单元
    const asGroup = setup(grouped());
    fireEvent.click(button("对齐"));
    for (const node of sections()[0].getAllByRole("menuitem")) expect(node).toBeEnabled();
    fireEvent.click(sections()[0].getByRole("menuitem", { name: "垂直居中" }));
    expect(asGroup.arrange).toHaveBeenCalledWith({ kind: "align", alignment: "middle", target: "page" });
    asGroup.unmount();
  });

  it("固定菜单保留本次的单位、精确度和相对页面选项，重新打开才恢复默认", () => {
    setup(duo());
    const relative = () => screen.getByRole("checkbox", { name: "相对页面" });
    const unit = () => screen.getByRole("combobox", { name: "单位" });
    const precision = () => screen.getByRole("combobox", { name: "精确度" });
    fireEvent.click(button("对齐"));
    fireEvent.click(relative());
    fireEvent.click(button("固定菜单"));
    expect(relative()).toBeChecked();
    fireEvent.click(button("取消固定"));
    fireEvent.click(button("对齐"));
    expect(relative()).not.toBeChecked();
    fireEvent.click(button("对齐"));
    fireEvent.click(button("大小"));
    fireEvent.change(unit(), { target: { value: "pt" } });
    fireEvent.change(precision(), { target: { value: "4" } });
    fireEvent.click(button("固定菜单"));
    expect(unit()).toHaveValue("pt");
    expect(precision()).toHaveValue("4");
    fireEvent.click(button("取消固定"));
    fireEvent.click(button("大小"));
    expect(unit()).toHaveValue("mm");
    expect(precision()).toHaveValue("2");
  });

  it("按保护轴分别判断对齐、指定间距和分布，容器成员不占独立位置", () => {
    const items = [shape({protection: {x: true} as RenderItem["protection"]}), shape({id:"second"}), shape({id:"third"})];
    const first = setup(items);
    fireEvent.click(button("对齐"));
    expect(menuItem("水平等间距")).toBeDisabled();
    expect(menuItem("垂直等间距")).toBeEnabled();
    expect(screen.getByRole("textbox",{name:"横向间距"})).toBeEnabled();
    first.unmount();
    setup(items,{selection: {arrange_count:1}});
    fireEvent.click(button("对齐"));
    expect(screen.getByRole("checkbox",{name:"相对页面"})).toBeChecked();
    expect(menuItem("垂直等间距")).toBeDisabled();
    expect(screen.getByRole("textbox",{name:"横向间距"})).toBeDisabled();
  });

  it("三个单元按基准线或间隙等距，可切换为相对页面", () => {
    const actions = setup([shape(), shape({ id: "s2", x: 300 }), shape({ id: "s3", x: 500 })]);
    fireEvent.click(button("对齐"));
    const distribute = sections()[1];
    expect(
      distribute.getAllByRole("menuitem").map((node) => node.getAttribute("aria-label")),
    ).toEqual([
      "垂直等间距",
      "垂直等间距（以上边线为基准）",
      "垂直等间距（以中线为基准）",
      "垂直等间距（以下边线为基准）",
      "水平等间距",
      "水平等间距（以左边线为基准）",
      "水平等间距（以中线为基准）",
      "水平等间距（以右边线为基准）",
    ]);
    fireEvent.click(distribute.getByRole("menuitem", { name: "水平等间距（以左边线为基准）" }));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "distribute",
      axis: "horizontal",
      basis: "start",
      target: "selection",
    });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    fireEvent.click(button("对齐"));
    fireEvent.click(sections()[1].getByRole("menuitem", { name: "垂直等间距（以下边线为基准）" }));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "distribute",
      axis: "vertical",
      basis: "end",
      target: "selection",
    });
    // 相对整页：第一个贴页面起点、最后一个贴终点（六种基准边同样可选）
    fireEvent.click(button("对齐"));
    fireEvent.click(screen.getByRole("checkbox", { name: "相对页面" }));
    const pageDistribute = sections()[1];
    expect(pageDistribute.getAllByRole("menuitem")).toHaveLength(8);
    fireEvent.click(pageDistribute.getByRole("menuitem", { name: "水平等间距（以左边线为基准）" }));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "distribute",
      axis: "horizontal",
      basis: "start",
      target: "page",
    });
    fireEvent.click(button("对齐"));
    fireEvent.click(sections()[1].getByRole("menuitem", { name: "垂直等间距" }));
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "distribute",
      axis: "vertical",
      target: "selection",
    });
  });
});

describe("排列 · 大小弹层", () => {
  const commit = (label: string, value: string) => {
    const input = screen.getByRole("textbox", { name: label });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter" });
  };

  it("纵横比受保护时显示锁定，不能用面板解锁", () => {
    setup([shape({protection: {aspect: true} as RenderItem["protection"]})]);
    fireEvent.click(button("大小"));
    expect(menuItem("锁定纵横比")).toHaveAttribute("aria-pressed", "true");
    expect(menuItem("锁定纵横比")).toBeDisabled();
  });

  it("局部选格回显整表尺寸和位置，不能通过工具栏拆散表格", () => {
    setup([shape({group_id: "table", table_cell:{row:1,col:1,widths:[90],heights:[36]}})], {
      selection: { group_actions: [false, false], table_metrics: [{ x: 80, y: 92 }, 180, 72], arrange_center: { x: 170, y: 128 } },
    });
    expect(button("组合")).toBeDisabled();
    fireEvent.click(button("大小"));
    fireEvent.change(screen.getByRole("combobox", { name: "单位" }), { target: { value: "pt" } });
    expect(screen.getByRole("textbox", { name: "宽度" })).toHaveValue("180");
    expect(screen.getByRole("textbox", { name: "高度" })).toHaveValue("72");
    expect(screen.getByRole("textbox", { name: "X" })).toHaveValue("170");
    expect(screen.getByRole("textbox", { name: "Y" })).toHaveValue("128");
  });

  it("回显：宽高与角度取回显对象（选择集末尾），位置取选区外接框的中心", () => {
    const actions = setup(duo({ x: 300, y: 240, rotation: 30 }));
    fireEvent.click(button("大小"));
    expect(screen.getByRole("textbox", { name: "宽度" })).toHaveValue("42.33");
    fireEvent.change(screen.getByRole("combobox", { name: "单位" }), { target: { value: "pt" } });
    expect(screen.getByRole("textbox", { name: "宽度" })).toHaveValue("120");
    fireEvent.blur(screen.getByRole("textbox", { name: "宽度" }));
    expect(actions.arrange).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "高度" })).toHaveValue("80");
    expect(screen.getByRole("textbox", { name: "角度" })).toHaveValue("30");
    expect(screen.getByRole("textbox", { name: "X" })).toHaveValue("260");
    expect(screen.getByRole("textbox", { name: "Y" })).toHaveValue("140");
    expect(within(menu("大小")).getByRole("group", { name: "大小 (pt)" })).toBeInTheDocument();
    expect(within(menu("大小")).getByRole("group", { name: "中心位置" })).toBeInTheDocument();
    expect(within(menu("大小")).getByRole("group", { name: "旋转" })).toBeInTheDocument();
  });

  it("改宽 / 高 / 位置 / 角度走各自的排列动作（不锁定纵横比时只下发改的那一维）", () => {
    const actions = setup([shape()]);
    fireEvent.click(button("大小"));
    fireEvent.change(screen.getByRole("combobox", { name: "单位" }), { target: { value: "pt" } });
    commit("宽度", "200.5");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_size", keep_ratio: false, width: 200.5 });
    commit("高度", "0");
    // 收到下限 1
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_size", keep_ratio: false, height: 1 });
    commit("X", "250");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_center", x: 250 });
    commit("Y", "120");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_center", y: 120 });
    commit("角度", "45");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "set_rotation", degrees: 45 });
    // 弹层不收（可以连续改）
    expect(menu("大小")).toBeInTheDocument();
  });

  it("锁定纵横比：开关记到编辑器，改一维时带上 keep_ratio", () => {
    const locked = setup([shape()], { keepRatio: true });
    fireEvent.click(button("大小"));
    expect(menuItem("锁定纵横比")).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("combobox", { name: "单位" }), { target: { value: "pt" } });
    commit("宽度", "240");
    expect(locked.arrange).toHaveBeenLastCalledWith({
      kind: "set_size",
      width: 240,
      keep_ratio: true,
    });
    locked.unmount();

    const loose = setup([shape()]);
    fireEvent.click(button("大小"));
    expect(menuItem("锁定纵横比")).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(menuItem("锁定纵横比"));
    expect(loose.setKeepRatio).toHaveBeenCalledWith(true);
  });

  it("多选启用「相同大小 / 等宽 / 等高 / 相同角度」，单个元素置灰", () => {
    const single = setup([shape()]);
    fireEvent.click(button("大小"));
    expect(menuItem("相同大小")).toBeDisabled();
    single.unmount();

    const actions = setup(duo());
    fireEvent.click(button("大小"));
    for (const [label, what] of [
      ["相同大小", "size"],
      ["等宽", "width"],
      ["等高", "height"],
      ["相同角度", "angle"],
    ] as const) {
      fireEvent.click(menuItem(label));
      expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "make_same", what });
      if (what !== "angle") fireEvent.click(button("大小"));
    }
  });
});
