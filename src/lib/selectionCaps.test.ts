import { describe, expect, it } from "vitest";

import { ARRANGE_COMMANDS, arrangeShortcut, canArrange } from "./arrangeCommands";
import { monoEnd, SHORTCUTS } from "./styleOptions";
import { styleSelection } from "./styleSelection";
import { selectionTextStyles } from "./editorActions";
import { movableUnits, canMeasure, canMatch, sizeFocus, editableImages, allowsStyle, arrangeCaps, quickStyleKind, selectionCaps, styleCaps, verticalTextCaps } from "./selectionCaps";
import type { RenderItem } from "./types/bindings/RenderItem";
import type { SceneDto } from "./types/bindings/SceneDto";
import type { LayerSummary } from "./types/bindings/LayerSummary";

/** 一个矩形图形的渲染项（其余种类在它上面改字段）。 */
export const shape = (overrides: Partial<RenderItem> = {}): RenderItem => ({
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

export const connector = (overrides: Partial<RenderItem> = {}): RenderItem =>
  shape({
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

export const textBox = (overrides: Partial<RenderItem> = {}): RenderItem =>
  shape({ id: "t1", kind: "text", path: null, shape: null, ...overrides });

/** 只有选择集与渲染项的场景（可用条件只看这两样）。 */
export const sceneOf = (items: RenderItem[], ids: string[] = items.map((item) => item.id)) =>
  ({
    doc: {
      id: "d1",
      title: "",
      page_count: 1,
      active_page: 0,
      can_undo: false,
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
    selection: ids.length
      ? {
          ids,
          // 选择集的顺序按绘制顺序：与 items 一致
          geometry: {
            bounds: { min_x: 100, min_y: 100, max_x: 220, max_y: 180 },
            corners: [
              { x: 100, y: 100 },
              { x: 220, y: 100 },
              { x: 220, y: 180 },
              { x: 100, y: 180 },
            ],
            rotation: 0,
            center: { x: 160, y: 140 },
            handles: [],
            rotate_handle: { x: 160, y: 95 },
          },
          resizable: true,
        }
      : null,
  }) as unknown as SceneDto;

it("文字方向只按可写对象判断，图片不影响方向，混排优先统一为竖排", () => {
  const image = shape({ id: "picture", kind: "image" });
  const vertical = textBox({ text_style: { writing_mode: "vertical_rl" } as NonNullable<RenderItem["text_style"]> });
  const state = (...items: RenderItem[]) => verticalTextCaps(selectionCaps(sceneOf(items)));
  expect(state()).toEqual({ draw: true, enabled: true, vertical: false });
  expect(state(image)).toEqual(state());
  expect(state(shape(), image)).toEqual({ draw: false, enabled: true, vertical: false });
  expect(state(shape(), vertical)).toEqual(state(vertical, shape()));
  expect(state(vertical, shape())).toEqual(state(shape()));
  expect(state(vertical, shape({ layer_locked: true }), image)).toEqual({
    draw: false, enabled: true, vertical: true,
  });
  expect(state({ ...vertical, locked: true }, image)).toEqual({
    draw: false, enabled: false, vertical: true,
  });
});

describe("selectionCaps · 选择集里有什么", () => {
  it("绑定线不能单独带动受保护的选区旋转，仍允许可写图形输入绝对角度", () => {
    const scene = sceneOf([shape({ id: "a" }), connector()]);
    scene.selection!.rotatable = false;
    expect(arrangeCaps(selectionCaps(scene))).toMatchObject({ rotate: false, rotation: true });
    const blocked = sceneOf([
      shape({ id: "a", protection: { rotation: true } as RenderItem["protection"] }),
      connector(),
    ]);
    blocked.selection!.rotatable = false;
    expect(arrangeCaps(selectionCaps(blocked))).toMatchObject({ rotate: false, rotation: false });
  });

  it("成员锁住横轴时，位置和排列共用限制，不改容器自身保护与旋转", () => {
    const scene = sceneOf([shape({ id: "outer", shape: "container" })]);
    scene.selection!.container_locks = [["outer", true, false]];
    const caps = selectionCaps(scene);
    expect(canMeasure(caps, "x", false)).toBe(false);
    expect(canMeasure(caps, "y", false)).toBe(true);
    expect(movableUnits(caps, "x")).toBe(0);
    expect(movableUnits(caps, "y")).toBe(1);
    expect(movableUnits(caps, "rotation")).toBe(1);
    expect(caps.focus?.protection?.x).toBeFalsy();
  });

  it("没选中：全是 0，回显对象为 null", () => {
    const caps = selectionCaps(sceneOf([shape()], []));
    expect(caps.count).toBe(0);
    expect(caps.focus).toBeNull();
    expect(caps.unitCount).toBe(0);
  });

  it("回显对象取选择集末尾（最后选入的）", () => {
    const items = [shape({ id: "a" }), shape({ id: "b", x: 300 })];
    expect(selectionCaps(sceneOf(items, ["a", "b"])).focus?.id).toBe("b");
    expect(selectionCaps(sceneOf(items, ["b", "a"])).focus?.id).toBe("a");
  });

  it("排列单元：没成组的各算一个，一整个组算一个", () => {
    const items = [
      shape({ id: "a", group_id: "g1" }),
      shape({ id: "b", group_id: "g1", x: 300 }),
      shape({ id: "c", x: 500 }),
    ];
    const caps = selectionCaps(sceneOf(items));
    expect(caps.count).toBe(3);
    expect(caps.unitCount).toBe(2);
    expect(caps.hasGroup).toBe(true);
    expect(caps.allLocked).toBe(false);
  });

  it("同一帧复用摘要，选择顺序、锁定及渲染项更新时重算", () => {
    const items = [shape({ id: "a" }), connector({ id: "b", locked: true })];
    const scene = sceneOf(items, ["a", "missing", "b"]);
    const first = selectionCaps(scene);
    expect(selectionCaps({ ...scene })).toBe(first);
    expect(first.count).toBe(2);
    expect(first.focus?.id).toBe("b");
    const updated = { ...scene, items: [shape({ id: "a", locked: true }), items[1]] };
    expect(selectionCaps(updated).allLocked).toBe(true);
    const reverse = sceneOf(items, ["b", "a"]);
    expect(selectionCaps(reverse).focus?.id).toBe("a");
    expect(selectionCaps(scene).focus?.id).toBe("b");
    expect(selectionCaps(sceneOf(items, [])).count).toBe(0);
  });

  it("全部锁定才算 allLocked", () => {
    const items = [shape({ id: "a", locked: true }), shape({ id: "b", x: 300 })];
    expect(selectionCaps(sceneOf(items)).allLocked).toBe(false);
    expect(selectionCaps(sceneOf(items, ["a"])).allLocked).toBe(true);
    expect(selectionCaps(sceneOf(items, ["a"])).movableCount).toBe(0);
  });
});

/** 两个图形：第二个另起 id（选择集按 id 解析，重名会解析到同一个元素）。 */
const duo = (second: Partial<RenderItem> = {}) => [shape(), shape({ id: "s2", x: 300, ...second })];

/** 矩阵的行：一种选择集。 */
const ROWS: Array<[string, RenderItem[]]> = [
  ["没选中", []],
  ["单个图形", [shape()]],
  ["单个连接线", [connector()]],
  ["单个文本框", [textBox()]],
  ["文本框 + 连接线（末尾是连接线）", [textBox(), connector()]],
  ["图形 + 连接线（末尾是连接线）", [shape(), connector()]],
  ["两个图形", duo({})],
  ["三个图形", [shape(), shape({ id: "s2", x: 300 }), shape({ id: "s3", x: 500 })]],
  ["成组的两个图形", [shape({ group_id: "g1" }), shape({ id: "s2", x: 300, group_id: "g1" })]],
  [
    "一个组 + 一个散的图形",
    [
      shape({ group_id: "g1" }),
      shape({ id: "s2", x: 300, group_id: "g1" }),
      shape({ id: "s3", x: 500 }),
    ],
  ],
  ["锁定的图形", [shape({ locked: true })]],
  ["两个图形，其中一个锁定", duo({ locked: true })],
];

describe("styleCaps · 样式按钮的可用条件（矩阵逐格）", () => {
  /** 每行的期望：[填充, 线条, 快速样式, 阴影]。 */
  const TABLE: Record<string, [boolean, boolean, boolean, boolean]> = {
    没选中: [false, false, false, false],
    单个图形: [true, true, true, true],
    单个连接线: [false, true, true, false],
    单个文本框: [true, true, true, false],
    "文本框 + 连接线（末尾是连接线）": [true, true, true, false],
    "图形 + 连接线（末尾是连接线）": [true, true, true, true],
    两个图形: [true, true, true, true],
    三个图形: [true, true, true, true],
    成组的两个图形: [true, true, true, true],
    "一个组 + 一个散的图形": [true, true, true, true],
    锁定的图形: [false, false, false, false],
    "两个图形，其中一个锁定": [true, true, true, true],
  };
  it.each(ROWS.map(([name, items]) => [name, items] as const))("样式矩阵 · %s", (name, items) => {
    const [fill, line, quickStyle, shadow] = TABLE[name];
    expect(styleCaps(selectionCaps(sceneOf(items)))).toEqual({
      fill,
      line,
      quickStyle,
      shadow,
    });
  });

  it("文本框有填充与边框所以填充可用；连接线没有填充面所以置灰；首个是连接线但还选了图形按「有图形即可用」", () => {
    expect(styleCaps(selectionCaps(sceneOf([textBox()]))).fill).toBe(true);
    expect(styleCaps(selectionCaps(sceneOf([connector()]))).fill).toBe(false);
    expect(styleCaps(selectionCaps(sceneOf([connector(), shape({ id: "s2" })]))).fill).toBe(true);
  });
});

it("线条样式区分普通渐变与单色渐变，不按起点颜色误判", () => {
  const gradient = (from: string, to = monoEnd(from)) => ({
    from, to, angle: 0, x1: 0, y1: 0, x2: 120, y2: 0,
  });
  const first = shape({ stroke: "#123456", stroke_gradient: gradient("#123456") });
  const second = shape({ id: "s2", stroke: "#345678", stroke_gradient: gradient("#345678") });
  expect(styleSelection(selectionCaps(sceneOf([first, second]))).mixed.gradient).toBe(false);
  const other = { ...second, stroke_gradient: gradient(second.stroke, "#aa0000") };
  expect(styleSelection(selectionCaps(sceneOf([first, other]))).mixed.gradient).toBe(true);
});

describe("arrangeCaps · 排列按钮的可用条件（矩阵逐格）", () => {
  it("图片能设置尺寸和角度，混选时不读连接线的零宽高", () => {
    const image = shape({kind: "image"});
    const selection = selectionCaps(sceneOf([image, connector()]));
    expect(sizeFocus(selection)).toBe(image);
    expect(arrangeCaps(selection)).toMatchObject({ size: true, rotation: true, makeSame: false });
    expect(arrangeCaps(selectionCaps(sceneOf([image, shape({id: "s2"})]))).makeSame).toBe(true);
    for (const locked of [shape({locked: true}), shape({layer_locked: true})]) {
      expect(arrangeCaps(selectionCaps(sceneOf([locked, connector()])))).toMatchObject({
        size: false, rotation: false, replaceShape: false,
      });
      expect(arrangeCaps(selectionCaps(sceneOf([locked, shape({id:"ref"})]))).makeSame).toBe(false);
    }
  });

  it("尺寸、角度和等宽等高按可写维度分别判断", () => {
    const partial = shape({ protection: { width: true, rotation: true, x: true } as RenderItem["protection"] });
    const single = selectionCaps(sceneOf([partial]));
    expect(canMeasure(single, "width", false)).toBe(false);
    expect(canMeasure(single, "height", false)).toBe(true);
    expect(canMeasure(single, "height", true)).toBe(false);
    expect(canMeasure(single, "x", false)).toBe(false);
    expect(canMeasure(single, "y", false)).toBe(true);
    expect(arrangeCaps(single).rotation).toBe(false);
    const pair = selectionCaps(sceneOf([partial, shape({id:"ref"})]));
    expect(canMatch(pair, "height")).toBe(true);
    expect(canMatch(pair, "width")).toBe(false);
    expect(canMatch(pair, "angle")).toBe(false);
  });

  it("多选时宽、高和旋转各自回显可写对象，等比缩放还要检查另一轴", () => {
    const a = shape({ id: "a", protection: { width: true, rotation: true, x: true } as RenderItem["protection"] });
    const b = shape({ id: "b" });
    const scene = sceneOf([a, b]);
    scene.selection!.arrange_reference = a.id;
    const caps = selectionCaps(scene);
    expect(sizeFocus(caps, "width")).toBe(b);
    expect(sizeFocus(caps, "height")).toBe(a);
    expect(sizeFocus(caps, "height", true)).toBe(b);
    expect(sizeFocus(caps, "rotation")).toBe(b);
    const mixed = selectionCaps(sceneOf([a, connector()]));
    expect(canMeasure(mixed, "x", false)).toBe(false);
    expect(canMeasure(mixed, "y", false)).toBe(true);
    expect(sizeFocus(mixed, "width")).toBe(a);
    const grouped = selectionCaps(sceneOf([
      shape({ group_id: "g" }),
      connector({ group_id: "g", protection: { x: true } as RenderItem["protection"] }),
    ]));
    expect(canMeasure(grouped, "x", false)).toBe(false);
    expect(canMeasure(grouped, "y", false)).toBe(true);
  });

  it("主图形决定等宽基准，普通换形只开放给可编辑的单选图形", () => {
    const first = shape({ id: "first", protection: { width: true } as RenderItem["protection"] });
    const other = shape({ id: "other" });
    const pair = sceneOf([first, other]);
    pair.selection!.arrange_reference = first.id;
    const caps = selectionCaps(pair);
    expect(sizeFocus(caps)).toBe(first);
    expect(canMatch(caps, "width")).toBe(true);
    expect(arrangeCaps(caps).replaceShape).toBe(false);
    const special = sceneOf([other]);
    special.selection!.can_replace_shape = false;
    expect(arrangeCaps(selectionCaps(special)).replaceShape).toBe(false);
    const guarded = shape({ protection: { style: true } as RenderItem["protection"] });
    expect(arrangeCaps(selectionCaps(sceneOf([guarded]))).replaceShape).toBe(false);
  });

  /** 期望表的列序。 */
  type Keys = [
    "position",
    "group",
    "grouped",
    "flip",
    "rotate",
    "align",
    "alignToSelection",
    "distribute",
    "size",
    "rotation",
    "makeSame",
    "lock",
    "locked",
    "replaceShape",
  ];
  const KEYS: Keys = [
    "position",
    "group",
    "grouped",
    "flip",
    "rotate",
    "align",
    "alignToSelection",
    "distribute",
    "size",
    "rotation",
    "makeSame",
    "lock",
    "locked",
    "replaceShape",
  ];
  /** 每行 14 格（与 KEYS 同序）：T / F。 */
  const TABLE: Record<string, string> = {
    没选中: "F F F F F F F F F F F F F F",
    单个图形: "T F F T T T F F T T F T F T",
    单个连接线: "T F F F T T F F F F F T F F",
    单个文本框: "T F F F T T F F T T F T F F",
    "文本框 + 连接线（末尾是连接线）": "T T F F T T T F T T F T F F",
    "图形 + 连接线（末尾是连接线）": "T T F T T T T F T T F T F F",
    两个图形: "T T F T T T T F T T T T F F",
    三个图形: "T T F T T T T T T T T T F F",
    成组的两个图形: "T F T T T T F F T T T T F F",
    "一个组 + 一个散的图形": "T T T T T T T F T T T T F F",
    锁定的图形: "F F F F F F F F F F F T T F",
    "两个图形，其中一个锁定": "T T F T T T T F T T T T F F",
  };

  it.each(ROWS.map(([name, items]) => [name, items] as const))("排列矩阵 · %s", (name, items) => {
    const cells = TABLE[name].split(" ");
    expect(cells).toHaveLength(KEYS.length);
    const caps = arrangeCaps(selectionCaps(sceneOf(items)));
    // 逐格断言：哪一格不对，报出来的就是那一格的名字
    const actual = Object.fromEntries(KEYS.map((key, index) => [key, cells[index] === "T"]));
    expect(caps).toEqual(actual);
  });
});

describe("quickStyleKind · 画廊按选择集的类型换套", () => {
  const kind = (items: RenderItem[]) => quickStyleKind(selectionCaps(sceneOf(items)));
  it("只选连接线是连接线类，只选文本框是文本类，其余都是图形类", () => {
    expect(kind([shape()])).toBe("shape");
    const image = { ...shape(), kind: "image" as const };
    expect(kind([image])).toBe("shape");
    expect(kind([image,connector()])).toBe("shape");
    expect(kind([connector()])).toBe("connector");
    expect(kind([connector(), connector({ id: "c2", y: 300 })])).toBe("connector");
    expect(kind([textBox()])).toBe("text");
    expect(kind([textBox(), textBox({ id: "t2", x: 300 })])).toBe("text");
    expect(kind([shape(), connector()])).toBe("shape");
    expect(kind([textBox(), connector()])).toBe("shape");
    expect(kind([shape(), textBox({ id: "t2" })])).toBe("shape");
    // 没选中按图形类显示
    expect(kind([])).toBe("shape");
  });
});

it("锁定层不能单独解锁，跨层混选只开放可编辑对象支持的样式", () => {
  const panel = shape({ locked: true, layer_locked: true });
  const locked = selectionCaps(sceneOf([panel]));
  expect(arrangeCaps(locked)).toMatchObject({ lock: false, rotate: false, size: false });
  expect(styleCaps(locked)).toEqual({ line: false, fill: false, shadow: false, quickStyle: false });
  const mixed = selectionCaps(sceneOf([panel, connector()]));
  expect(arrangeCaps(mixed)).toMatchObject({ lock: true, flip: false, replaceShape: false });
  expect(styleCaps(mixed)).toEqual({ line: true, fill: false, shadow: false, quickStyle: true });
  expect(arrangeCaps(selectionCaps(sceneOf([shape({ locked: true })]))).lock).toBe(true);
});

it("组合样式与组合填充只限制多选，文字保护不阻止填充", () => {
  const guarded = (flags: Partial<NonNullable<RenderItem["protection"]>>) =>
    shape({ protection: flags as NonNullable<RenderItem["protection"]> });
  const group = guarded({ group_style: true });
  expect(allowsStyle(group, 1)).toBe(true);
  expect(allowsStyle(group, 2)).toBe(false);
  const fill = guarded({ group_fill: true });
  expect(allowsStyle(fill, 1, "fill")).toBe(true);
  expect(allowsStyle(fill, 2, "fill")).toBe(false);
  expect(allowsStyle(fill, 2, "text")).toBe(true);
  expect(allowsStyle(guarded({ text: true }), 1, "fill")).toBe(true);
  expect(allowsStyle(guarded({ text: true }), 1, "text")).toBe(false);
  expect(allowsStyle(guarded({ style: true }), 1, "text")).toBe(false);
  expect(styleCaps(selectionCaps(sceneOf([fill, connector()])))).toEqual({
    fill: false, line: true, quickStyle: true, shadow: true,
  });
});

it("文字开关忽略锁定图形，只有只读对象时仍显示其原值", () => {
  const readOnly = shape({ locked: true, text_style: { bold: false } as RenderItem["text_style"] });
  const edit = shape({ id: "edit", text_style: { bold: true } as RenderItem["text_style"] });
  expect(selectionTextStyles(sceneOf([readOnly, edit]))).toEqual([{ bold: true }]);
  expect(selectionTextStyles(sceneOf([readOnly]))).toEqual([{ bold: false }]);
});

it("每个排列键与对应搜索命令提交相同参数，锁定按状态切换", () => {
  expect(new Set(ARRANGE_COMMANDS.flatMap(c => c.shortcut ?? []))).toEqual(new Set(Object.keys(SHORTCUTS)));
  for (const { action, shortcut } of ARRANGE_COMMANDS) {
    if (!shortcut) continue;
    const spec = SHORTCUTS[shortcut];
    const event = { key: spec.key, shiftKey: "shift" in spec, altKey: false, metaKey: true, ctrlKey: false };
    expect(arrangeShortcut(event, action.kind === "unlock")).toEqual(action);
  }
});

it("单张图片可以翻转，锁定图片与禁止旋转的形状不开放相应命令", () => {
  const flip = { kind: "flip", horizontal: true } as const;
  expect(canArrange(sceneOf([shape({ kind: "image" })]), flip)).toBe(true);
  expect(canArrange(sceneOf([shape({ kind: "image", locked: true })]), flip)).toBe(false);
  const guarded = shape({ protection: { rotation: true } as RenderItem["protection"] });
  expect(canArrange(sceneOf([guarded]), { kind: "rotate", degrees: 90 })).toBe(false);
});

it("单组选区与层级边界不派发无效命令", () => {
  const scene = sceneOf([shape({ group_id: "g" }), shape({ id: "b", group_id: "g" })]);
  scene.selection!.can_raise = false;
  expect(canArrange(scene, { kind: "reorder", order: "forward" })).toBe(false);
  expect(canArrange(scene, { kind: "align", alignment: "top", target: "selection" })).toBe(false);
  expect(canArrange(scene, { kind: "align", alignment: "top", target: "page" })).toBe(true);
});

it("批量图片只展示可以单独更换的图像，排除带照片的图形与锁定项", () => {
  const a = shape({kind:"image", id:"a", href:"asset:a"});
  const b = shape({kind:"image", id:"b", href:"asset:b"});
  const mixed = sceneOf([a, b, shape({href:"asset:photo"}), {...a,id:"locked",locked:true},
    {...b,id:"style",protection:{style:true} as RenderItem["protection"]}]);
  expect(editableImages(selectionCaps(mixed))).toEqual([a,b]);
  expect(editableImages(selectionCaps(sceneOf([a])))).toEqual([]);
});

describe("只读查看模式下的可用条件", () => {
  it("选中还在，但改文档的条件全关：排列 / 样式 / 字体 / 剪贴板剪切粘贴", async () => {
    const { clipboardCaps, pasteCaps, fontCaps } = await import("./selectionCaps");
    const scene = sceneOf([shape()]);
    // 可写时全都开着
    expect(arrangeCaps(selectionCaps(scene)).position).toBe(true);
    expect(styleCaps(selectionCaps(scene)).fill).toBe(true);
    expect(clipboardCaps(scene).cut).toBe(true);
    // 只读是场景上的新标志（真引擎每次快照都是新场景）
    const readOnlyScene = { ...scene, read_only: true } as typeof scene;
    const caps = selectionCaps(readOnlyScene);
    expect(caps.readOnly).toBe(true);
    expect(caps.count).toBe(1);
    // 选择集还在（回显照样读得到当前值）
    expect(caps.focus?.kind).toBe("shape");
    // 排列 / 样式 / 字体：全关
    const arrange = arrangeCaps(caps);
    for (const key of ["position", "group", "flip", "rotate", "align", "alignToSelection", "distribute", "size", "rotation", "makeSame", "lock", "replaceShape"] as const) {
      expect(arrange[key], key).toBe(false);
    }
    const style = styleCaps(caps);
    expect(style).toEqual({ fill: false, line: false, quickStyle: false, shadow: false });
    expect(fontCaps(readOnlyScene)).toEqual({ hasSelection: false, canFormat: false, pathLabel: false });
    // 剪贴板：能复制（只读），不能剪切、不能粘贴
    expect(clipboardCaps(readOnlyScene).copy).toBe(true);
    expect(clipboardCaps(readOnlyScene).cut).toBe(false);
    expect(pasteCaps(readOnlyScene, true)).toEqual({ here: false, paste: false });
    // 不能派发排列命令
    expect(canArrange(readOnlyScene, { kind: "nudge", dx: 1, dy: 0, target: null } as never)).toBe(false);
    expect(canArrange(readOnlyScene, { kind: "replace_shape", shape: "rounded_rectangle", stencil: null })).toBe(false);
  });

  it("只读时同样关掉的：移到图层 / 层级 / 符号编辑 / 批量换图 / 竖排文字工具 / 保护清单 / 改文字与样式", async () => {
    const {
      canMoveToLayer,
      canReorder,
      symbolEditCaps,
      protectionTargets,
      canProtect,
      someProtection,
      canEditText,
      allowsStyle,
    } = await import("./selectionCaps");
    const a = shape({ kind: "image", id: "a", href: "asset:a" });
    const b = shape({ kind: "image", id: "b", href: "asset:b" });
    const scene = sceneOf([a, b]);
    const layer: LayerSummary = {
      id: "l1",
      name: "标注",
      visible: true,
      locked: false,
      active: false,
      view_hidden: false,
    };
    const vertical = shape({
      id: "v",
      text_style: { writing_mode: "vertical_rl" } as NonNullable<RenderItem["text_style"]>,
    });
    const readOnlyOf = (writable: ReturnType<typeof sceneOf>) =>
      ({ ...writable, read_only: true }) as typeof writable;
    const imageScene = readOnlyOf(scene);
    const oneShape = readOnlyOf(sceneOf([shape()]));

    // 可写时：纯图片选区与空选区都进绘制工具（enabled 随 draw）
    expect(canMoveToLayer(scene, layer)).toBe(true);
    expect(canReorder(scene, "to_front")).toBe(true);
    expect(symbolEditCaps(sceneOf([shape()]))).toEqual({ ports: true, text: true });
    expect(editableImages(selectionCaps(scene))).toEqual([a, b]);
    expect(verticalTextCaps(selectionCaps(scene))).toMatchObject({ draw: true, enabled: true });
    expect(verticalTextCaps(selectionCaps(sceneOf([])))).toMatchObject({ draw: true, enabled: true });
    expect(verticalTextCaps(selectionCaps(sceneOf([vertical])))).toMatchObject({
      draw: false,
      enabled: true,
      vertical: true,
    });
    expect(protectionTargets(scene)).toEqual([a, b]);
    expect(canProtect([a], "width")).toBe(true);
    expect(someProtection([shape({ protection: { width: true } as RenderItem["protection"] })])).toBe(true);
    expect(canEditText(shape())).toBe(true);
    expect(allowsStyle(shape(), 1)).toBe(true);

    // 移到图层 / 层级
    expect(canMoveToLayer(imageScene, layer)).toBe(false);
    expect(canMoveToLayer({ ...scene, read_only: false }, layer)).toBe(true);
    for (const order of ["to_front", "to_back", "forward", "backward"] as const) {
      expect(canReorder(imageScene, order), order).toBe(false);
    }
    expect(canReorder({ ...scene, read_only: false }, "to_back")).toBe(true);
    // 符号编辑区：连接点 / 文字框工具
    expect(symbolEditCaps(oneShape)).toEqual({ ports: false, text: false });
    // 批量换图：一张都不列
    expect(editableImages(selectionCaps(imageScene))).toEqual([]);
    // 竖排文字工具：纯图片选区与空选区都不再进绘制工具，方向照样回显原值
    expect(verticalTextCaps(selectionCaps(imageScene))).toMatchObject({ draw: false, enabled: false });
    expect(verticalTextCaps(selectionCaps(readOnlyOf(sceneOf([]))))).toMatchObject({
      draw: false,
      enabled: false,
    });
    expect(verticalTextCaps(selectionCaps(readOnlyOf(sceneOf([vertical]))))).toMatchObject({
      draw: false,
      enabled: false,
      vertical: true,
    });
    // 保护清单：没有可保护的目标，逐项与「取消所有保护」都不可用
    expect(protectionTargets(imageScene)).toEqual([]);
    for (const aspect of ["width", "text", "start", "ungroup"] as const) {
      expect(canProtect(protectionTargets(imageScene), aspect), aspect).toBe(false);
    }
    expect(someProtection(protectionTargets(oneShape))).toBe(false);
    // 改文字 / 样式：带上只读标志就不可用
    expect(canEditText(shape(), true)).toBe(false);
    expect(allowsStyle(shape(), 1, "style", true)).toBe(false);
    expect(allowsStyle(shape(), 1, "fill", true)).toBe(false);
    expect(allowsStyle(shape(), 1, "text", true)).toBe(false);
  });

  it("折叠组的占位框不是元素文字：不可编辑文字", async () => {
    const { canEditText } = await import("./selectionCaps");
    const placeholder = { ...shape(), placeholder: { group: "g", count: 2 } };
    expect(canEditText(placeholder)).toBe(false);
    expect(canEditText(shape())).toBe(true);
  });
});
