import { beforeAll, describe, expect, it, vi } from "vitest";

import { tidyMenuRows, type ContextMenuEntry } from "@/components/ui/ContextMenu";
import type { PageAction } from "@/lib/types/bindings/PageAction";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import { DEFAULT_VIEW } from "@/lib/editorActions";
import i18n from "@/i18n";

import {
  buildCanvasMenu,
  buildElementMenu,
  buildPageMenu,
  type CanvasMenuActions,
  type ElementMenuActions,
  type Translate,
} from "./contextMenus";

type Row = Exclude<ContextMenuEntry, false | null | undefined | { kind: "separator" }>;

const t: Translate = i18n.t;
const at = { x: 300, y: 200 };

/** 展平后的项（去掉条件项与分隔线）。 */
const rowsOf = (entries: ContextMenuEntry[]): Row[] =>
  tidyMenuRows(entries).filter((row): row is Row => row.kind !== "separator");
const idsOf = (entries: ContextMenuEntry[]) => rowsOf(entries).map((row) => row.id);
const labelsOf = (entries: ContextMenuEntry[]) => rowsOf(entries).map((row) => row.label);
const byId = (entries: ContextMenuEntry[], id: string) => {
  const row = rowsOf(entries).find((candidate) => candidate.id === id);
  if (!row) throw new Error(`菜单里没有 ${id}：${idsOf(entries).join(", ")}`);
  return row;
};
const pick = (entries: ContextMenuEntry[], id: string) => {
  const row = byId(entries, id);
  if (row.kind === "submenu") throw new Error(`${id} 不是可以点的项`);
  row.onPick?.();
};
const disabledIds = (entries: ContextMenuEntry[]) =>
  rowsOf(entries)
    .filter((row) => row.disabled)
    .map((row) => row.id);

const item = (
  id: string,
  kind: RenderItem["kind"],
  extra: Partial<RenderItem> = {},
): RenderItem => ({
  id,
  kind,
  x: 0,
  y: 0,
  width: 120,
  height: 80,
  rotation: 0,
  flip_h: false,
  flip_v: false,
  path: null,
  marker_path: null,
  detail_path: null,
  fill: null,
  gradient: null,
  fill_opacity: 1,
  stroke_opacity: 1,
  locked: false,
  group_id: null,
  text_style: null,
  stroke: "#191919",
  stroke_width: 1,
  stroke_dasharray: null,
  dash: "solid",
  shadow: null,
  shape: null,
  stencil: null,
  connector_kind: null,
  begin_arrow: null,
  end_arrow: null,
  text: [],
  raw_text: null,
  ends: [],
  text_box: { min_x: 0, min_y: 0, max_x: 120, max_y: 80 },
  ...extra,
});

const sceneWith = (
  items: RenderItem[],
  selection: (Partial<NonNullable<SceneDto["selection"]>> & { ids: string[] }) | null,
): SceneDto =>
  ({
    doc: {
      id: "d",
      title: "",
      page_count: 1,
      active_page: 0,
      can_undo: false,
      can_redo: false,
      dirty: false,
      can_paste: false,
    },
    page: {
      id: "p",
      name: "页面-1",
      index: 0,
      width: 842,
      height: 595,
      background: null,
      auto_expand: false,
    },
    items,
    selection: selection && {
      geometry: {},
      resizable: true,
      all_locked: false,
      grouped: false,
      ...selection,
    },
    marquee: null,
    guides: [],
    pages: [],
    glue_points: [],
    waypoints: [],
    text_defaults: {},
    content_bounds: null,
  }) as unknown as SceneDto;

const rect = item("a", "shape");
const symbols = [
  {
    category: "basic",
    name: "",
    symbols: [
      { id: "rectangle", name: "", width: 120, height: 80, path: "", details: "", filled: true },
      { id: "ellipse", name: "", width: 120, height: 80, path: "", details: "", filled: true },
    ],
  },
  {
    category: "pack/demo",
    name: "演示包",
    symbols: [
      {
        id: "pack/demo/gear",
        name: "齿轮",
        width: 50,
        height: 50,
        path: "",
        details: "",
        filled: true,
      },
    ],
  },
];

function elementActions(extra: Partial<ElementMenuActions> = {}) {
  const actions: ElementMenuActions = {
    clipboard: vi.fn(),
    pasteAt: vi.fn(),
    openPasteSpecial: vi.fn(),
    remove: vi.fn(),
    editText: vi.fn(),
    arrange: vi.fn(),
    setStyle: vi.fn(),
    openPanel: vi.fn(),
    symbols,
    ...extra,
  };
  return actions;
}

const elementMenu = (
  items: RenderItem[],
  selection: Parameters<typeof sceneWith>[1],
  options: Partial<{ canPaste: boolean; mod: "⌘" | "Ctrl" }> & {
    actions?: Partial<ElementMenuActions>;
  } = {},
) =>
  buildElementMenu({
    scene: sceneWith(items, selection),
    canPaste: options.canPaste ?? false,
    at,
    mod: options.mod ?? "⌘",
    t,
    actions: elementActions(options.actions),
  });

describe("buildElementMenu · 出项", () => {
  it("多选可以打开自动布局", () => {
    const openLayout = vi.fn();
    const rows = elementMenu(
      [rect, item("b", "text")],
      { ids: ["a", "b"] },
      { actions: { openLayout } },
    );
    pick(rows, "layout");
    expect(openLayout).toHaveBeenCalled();
  });
  it("分散重叠只发 spread、不重排", () => {
    const arrange = vi.fn();
    const rows = elementMenu(
      [rect, item("b", "text")],
      { ids: ["a", "b"] },
      { actions: { arrange } },
    );
    pick(rows, "spread");
    expect(arrange).toHaveBeenCalledWith({ kind: "spread" });
    // 画布空白处的右键菜单也有它：没选东西时按整页算
    const canvas = canvasMenu();
    pick(canvas.entries, "spread");
    expect(canvas.actions.arrange).toHaveBeenCalledWith({ kind: "spread" });
  });
  it("布局容器的右键菜单有子项排布子菜单，照现状打勾", () => {
    const arrange = vi.fn();
    const scene = sceneWith([rect], {
      ids: ["a"],
      auto_members: true,
      child_layout: { kind: "row", gap: 16 },
    });
    const rows = buildElementMenu({
      scene,
      canPaste: false,
      at,
      mod: "⌘",
      t,
      actions: elementActions({ arrange }),
    });
    const menu = byId(rows, "child-layout");
    if (menu.kind !== "submenu") throw Error("submenu");
    const items = rowsOf(menu.items);
    expect(items.map((i) => i.id)).toEqual([
      "child-layout-row",
      "child-layout-column",
      "child-layout-grid",
      "child-layout-none",
    ]);
    expect(items.filter((i) => i.kind === "checkbox" && i.checked).map((i) => i.id)).toEqual([
      "child-layout-row",
    ]);
    pick(menu.items, "child-layout-grid");
    expect(arrange).toHaveBeenCalledWith({
      kind: "set_child_layout",
      layout: { kind: "grid", columns: 3, gap: 16 },
    });
    pick(menu.items, "child-layout-none");
    expect(arrange).toHaveBeenCalledWith({ kind: "set_child_layout", layout: null });
    // 不是布局容器就没有这个子菜单
    expect(idsOf(elementMenu([rect], { ids: ["a"] }))).not.toContain("child-layout");
  });
  it("本地任务只在对象匹配时可用", () => {
    const openAi = vi.fn();
    const submenu = byId(elementMenu([rect], { ids: ["a"] }, { actions: { openAi } }), "local-ai");
    if (submenu.kind !== "submenu") throw Error("submenu");
    expect(disabledIds(submenu.items)).toContain("ai-ocr");
    pick(submenu.items, "ai-analyze");
    expect(openAi).toHaveBeenCalledWith("analyze");
  });

  it("「局部修改」只在选区里的代码图真能局部改时可点：只选连接线、锁定的成员、非流程图都置灰", () => {
    const editSelectionDisabled = (selection: Record<string, unknown>) => {
      const submenu = byId(
        elementMenu([rect], { ids: ["a"], ...selection }, { actions: { openAi: vi.fn() } }),
        "local-ai",
      );
      if (submenu.kind !== "submenu") throw Error("submenu");
      return disabledIds(submenu.items).includes("ai-edit_selection");
    };
    // 引擎没说能改（不在代码图里 / 那张图不是流程图）：置灰
    expect(editSelectionDisabled({ mermaid_source: "flowchart TD\n  a-->b" })).toBe(true);
    // 只选连接线、选了锁定或受保护的成员：引擎明说不能改
    expect(
      editSelectionDisabled({ mermaid_source: "flowchart TD\n  a-->b", local_edit: false }),
    ).toBe(true);
    expect(
      editSelectionDisabled({ mermaid_source: "flowchart TD\n  a-->b", local_edit: true }),
    ).toBe(false);
  });
  beforeAll(async () => {
    await i18n.changeLanguage("zh");
  });

  it("右键按原来选中的对象发送至图层、打开数据属性或导出", () => {
    const scene = sceneWith([rect], { ids: ["a"] });
    scene.page.layers = [
      { id: null, name: "", visible: true, locked: false, active: true, view_hidden: false },
      { id: "b", name: "标注", visible: true, locked: false, active: false, view_hidden: false },
      { id: "c", name: "参考", visible: false, locked: false, active: false, view_hidden: false },
      { id: "d", name: "背景", visible: true, locked: true, active: false, view_hidden: false },
    ];
    const actions = elementActions({ moveToLayer: vi.fn(), openExport: vi.fn() });
    const menu = buildElementMenu({ scene, canPaste: false, at, mod: "⌘", t, actions });
    const move = byId(menu, "send-to-layer");
    if (move.kind !== "submenu") throw new Error();
    expect(labelsOf(move.items)).toEqual(["背景", "参考", "标注", "默认图层"]);
    expect(disabledIds(move.items)).toEqual(["layer-id-d", "layer-id-c"]);
    pick(move.items, "layer-id-b");
    expect(actions.moveToLayer).toHaveBeenCalledWith("b", ["a"]);
    pick(menu, "shape-data");
    expect(actions.openPanel).toHaveBeenCalledWith("properties");
    pick(menu, "export-selection");
    expect(actions.openExport).toHaveBeenCalledWith("image", "selection");
  });

  it("空选区不出菜单", () => {
    expect(elementMenu([rect], null)).toEqual([]);
  });

  it("单个图形：剪贴板 / 编辑文字 / 排列 / 层级 / 替换形状 / 锁定 / 形状格式", () => {
    const menu = elementMenu([rect], { ids: ["a"] });
    expect(idsOf(menu)).toEqual([
      "cut",
      "copy",
      "paste",
      "delete",
      "edit-text",
      "spread",
      "group",
      "align",
      "flip",
      "rotate",
      "reorder-to_front",
      "reorder-to_back",
      "reorder-forward",
      "reorder-backward",
      "replace-shape",
      "lock",
      "shape-data",
      "format",
    ]);
    // 快捷键提示按平台格式化
    expect(byId(menu, "cut")).toMatchObject({ label: "剪切", shortcut: "⌘X" });
    expect(byId(menu, "copy")).toMatchObject({ shortcut: "⌘C" });
    expect(byId(menu, "paste")).toMatchObject({ shortcut: "⌘V", disabled: true });
    expect(byId(menu, "delete")).toMatchObject({ label: "删除", shortcut: "⌫" });
    // 单个元素直接对齐到页面。
    expect(disabledIds(menu)).toEqual(["paste", "group"]);
    const windows = elementMenu([rect], { ids: ["a"] }, { mod: "Ctrl", canPaste: true });
    expect(byId(windows, "copy")).toMatchObject({ shortcut: "Ctrl+C" });
    expect(byId(windows, "delete")).toMatchObject({ shortcut: "Backspace" });
    expect(byId(windows, "paste").disabled).toBe(false);
  });

  it("多选：删除带数量，组合与对齐可用，没有编辑文字和替换形状", () => {
    const menu = elementMenu([rect, item("b", "shape"), item("c", "text")], {
      ids: ["a", "b", "c"],
    });
    expect(byId(menu, "delete")).toMatchObject({ label: "删除 (3)" });
    expect(idsOf(menu)).not.toContain("edit-text");
    expect(idsOf(menu)).not.toContain("replace-shape");
    expect(disabledIds(menu)).toEqual(["paste"]);
  });

  it("只有连接线：追加线型 / 箭头子菜单，翻转禁用，不出替换形状", () => {
    const line = item("c", "connector", {
      connector_kind: "orthogonal",
      begin_arrow: "none",
      end_arrow: "triangle",
    });
    const menu = elementMenu([line], { ids: ["c"] });
    const style = byId(menu, "connector-style");
    expect(style).toMatchObject({ label: "线型 / 箭头" });
    expect(idsOf(menu)).toContain("edit-text");
    expect(idsOf(menu)).not.toContain("replace-shape");
    expect(byId(menu, "flip").disabled).toBe(true);
    if (style.kind !== "submenu") throw new Error("应是子菜单");
    const kinds = rowsOf(style.items);
    expect(kinds.map((row) => [row.id, row.kind === "checkbox" && row.checked])).toEqual([
      ["connector-kind-orthogonal", true],
      ["connector-kind-curved", false],
      ["connector-kind-straight", false],
      ["begin-arrow", false],
      ["end-arrow", false],
    ]);
  });

  it("样式保护与文字保护分开判断，多选可改一条线就能调整线型", () => {
    const line = item("c", "connector", {
      protection: { style: true } as RenderItem["protection"],
    });
    const menu = elementMenu([line], { ids: ["c"] });
    expect(byId(menu, "connector-style").disabled).toBe(true);
    expect(byId(menu, "edit-text").disabled).toBe(false);
    const second = item("b", "connector", {
      protection: { text: true } as RenderItem["protection"],
    });
    expect(byId(elementMenu([second], { ids: ["b"] }), "edit-text").disabled).toBe(true);
    const both = elementMenu([line, second], { ids: ["c", "b"] });
    expect(byId(both, "connector-style").disabled).toBe(false);
    expect(idsOf(elementMenu([item("p", "image")], { ids: ["p"] }))).not.toContain("edit-text");
  });

  it("同端线按引擎计数提供三档间距，手动线可重置", () => {
    const actions = elementActions();
    const line = item("c", "connector");
    const menu = elementMenu([line], { ids: ["c"], parallel_count: 3 }, { actions });
    const group = byId(menu, "separate-lines");
    if (group.kind !== "submenu") throw new Error("应是子菜单");
    expect(group.label).toBe("分开同端连线 (3)");
    expect(labelsOf(group.items)).toEqual(["间距 8 pt", "间距 16 pt", "间距 24 pt"]);
    pick(group.items, "separate-lines-16");
    expect(actions.arrange).toHaveBeenCalledWith({ kind: "separate_lines", spacing: 16 });
    const reset = elementMenu([line], { ids: ["c"], can_reset_route: true }, { actions });
    expect(idsOf(reset)).not.toContain("separate-lines");
    pick(reset, "reset-route");
    expect(actions.arrange).toHaveBeenCalledWith({ kind: "reset_route" });
    expect(idsOf(elementMenu([line], { ids: ["c"] }))).not.toContain("reset-route");
  });

  it("只选了文本框：翻转禁用", () => {
    const menu = elementMenu([item("t", "text")], { ids: ["t"] });
    expect(byId(menu, "flip").disabled).toBe(true);
    expect(idsOf(menu)).not.toContain("connector-style");
  });

  it("没有可移除目标时仍能复制，不能剪切或删除", () => {
    const menu = elementMenu([rect], { ids: ["a"], can_remove: false });
    expect(byId(menu, "copy").disabled).toBe(false);
    expect(byId(menu, "cut").disabled).toBe(true);
    expect(byId(menu, "delete").disabled).toBe(true);
  });

  it("混选时两种锁定操作都可用，快捷键只对应加锁，不能解除图层锁", () => {
    const locked = item("b", "shape", { locked: true });
    const layer = item("c", "shape", { locked: true, layer_locked: true });
    const mixed = elementMenu([rect, locked, layer], { ids: ["a", "b", "c"] });
    expect(byId(mixed, "lock")).toMatchObject({ disabled: false, shortcut: "⌘L" });
    expect(byId(mixed, "unlock")).toMatchObject({
      disabled: false,
      shortcut: undefined,
      icon: "unlock",
    });
    expect(idsOf(elementMenu([rect, layer], { ids: ["a", "c"] }))).not.toContain("unlock");
    const single = elementMenu([layer], { ids: ["c"], all_locked: true });
    expect(byId(single, "unlock").disabled).toBe(true);
  });

  it("全部锁定：剪切 / 复制 / 删除 / 排列各项禁用，「解除锁定」可用", () => {
    const menu = elementMenu([rect, item("b", "shape"), item("c", "text")], {
      ids: ["a", "b", "c"],
      all_locked: true,
    });
    expect(disabledIds(menu)).toEqual([
      "cut",
      "copy",
      "paste",
      "delete",
      "spread",
      "group",
      "align",
      "flip",
      "rotate",
      "reorder-to_front",
      "reorder-to_back",
      "reorder-forward",
      "reorder-backward",
    ]);
    expect(idsOf(menu)).toContain("unlock");
    expect(idsOf(menu)).not.toContain("lock");
    expect(byId(menu, "unlock")).toMatchObject({ label: "解除锁定", disabled: false });
    // 单个锁定的图形：编辑文字和替换形状均禁用，解除锁定可用
    const single = elementMenu([rect], { ids: ["a"], all_locked: true }, { canPaste: true });
    expect(byId(single, "edit-text").disabled).toBe(true);
    expect(byId(single, "replace-shape").disabled).toBe(true);
    expect(byId(single, "paste").disabled).toBe(false);
    const actions = elementActions();
    const wired = buildElementMenu({
      scene: sceneWith([rect], { ids: ["a"], all_locked: true }),
      canPaste: true,
      at,
      mod: "⌘",
      t,
      actions,
    });
    pick(wired, "unlock");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "unlock" });
  });

  it("表格的结构组不能拆，混选时只开放引擎允许的组合操作", () => {
    const items = [rect, item("b", "shape")];
    for (const group of [false, true]) {
      const menu = elementMenu(items, {
        ids: ["a", "b"],
        grouped: true,
        group_actions: [group, false],
      });
      expect(idsOf(menu)).not.toContain("ungroup");
      expect(byId(menu, "group").disabled).toBe(!group);
    }
  });

  it("组操作：折叠 / 展开、进入 / 退出钻取", () => {
    const grouped = [
      item("a", "shape", { group_id: "g1" }),
      item("b", "shape", { group_id: "g1" }),
    ];
    const base = sceneWith(grouped, { ids: ["a", "b"], grouped: true });
    const actions = elementActions({ viewDrill: vi.fn() });
    const menu = buildElementMenu({
      scene: base,
      canPaste: false,
      at,
      mod: "⌘",
      t,
      actions,
    });
    expect(idsOf(menu)).toContain("collapse-group");
    expect(idsOf(menu)).not.toContain("expand-group");
    pick(menu, "collapse-group");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "collapse_group", group: "g1" });
    pick(menu, "enter-group");
    expect(actions.viewDrill).toHaveBeenCalledWith("g1");

    const collapsed = {
      ...base,
      page: {
        ...base.page,
        collapsed_groups: [
          { group_id: "g1", bounds: { min_x: 0, min_y: 0, max_x: 100, max_y: 80 } },
        ],
      },
    } as SceneDto;
    const cmenu = buildElementMenu({
      scene: collapsed,
      canPaste: false,
      at,
      mod: "⌘",
      t,
      actions,
    });
    expect(idsOf(cmenu)).toContain("expand-group");
    expect(idsOf(cmenu)).not.toContain("collapse-group");
    pick(cmenu, "expand-group");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "expand_group", group: "g1" });

    const drilled = { ...base, drill: "g1" } as SceneDto;
    const dmenu = buildElementMenu({
      scene: drilled,
      canPaste: false,
      at,
      mod: "⌘",
      t,
      actions,
    });
    pick(dmenu, "exit-group");
    expect(actions.viewDrill).toHaveBeenLastCalledWith(null);
  });

  it("选区里有成组的元素：出「取消组合」而不是「组合」", () => {
    const menu = elementMenu([rect, item("b", "shape")], { ids: ["a", "b"], grouped: true });
    expect(idsOf(menu)).toContain("ungroup");
    expect(idsOf(menu)).not.toContain("group");
    expect(byId(menu, "ungroup")).toMatchObject({ label: "取消组合", disabled: false });
  });

  it("编辑器有「我的库」与符号库对话框时才出对应的项；符号包符号才有「打开符号所在的库」", () => {
    const plain = elementMenu([rect], { ids: ["a"] });
    expect(idsOf(plain)).not.toContain("add-to-library");
    expect(idsOf(plain)).not.toContain("open-library");

    const saveSelectionAsSymbol = vi.fn();
    const openLibraryDialog = vi.fn();
    const builtin = elementMenu([rect], { ids: ["a"] }, { actions: { saveSelectionAsSymbol } });
    expect(byId(builtin, "add-to-library")).toMatchObject({ disabled: false });
    for (const items of [[item("t", "text")], [rect, item("b", "shape")]]) {
      const entries = elementMenu(
        items,
        { ids: items.map((entry) => entry.id) },
        { actions: { saveSelectionAsSymbol } },
      );
      expect(byId(entries, "add-to-library")).toMatchObject({ disabled: true });
    }
    expect(idsOf(builtin)).not.toContain("open-library");

    const stencil = item("s", "shape", { stencil: "pack/demo/gear" });
    const menu = elementMenu(
      [stencil],
      { ids: ["s"] },
      { actions: { saveSelectionAsSymbol, openLibraryDialog } },
    );
    expect(idsOf(menu)).toContain("open-library");
    pick(menu, "open-library");
    expect(openLibraryDialog).toHaveBeenCalledTimes(1);
    pick(menu, "add-to-library");
    expect(saveSelectionAsSymbol).toHaveBeenCalledTimes(1);
  });

  it("替换形状：按分类分子菜单，符号包符号拆成 shape + stencil", () => {
    const actions = elementActions();
    const menu = buildElementMenu({
      scene: sceneWith([rect], { ids: ["a"] }),
      canPaste: false,
      at,
      mod: "⌘",
      t,
      actions,
    });
    const replace = byId(menu, "replace-shape");
    if (replace.kind !== "submenu") throw new Error("应是子菜单");
    const [basic, pack] = replace.items;
    if (!basic || basic.kind !== "submenu" || !pack || pack.kind !== "submenu")
      throw new Error("分类是子菜单");
    expect([basic.label, pack.label]).toEqual(["基本形状", "演示包"]);
    expect(replace.items).toHaveLength(2);
    pick(basic.items, "replace-ellipse");
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "replace_shape",
      shape: "ellipse",
      stencil: null,
    });
    pick(pack.items, "replace-pack/demo/gear");
    expect(actions.arrange).toHaveBeenLastCalledWith({
      kind: "replace_shape",
      shape: "rectangle",
      stencil: "pack/demo/gear",
    });
  });

  it("点下去发的动作：剪贴板、粘贴到此处、删除、排列、锁定、形状格式", () => {
    const actions = elementActions();
    const scene = sceneWith([rect, item("b", "shape")], { ids: ["a", "b"] });
    scene.doc.can_paste = true;
    const build = () =>
      buildElementMenu({
        scene,
        canPaste: true,
        at,
        mod: "⌘",
        t,
        actions,
      });
    pick(build(), "copy");
    expect(actions.clipboard).toHaveBeenLastCalledWith("copy");
    pick(build(), "cut");
    expect(actions.clipboard).toHaveBeenLastCalledWith("cut");
    const menu = build();
    const paste = byId(menu, "paste");
    if (paste.kind !== "submenu") throw new Error("粘贴是子菜单");
    expect(idsOf(paste.items)).toEqual(["paste-plain", "paste-special", "paste-here"]);
    expect(byId(paste.items, "paste-special")).toMatchObject({ shortcut: "⌥⌘V" });
    pick(paste.items, "paste-special");
    expect(actions.openPasteSpecial).toHaveBeenCalledOnce();
    pick(paste.items, "paste-plain");
    expect(actions.clipboard).toHaveBeenLastCalledWith("paste");
    expect(byId(paste.items, "paste-here").disabled).toBe(false);
    pick(paste.items, "paste-here");
    expect(actions.pasteAt).toHaveBeenCalledWith(at);
    pick(menu, "delete");
    expect(actions.remove).toHaveBeenCalledTimes(1);
    pick(menu, "group");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "group" });
    pick(menu, "reorder-to_front");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "reorder", order: "to_front" });
    pick(menu, "lock");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "lock" });
    pick(menu, "format");
    expect(actions.openPanel).toHaveBeenLastCalledWith("style");
    // 编辑文字只对唯一选中的元素出
    const single = buildElementMenu({
      scene: sceneWith([rect], { ids: ["a"] }),
      canPaste: true,
      at,
      mod: "⌘",
      t,
      actions,
    });
    pick(single, "edit-text");
    expect(actions.editText).toHaveBeenCalledTimes(1);
  });

  it("对齐 / 翻转 / 旋转子菜单的各项", () => {
    const menu = elementMenu([rect, item("b", "shape")], { ids: ["a", "b"] });
    const align = byId(menu, "align");
    const flip = byId(menu, "flip");
    const rotate = byId(menu, "rotate");
    if (align.kind !== "submenu" || flip.kind !== "submenu" || rotate.kind !== "submenu")
      throw new Error("都是子菜单");
    expect(labelsOf(align.items)).toEqual([
      "左对齐",
      "水平居中",
      "右对齐",
      "上对齐",
      "垂直居中",
      "底部对齐",
    ]);
    expect(labelsOf(flip.items)).toEqual(["水平翻转", "垂直翻转"]);
    // 文案与功能区「旋转」下拉是同一组词条
    expect(labelsOf(rotate.items)).toEqual(["顺时针旋转 90°", "逆时针旋转 90°"]);
  });
});

describe("buildElementMenu · 对齐 / 翻转 / 旋转的动作", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("zh");
  });

  it("子菜单的项发对应的排列动作", () => {
    const actions = elementActions();
    const build = () =>
      buildElementMenu({
        scene: sceneWith([rect, item("b", "shape")], { ids: ["a", "b"] }),
        canPaste: true,
        at,
        mod: "⌘",
        t,
        actions,
      });
    const menu = build();
    for (const [id, expected] of [
      ["align-left", { kind: "align", alignment: "left", target: "selection" }],
      ["align-bottom", { kind: "align", alignment: "bottom", target: "selection" }],
    ] as const) {
      const align = byId(menu, "align");
      if (align.kind !== "submenu") throw new Error("对齐是子菜单");
      pick(align.items, id);
      expect(actions.arrange).toHaveBeenLastCalledWith(expected);
    }
    const flip = byId(menu, "flip");
    if (flip.kind !== "submenu") throw new Error("翻转是子菜单");
    pick(flip.items, "flip-vertical");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "flip", horizontal: false });
    const rotate = byId(menu, "rotate");
    if (rotate.kind !== "submenu") throw new Error("旋转是子菜单");
    pick(rotate.items, "rotate-left");
    expect(actions.arrange).toHaveBeenLastCalledWith({ kind: "rotate", degrees: -90 });
  });
});

describe("buildElementMenu · 线型与箭头的动作", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("zh");
  });

  it("线型与两端的箭头发样式请求", () => {
    const actions = elementActions();
    const line = item("c", "connector");
    const menu = buildElementMenu({
      scene: sceneWith([line], { ids: ["c"] }),
      canPaste: true,
      at,
      mod: "⌘",
      t,
      actions,
    });
    const style = byId(menu, "connector-style");
    if (style.kind !== "submenu") throw new Error("线型是子菜单");
    pick(style.items, "connector-kind-curved");
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: "curved",
      shadow: null,
    });
    const begin = byId(style.items, "begin-arrow");
    const end = byId(style.items, "end-arrow");
    if (begin.kind !== "submenu" || end.kind !== "submenu") throw new Error("箭头是子菜单");
    pick(begin.items, "begin-arrow-stealth");
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: "stealth",
      end_arrow: null,
      connector_kind: null,
      shadow: null,
    });
    pick(end.items, "end-arrow-none");
    expect(actions.setStyle).toHaveBeenLastCalledWith({
      fill: null,
      stroke: null,
      begin_arrow: null,
      end_arrow: "none",
      connector_kind: null,
      shadow: null,
    });
  });
});

function canvasActions(): CanvasMenuActions {
  return {
    selectAll: vi.fn(),
    openSelectByKind: vi.fn(),
    setTool: vi.fn(),
    clipboard: vi.fn(),
    pasteAt: vi.fn(),
    openPasteSpecial: vi.fn(),
    selectByKind: vi.fn(),
    setView: vi.fn(),
    page: vi.fn(),
    recenterView: vi.fn(),
    arrange: vi.fn(),
  };
}

const canvasMenu = (
  options: Partial<{
    items: RenderItem[];
    view: Partial<typeof DEFAULT_VIEW>;
    autoExpand: boolean;
    canPaste: boolean;
    hasContent: boolean;
    readOnly?: boolean;
  }> = {},
) => {
  const actions = canvasActions();
  const entries = buildCanvasMenu({
    scene: sceneWith(options.items ?? [item("a", "connector"), item("b", "text")], null),
    view: { ...DEFAULT_VIEW, ...options.view },
    autoExpand: options.autoExpand ?? false,
    canPaste: options.canPaste ?? false,
    hasContent: options.hasContent ?? true,
    readOnly: options.readOnly,
    at,
    mod: "⌘",
    t,
    actions,
  });
  return { entries, actions };
};

describe("buildCanvasMenu", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("zh");
  });

  it("出项：选择、粘贴、按类型全选、显示开关、页面与视图", () => {
    const { entries } = canvasMenu();
    expect(idsOf(entries)).toEqual([
      "select-tool",
      "paste",
      "select-all",
      "select-connectors",
      "select-shapes",
      "select-texts",
      "select-by-kind",
      "toggle-grid",
      "toggle-auto-expand",
      "toggle-ruler",
      "toggle-page-break",
      "toggle-guides",
      "toggle-snap",
      "fit-to-drawing",
      "spread",
      "recenter",
    ]);
    expect(byId(entries, "select-tool")).toMatchObject({ label: "选择" });
  });

  it("锁定或选择受保护的对象不能启用按类型选择，只有图片时仍可全选", () => {
    const items = [
      item("a", "shape", { locked: true }),
      item("b", "connector", { protection: { select: true } as RenderItem["protection"] }),
    ];
    const { entries } = canvasMenu({ items });
    for (const id of ["select-all", "select-shapes", "select-connectors", "select-texts"])
      expect(byId(entries, id).disabled).toBe(true);
    const withImage = canvasMenu({ items: [...items, item("c", "image")] });
    expect(byId(withImage.entries, "select-all").disabled).toBe(false);
  });

  it("勾选态跟着视图设置；参考线与粘附各管各的", () => {
    const on = canvasMenu({ view: { grid: true } }).entries;
    expect(byId(on, "toggle-grid")).toMatchObject({ kind: "checkbox", checked: true });
    expect(byId(on, "toggle-snap")).toMatchObject({ checked: true });
    const off = canvasMenu({ view: { guides: false, snap: true } }).entries;
    expect(byId(off, "toggle-guides")).toMatchObject({ checked: false });
    expect(byId(off, "toggle-snap")).toMatchObject({ checked: true, label: "粘附" });
    const quiet = canvasMenu({ view: { guides: true, snap: false } }).entries;
    expect(byId(quiet, "toggle-guides")).toMatchObject({ checked: true });
    expect(byId(quiet, "toggle-snap")).toMatchObject({ checked: false });
  });

  it("剪贴板是空的、页面没有内容时对应项禁用", () => {
    const { entries } = canvasMenu({ canPaste: false, hasContent: false });
    expect(byId(entries, "paste").disabled).toBe(true);
    expect(byId(entries, "fit-to-drawing").disabled).toBe(true);
    expect(byId(entries, "spread").disabled).toBe(true);
    const ok = canvasMenu({ canPaste: true, hasContent: true }).entries;
    expect(byId(ok, "paste").disabled).toBe(false);
    expect(byId(ok, "fit-to-drawing").disabled).toBe(false);
    expect(byId(ok, "spread").disabled).toBe(false);
  });

  it("点下去发的动作", () => {
    const { entries, actions } = canvasMenu({
      view: { snap: true, ruler: true },
      autoExpand: false,
      canPaste: true,
    });
    pick(entries, "select-tool");
    expect(actions.setTool).toHaveBeenCalledWith("select");
    pick(entries, "select-all");
    expect(actions.selectAll).toHaveBeenCalledOnce();
    pick(entries, "select-by-kind");
    expect(actions.openSelectByKind).toHaveBeenCalledOnce();
    pick(entries, "select-connectors");
    expect(actions.selectByKind).toHaveBeenLastCalledWith(["connector"]);
    pick(entries, "select-texts");
    expect(actions.selectByKind).toHaveBeenLastCalledWith(["text"]);
    pick(entries, "toggle-snap");
    expect(actions.setView).toHaveBeenLastCalledWith({ snap: false });
    pick(entries, "toggle-ruler");
    expect(actions.setView).toHaveBeenLastCalledWith({ ruler: false });
    pick(entries, "toggle-auto-expand");
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "set_auto_expand", enabled: true });
    pick(entries, "fit-to-drawing");
    expect(actions.page).toHaveBeenLastCalledWith({ kind: "fit_to_drawing" });
    pick(entries, "recenter");
    expect(actions.recenterView).toHaveBeenCalledTimes(1);
    const paste = byId(entries, "paste");
    if (paste.kind !== "submenu") throw new Error("粘贴是子菜单");
    expect(byId(paste.items, "paste-here").disabled).toBe(true);
    pick(paste.items, "paste-special");
    expect(actions.openPasteSpecial).toHaveBeenCalledOnce();
    expect(actions.pasteAt).not.toHaveBeenCalled();
  });

  it("只读查看：自动扩展 / 适应到绘图 / 分散重叠置灰，选择 / 显示开关 / 居中照常", () => {
    const { entries, actions } = canvasMenu({ readOnly: true, hasContent: true, canPaste: true });
    // 只读比可写多出来的置灰项恰好是改页面的三项
    const writable = disabledIds(canvasMenu({ hasContent: true, canPaste: true }).entries);
    expect(disabledIds(entries).filter((id) => !writable.includes(id))).toEqual([
      "toggle-auto-expand",
      "fit-to-drawing",
      "spread",
    ]);
    // 页面没内容时同样只多出「自动扩展」（另两项本来就置灰）
    const empty = disabledIds(canvasMenu({ readOnly: true, hasContent: false }).entries);
    const emptyWritable = disabledIds(canvasMenu({ hasContent: false }).entries);
    expect(empty.filter((id) => !emptyWritable.includes(id))).toEqual(["toggle-auto-expand"]);
    // 照常可用的：选择工具、全选、按类型选择、显示开关、居中（有的项没设 disabled，按「没置灰」算）
    for (const id of ["select-tool", "select-all", "select-by-kind", "toggle-grid", "toggle-ruler", "toggle-snap", "recenter"]) {
      expect(byId(entries, id).disabled, id).not.toBe(true);
    }
    pick(entries, "select-tool");
    expect(actions.setTool).toHaveBeenCalledWith("select");
    pick(entries, "toggle-snap");
    expect(actions.setView).toHaveBeenLastCalledWith({ snap: !DEFAULT_VIEW.snap });
    // 不给 readOnly（旧调用方）时照常可用
    expect(byId(canvasMenu().entries, "toggle-auto-expand").disabled).toBe(false);
  });
});

describe("buildPageMenu", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("zh");
  });

  it("出项：新建 / 删除 / 复制 / 重命名 / 左移 / 右移；只有一页时删除与移动都禁用", () => {
    const actions = { page: vi.fn(), rename: vi.fn() };
    const single = buildPageMenu({ index: 0, pageCount: 1, actions, t });
    expect(idsOf(single)).toEqual([
      "page-add",
      "page-delete",
      "page-duplicate",
      "page-rename",
      "page-move-left",
      "page-move-right",
    ]);
    expect(disabledIds(single)).toEqual(["page-delete", "page-move-left", "page-move-right"]);
  });

  it("到头的那一侧禁用；动作带着页面的下标", () => {
    const sent: PageAction[] = [];
    const actions = {
      page: vi.fn((action: PageAction) => sent.push(action)),
      rename: vi.fn(),
    };
    const transfer = vi.fn();
    const save = vi.fn();
    const menu = buildPageMenu({
      index: 1,
      pageCount: 3,
      actions: { ...actions, transfer, save },
      t,
    });
    pick(menu, "page-save");
    expect(save).toHaveBeenCalledTimes(1);
    expect(transfer).not.toHaveBeenCalled();
    pick(menu, "page-transfer");
    expect(transfer).toHaveBeenCalledTimes(1);
    expect(disabledIds(menu)).toEqual([]);
    pick(menu, "page-add");
    pick(menu, "page-duplicate");
    pick(menu, "page-move-left");
    pick(menu, "page-move-right");
    expect(sent).toEqual([
      { kind: "add" },
      { kind: "duplicate", index: 1 },
      { kind: "move", index: 1, to: 0 },
      { kind: "move", index: 1, to: 2 },
    ]);
    pick(menu, "page-rename");
    expect(actions.rename).toHaveBeenCalledTimes(1);
    const last = buildPageMenu({ index: 2, pageCount: 3, actions, t });
    expect(disabledIds(last)).toEqual(["page-move-right"]);
    const first = buildPageMenu({ index: 0, pageCount: 3, actions, t });
    expect(disabledIds(first)).toEqual(["page-move-left"]);
  });

  it("分节相关的项：新建 / 移到分节 / 重命名 / 解除分节", () => {
    const page = vi.fn();
    const newSection = vi.fn();
    const moveSection = vi.fn();
    const renameSection = vi.fn();
    const actions = { page, rename: vi.fn(), newSection, moveSection, renameSection };
    // 未分节、文档还没有分节：只有「新建分节」
    const plain = buildPageMenu({ index: 1, pageCount: 3, actions, t });
    expect(idsOf(plain)).toContain("page-section-new");
    for (const id of ["page-section-move", "page-section-rename", "page-section-leave"]) {
      expect(idsOf(plain)).not.toContain(id);
    }
    pick(plain, "page-section-new");
    expect(newSection).toHaveBeenCalledTimes(1);
    // 这一页在分节里：移到分节 / 重命名 / 解除分节都在
    const section = { id: "s1", name: "第一节" };
    const grouped = buildPageMenu({
      index: 1,
      pageCount: 3,
      section,
      hasSections: true,
      actions,
      t,
    });
    for (const id of ["page-section-move", "page-section-rename", "page-section-leave"]) {
      expect(idsOf(grouped)).toContain(id);
    }
    pick(grouped, "page-section-move");
    expect(moveSection).toHaveBeenCalledTimes(1);
    pick(grouped, "page-section-rename");
    expect(renameSection).toHaveBeenCalledTimes(1);
    pick(grouped, "page-section-leave");
    expect(page).toHaveBeenCalledWith({ kind: "move_to_section", index: 1 });
  });

  it("只读查看：增删 / 复制 / 重命名 / 分节 / 转移 / 左右移动全置灰，保存与导出照常", () => {
    const page = vi.fn();
    const save = vi.fn();
    const exportCurrent = vi.fn();
    const actions = {
      page,
      rename: vi.fn(),
      newSection: vi.fn(),
      moveSection: vi.fn(),
      renameSection: vi.fn(),
      transfer: vi.fn(),
      save,
      exportCurrent,
    };
    const menu = buildPageMenu({
      index: 1,
      pageCount: 3,
      section: { id: "s1", name: "第一节" },
      hasSections: true,
      readOnly: true,
      actions,
      t,
    });
    expect(idsOf(menu)).toEqual([
      "page-add",
      "page-delete",
      "page-duplicate",
      "page-rename",
      "page-section-new",
      "page-section-move",
      "page-section-rename",
      "page-section-leave",
      "page-save",
      "page-export",
      "page-transfer",
      "page-move-left",
      "page-move-right",
    ]);
    expect(disabledIds(menu)).toEqual([
      "page-add",
      "page-delete",
      "page-duplicate",
      "page-rename",
      "page-section-new",
      "page-section-move",
      "page-section-rename",
      "page-section-leave",
      "page-transfer",
      "page-move-left",
      "page-move-right",
    ]);
    // 保存与导出照常可点
    pick(menu, "page-save");
    expect(save).toHaveBeenCalledTimes(1);
    pick(menu, "page-export");
    expect(exportCurrent).toHaveBeenCalledTimes(1);
    expect(page).not.toHaveBeenCalled();
    // 同一份菜单不给 readOnly（旧调用方）时只有到头那一侧禁用
    const writable = buildPageMenu({ index: 0, pageCount: 3, actions, t });
    expect(disabledIds(writable)).toEqual(["page-move-left"]);
  });
});

describe("buildElementMenu · 超链接与注释", () => {
  it("提供了动作时出这两项：标签带省略号，点了各自打开对话框", () => {
    const openLinkDialog = vi.fn();
    const openNoteDialog = vi.fn();
    const openTooltipDialog = vi.fn();
    const menu = elementMenu(
      [rect],
      { ids: ["a"] },
      {
        actions: { openLinkDialog, openNoteDialog, openTooltipDialog },
      },
    );
    expect(byId(menu, "link")).toMatchObject({
      label: "超链接…",
      disabled: false,
      icon: "hyperlink",
    });
    expect(byId(menu, "note")).toMatchObject({
      label: "注释…",
      disabled: false,
      icon: "comment",
    });
    expect(byId(menu, "tooltip")).toMatchObject({
      label: "悬停提示…",
      disabled: false,
      icon: "comment",
    });
    // 链接可以批量设置：多选时也出这两项
    const many = elementMenu(
      [rect, item("b", "shape")],
      { ids: ["a", "b"] },
      {
        actions: { openLinkDialog, openNoteDialog },
      },
    );
    expect(idsOf(many)).toContain("link");
    expect(idsOf(many)).toContain("note");
    pick(menu, "link");
    pick(menu, "note");
    pick(menu, "tooltip");
    expect(openLinkDialog).toHaveBeenCalledTimes(1);
    expect(openNoteDialog).toHaveBeenCalledTimes(1);
    expect(openTooltipDialog).toHaveBeenCalledTimes(1);
  });

  it("没提供动作时不出这两项（嵌入 / 测试场景不出现点了没反应的项）", () => {
    const menu = elementMenu([rect], { ids: ["a"] });
    expect(idsOf(menu)).not.toContain("link");
    expect(idsOf(menu)).not.toContain("note");
  });
});

it("offers container layouts only for an enclosing selection", () => {
  const arrange = vi.fn();
  expect(idsOf(elementMenu([rect], { ids: ["a"] }))).not.toContain("pack-container");
  const menu = elementMenu([rect], { ids: ["a"], members: ["b", "c"] }, { actions: { arrange } });
  const pack = byId(menu, "pack-container");
  if (pack.kind !== "submenu") throw new Error("expected submenu");
  pick(pack.items, "pack-grid");
  expect(arrange).toHaveBeenCalledWith({ kind: "pack_container", mode: "grid" });
});

it("容器绑定和解除只采用引擎给出的资格和直接成员数", () => {
  const arrange = vi.fn();
  const menu = elementMenu(
    [rect],
    { ids: ["a"], members: ["b", "c"], bound_members: 1, can_detach: true },
    { actions: { arrange } },
  );
  const pack = byId(menu, "pack-container");
  if (pack.kind !== "submenu") throw new Error("应是子菜单");
  pick(pack.items, "bind-contents");
  expect(byId(menu, "release-contents").label).toBe("解除成员绑定 (1)");
  pick(menu, "release-contents");
  pick(menu, "detach-member");
  expect(arrange.mock.calls).toEqual([
    [{ kind: "bind_contents" }],
    [{ kind: "release_contents" }],
    [{ kind: "detach_member" }],
  ]);
  const outside = elementMenu([rect], { ids: ["a"], bound_members: 1 }, { actions: { arrange } });
  expect(idsOf(outside)).toContain("release-contents");
  expect(idsOf(outside)).not.toContain("pack-container");
});

it("空容器也能设置自动接纳，旧图默认关闭，普通矩形不出开关", () => {
  const arrange = vi.fn();
  for (const on of [true, false]) {
    const menu = elementMenu([rect], { ids: ["a"], auto_members: on }, { actions: { arrange } });
    const toggle = byId(menu, "auto-members");
    if (toggle.kind !== "checkbox") throw new Error("应是勾选项");
    expect(toggle.checked).toBe(on);
    toggle.onPick?.();
    expect(arrange).toHaveBeenLastCalledWith({ kind: "set_auto_members", on: !on });
  }
  expect(idsOf(elementMenu([rect], { ids: ["a"] }))).not.toContain("auto-members");
});

describe("buildElementMenu · 裁剪图片", () => {
  it("只对单张未锁定的图片出「裁剪图片」，点了进入裁剪模式", () => {
    const cropImage = vi.fn();
    const image = item("img", "image", { href: "asset:a1" });
    const menu = elementMenu([image], { ids: ["img"] }, { actions: { cropImage } });
    expect(byId(menu, "crop-image")).toMatchObject({
      label: "裁剪图片",
      icon: "crop",
      disabled: false,
    });
    pick(menu, "crop-image");
    expect(cropImage).toHaveBeenCalledWith("img");
    // 锁定的图片出项但置灰
    const locked = elementMenu(
      [{ ...image, locked: true }],
      { ids: ["img"], all_locked: true },
      {
        actions: { cropImage },
      },
    );
    expect(byId(locked, "crop-image").disabled).toBe(true);
    // 不是图片、多选时不出
    expect(idsOf(elementMenu([rect], { ids: ["a"] }, { actions: { cropImage } }))).not.toContain(
      "crop-image",
    );
    const many = elementMenu([image, rect], { ids: ["img", "a"] }, { actions: { cropImage } });
    expect(idsOf(many)).not.toContain("crop-image");
    // 编辑器没给这个动作也不出
    expect(idsOf(elementMenu([image], { ids: ["img"] }))).not.toContain("crop-image");
  });

  it("只读查看：未锁定的图片也出项但置灰（只看锁定会漏掉这一项）", () => {
    const cropImage = vi.fn();
    const image = item("img", "image", { href: "asset:a1" });
    const readOnly = {
      ...sceneWith([image], { ids: ["img"] }),
      read_only: true,
    } as SceneDto;
    const menu = buildElementMenu({
      scene: readOnly,
      canPaste: false,
      at,
      mod: "⌘",
      t,
      actions: elementActions({ cropImage }),
    });
    expect(byId(menu, "crop-image")).toMatchObject({ disabled: true });
  });
});

describe("buildElementMenu · 只读查看", () => {
  beforeAll(async () => {
    await i18n.changeLanguage("zh");
  });

  /** 把一份可写场景标成只读（渲染项与选择集不变）。 */
  const readOnlyScene = (scene: SceneDto): SceneDto => ({ ...scene, read_only: true });
  const menuOf = (scene: SceneDto, actions: Partial<ElementMenuActions> = {}) =>
    buildElementMenu({ scene, canPaste: false, at, mod: "⌘", t, actions: elementActions(actions) });

  it("多选：改文档的项全置灰——自动成员 / 子项排布 / 排列 / 组合 / 层级 / 移到图层 / 锁定；复制照常", () => {
    const scene = sceneWith([rect, item("b", "text")], { ids: ["a", "b"], auto_members: true });
    scene.page.layers = [
      { id: null, name: "", visible: true, locked: false, active: true, view_hidden: false },
      { id: "l", name: "标注", visible: true, locked: false, active: false, view_hidden: false },
    ];
    // 可写时这些项都可用（否则下面的置灰说明不了是只读造成的）
    const writable = disabledIds(menuOf(scene, { moveToLayer: vi.fn() }));
    for (const id of ["auto-members", "child-layout", "spread", "align", "flip", "rotate", "group", "reorder-to_front", "send-to-layer", "lock"]) {
      expect(writable, id).not.toContain(id);
    }
    const disabled = disabledIds(menuOf(readOnlyScene(scene), { moveToLayer: vi.fn() }));
    for (const id of ["auto-members", "child-layout", "spread", "align", "flip", "rotate", "group", "reorder-to_front", "send-to-layer", "lock"]) {
      expect(disabled, id).toContain(id);
    }
    // 剪切与删除不可用，复制照常
    expect(disabled).toContain("cut");
    expect(disabled).toContain("delete");
    expect(disabled).not.toContain("copy");
    // 出项仍按真实的锁定状态：没锁定时出「锁定」（置灰），不出「解除锁定」
    expect(idsOf(menuOf(readOnlyScene(scene)))).toContain("lock");
    expect(idsOf(menuOf(readOnlyScene(scene)))).not.toContain("unlock");
    // 「移到图层」子菜单里每一层都不可选
    const send = byId(menuOf(readOnlyScene(scene), { moveToLayer: vi.fn() }), "send-to-layer");
    if (send.kind !== "submenu") throw new Error("send-to-layer 是子菜单");
    expect(disabledIds(send.items)).toEqual(["layer-id-l", "layer-default"]);
  });

  it("单选图形：编辑文字 / 换形状置灰，打开面板与导出照常；全锁定时出置灰的「解除锁定」", () => {
    const single = menuOf(readOnlyScene(sceneWith([rect], { ids: ["a"] })), { openExport: vi.fn() });
    for (const id of ["edit-text", "replace-shape", "lock", "cut", "delete"]) {
      expect(disabledIds(single), id).toContain(id);
    }
    for (const id of ["copy", "shape-data", "export-selection", "format"]) {
      expect(disabledIds(single), id).not.toContain(id);
    }
    expect(idsOf(single)).not.toContain("unlock");
    // 只读且全锁定：回显仍是「解除锁定」，但置灰
    const locked = menuOf(readOnlyScene(sceneWith([rect], { ids: ["a"], all_locked: true })));
    expect(idsOf(locked)).toContain("unlock");
    expect(idsOf(locked)).not.toContain("lock");
    expect(byId(locked, "unlock").disabled).toBe(true);
  });
});
