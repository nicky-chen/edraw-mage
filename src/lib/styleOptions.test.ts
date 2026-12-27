import { describe, expect, it } from "vitest";

import { strokePatch } from "./editorActions";
import type { RenderItem } from "./types/bindings/RenderItem";
import type { Fill } from "./types/bindings/Fill";
import type { QuickStyle } from "./types/bindings/QuickStyle";
import {
  ARROWHEADS,
  LINE_DASHES,
  LINE_WIDTHS,
  NO_FILL,
  SHORTCUTS,
  STANDARD_COLORS,
  dashArray,
  fillOf,
  fillWithOpacity,
  gradientFill,
  lastUsedOrTheme,
  matchesShortcut,
  matchQuickStyle,
  mergeStroke,
  normalizeHexColor,
  parseHexColor,
  parseLastUsedStyle,
  sameFill,
  sameStroke,
  shadeColor,
  shortcutLabel,
  solidFill,
  strokeOf,
  themeColorColumns,
  themeColorRows,
  toOpacity,
  toTransparency,
} from "./styleOptions";

/** 测试用的渲染项（与引擎下发的字段一致）。 */
const item = (overrides: Partial<RenderItem>): RenderItem => ({
  id: "e1",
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
    kind: "connector",
    path: "M0 0H100",
    fill: null,
    shape: null,
    connector_kind: "straight",
    begin_arrow: "none",
    end_arrow: "triangle",
    ...overrides,
  });

describe("styleOptions · 档位表只在这一处", () => {
  it("线宽、线型、箭头的档位与词条后缀", () => {
    expect(LINE_WIDTHS).toEqual([0.5, 1, 2, 3, 4]);
    expect(LINE_DASHES.map((dash) => dash.value)).toEqual([
      "solid",
      "dash",
      "dot",
      "dash_dot",
      "long_dash",
      "dash_dot_dot",
    ]);
    expect(LINE_DASHES.map((dash) => dash.id)).toEqual([
      "Solid",
      "Dashed",
      "Dotted",
      "DashDot",
      "LongDash",
      "DashDotDot",
    ]);
    expect(ARROWHEADS.map((arrow) => arrow.id)).toEqual([
      "none",
      "triangle",
      "open",
      "stealth",
      "diamond",
      "circle",
      "hollow_triangle",
      "hollow_diamond",
      "er_one",
      "er_optional",
      "er_one_many",
      "er_many",
    ]);
    // 标准颜色：60 色、12 列 × 5 档、都是合法色值且不重复
    expect(STANDARD_COLORS).toHaveLength(60);
    expect(new Set(STANDARD_COLORS.map(normalizeHexColor)).size).toBe(60);
    for (const color of STANDARD_COLORS) expect(normalizeHexColor(color)).not.toBeNull();
  });

  it("线型 → 虚线数组与引擎同一张表（段长与间隔是线宽的倍数）", () => {
    expect(dashArray("solid", 2)).toBeNull();
    expect(dashArray("dash", 1)).toBe("4 3");
    expect(dashArray("dot", 2)).toBe("2 6");
    expect(dashArray("dash_dot", 1)).toBe("4 3 1 3");
    expect(dashArray("long_dash", 1)).toBe("8 3");
    expect(dashArray("dash_dot_dot", 1)).toBe("4 3 1 3 1 3");
    // 线宽 0 也不会画成 0 长的段
    expect(dashArray("dash", 0)).toBe("0.04 0.03");
    expect(dashArray(null, 1)).toBeNull();
  });
});

describe("styleOptions · 颜色", () => {
  it("认 #rrggbb 与 #aarrggbb，其余返回 null", () => {
    expect(parseHexColor("#0b5ed7")).toEqual([11, 94, 215, 255]);
    expect(parseHexColor("#800B5ED7")).toEqual([11, 94, 215, 128]);
    expect(parseHexColor("rgb(1,2,3)")).toBeNull();
    expect(parseHexColor("#fff")).toBeNull();
    expect(normalizeHexColor("#ABCDEF")).toBe("#abcdef");
    expect(normalizeHexColor("#80abcdef")).toBe("#abcdef");
  });

  it("亮暗变体与引擎同一个算法（线性插值、四舍五入、小写）", () => {
    // 与引擎 tint_shade 的测试同一组期望值
    expect(shadeColor("#191919", 50)).toBe("#8c8c8c");
    expect(shadeColor("#ffffff", -50)).toBe("#808080");
    expect(shadeColor("#ABCDEF", 0)).toBe("#abcdef");
    expect(shadeColor("#abcdef", 100)).toBe("#ffffff");
    expect(shadeColor("#abcdef", -100)).toBe("#000000");
    // 超出范围按极值算；色值不合法原样返回
    expect(shadeColor("#abcdef", 150)).toBe("#ffffff");
    expect(shadeColor("not-a-color", 30)).toBe("not-a-color");
    // 主题颜色的 5 档：亮 60% / 亮 30% / 原色 / 暗 30% / 暗 45%
    // 这五个值与引擎 `tint_shade` 对同一个颜色算出来的一致
    expect([60, 30, 0, -30, -45].map((amount) => shadeColor("#0b5ed7", amount))).toEqual([
      "#9dbfef",
      "#548ee3",
      "#0b5ed7",
      "#084297",
      "#063476",
    ]);
  });

  it("主题颜色：引擎按列给（每个基准色连续 5 档），色板按行画", () => {
    const engine = [
      "#a0", "#a1", "#a2", "#a3", "#a4", "#b0", "#b1", "#b2", "#b3", "#b4",
    ];
    expect(themeColorColumns(engine)).toBe(2);
    // 每行一个亮度档（由浅到深）、每列一个基准色
    expect(themeColorRows(engine)).toEqual(["#a0", "#b0", "#a1", "#b1", "#a2", "#b2", "#a3", "#b3", "#a4", "#b4"]);
    expect(themeColorRows([])).toEqual([]);
    // 不满一组时只画有的
    expect(themeColorRows(["#a0", "#a1", "#a2"])).toEqual(["#a0", "#a1", "#a2"]);
  });

  it("透明度百分比 ↔ 不透明度", () => {
    expect(toTransparency(1)).toBe(0);
    expect(toTransparency(0.25)).toBe(75);
    expect(toOpacity(30)).toBeCloseTo(0.7);
    expect(toOpacity(0)).toBe(1);
    expect(fillWithOpacity(solidFill("#ffffff"), 1.5).opacity).toBe(1);
    expect(fillWithOpacity(solidFill("#ffffff"), -1).opacity).toBe(0);
  });
});

describe("styleOptions · 回显与合并", () => {
  it("渲染项 → 填充 / 线条", () => {
    expect(fillOf(null)).toEqual(NO_FILL);
    expect(fillOf(connector())).toEqual(NO_FILL);
    expect(fillOf(shape({ fill_opacity: 0.4 }))).toEqual({
      kind: "solid",
      color: "#ffffff",
      opacity: 0.4,
      gradient: null,
    });
    expect(
      fillOf(shape({ gradient: { from: "#ffffff", to: "#0b5ed7", angle: 90, x1: 0, y1: 0, x2: 0, y2: 80 } })),
    ).toEqual(gradientFill("#ffffff", "#0b5ed7"));
    expect(strokeOf(null)).toEqual({ color: null, width: null, dash: null });
    expect(strokeOf(shape({ stroke_opacity: 0.5 }))).toEqual({
      color: "#191919",
      width: 1,
      dash: "solid",
      opacity: 0.5,
    });
  });

  it("线条补丁只带改动的字段", () => {
    expect(strokePatch({ width: 2 })).toEqual({ color: null, width: 2, dash: null });
    expect(strokePatch({ opacity: 0.5 })).toEqual({
      color: null,
      width: null,
      dash: null,
      opacity: 0.5,
    });
  });

  it("单端倍率沿用另一端，记忆两端后统一设置能清除独立值", () => {
    const current = { color: "#191919", width: 1, dash: "solid" as const, arrow_scale: 2 };
    const split = mergeStroke(current, { begin_arrow_scale: 0.75 });
    expect(sameStroke(split, current)).toBe(false);
    const read = parseLastUsedStyle({ stroke: split }).stroke;
    expect(sameStroke(read, { ...current, arrow_scale: 1, begin_arrow_scale: 0.75, end_arrow_scale: 2 })).toBe(true);
    const reset = mergeStroke(read, { arrow_scale: 1 });
    expect(reset.begin_arrow_scale).toBeUndefined();
    expect(reset.end_arrow_scale).toBeUndefined();
    expect(strokePatch({ end_arrow_scale: 3 })).toEqual({
      color: null, width: null, dash: null, end_arrow_scale: 3,
    });
  });

  it("在现有线条上改几个字段，补成整套", () => {
    const current = { color: "#191919", width: 1, dash: "solid" as const, opacity: 1 };
    expect(mergeStroke(current, { dash: "dash" })).toEqual({
      color: "#191919",
      width: 1,
      dash: "dash",
      opacity: 1,
    });
    // 没有回显对象（null）时只给出改动过的字段，透明度按不透明
    expect(mergeStroke(null, { width: 2 })).toEqual({
      color: null,
      width: 2,
      dash: null,
      opacity: 1,
    });
    // 字段级补丁里的 null 表示「不改」
    expect(mergeStroke(current, { color: null, width: null })).toEqual(current);
  });

  it("填充 / 线条的等价判断（颜色不分大小写，数值取两位小数）", () => {
    expect(sameFill(solidFill("#FFFFFF"), solidFill("#ffffff"))).toBe(true);
    expect(sameFill(solidFill("#ffffff", 0.5), solidFill("#ffffff", 0.504))).toBe(true);
    expect(sameFill(solidFill("#ffffff"), NO_FILL)).toBe(false);
    expect(sameFill(gradientFill("#ffffff", "#0b5ed7", 90), gradientFill("#ffffff", "#0B5ED7", 90))).toBe(true);
    expect(sameFill(gradientFill("#ffffff", "#0b5ed7", 90), gradientFill("#ffffff", "#0b5ed7", 0))).toBe(false);
    expect(sameFill(solidFill("#ffffff"), gradientFill("#ffffff", "#0b5ed7"))).toBe(false);
    expect(sameStroke({ color: "#ABCDEF", width: 1, dash: null }, { color: "#abcdef", width: 1.00001, dash: "solid" })).toBe(true);
    expect(sameStroke({ color: "#abcdef", width: 1, dash: null, opacity: 1 }, { color: "#abcdef", width: 1, dash: null, opacity: 0.5 })).toBe(false);
    expect(sameStroke(null, null)).toBe(false);
  });

  it("选中元素当前套的是哪一套快速样式", () => {
    const presets: QuickStyle[] = [
      {
        id: "solid",
        fill: solidFill("#4892ff"),
        stroke: { color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 },
        text: "#ffffff",
        begin_arrow: null,
        end_arrow: null,
      },
      {
        id: "thin",
        fill: NO_FILL,
        stroke: { color: "#191919", width: 1, dash: "solid", opacity: 1 },
        text: "#191919",
        begin_arrow: null,
        end_arrow: null,
      },
    ];
    // 填充、线条、文字色都对上才算
    expect(
      matchQuickStyle(presets, shape({ fill: "#4892ff", stroke: "#0b5ed7" }))?.id,
    ).toBe("solid");
    expect(
      matchQuickStyle(
        presets,
        shape({ fill: "#4892ff", stroke: "#0b5ed7", text: [{ style: { color: "#ff0000" } } as never] }),
      ),
    ).toBeNull();
    // 没有文字时不比文字色
    expect(matchQuickStyle(presets, shape({ fill: "#4892ff", stroke: "#0b5ed7" }))?.id).toBe(
      "solid",
    );
    // 连接线只比线条与箭头（填充面与文字色不比）
    const arrowed: QuickStyle = {
      ...presets[1],
      id: "arrow",
      begin_arrow: "none",
      end_arrow: "triangle",
    };
    expect(matchQuickStyle([arrowed], connector())?.id).toBe("arrow");
    expect(matchQuickStyle([arrowed], connector({ end_arrow: "open" }))).toBeNull();
    expect(matchQuickStyle([arrowed], connector({ stroke_width: 2 }))).toBeNull();
    expect(matchQuickStyle([arrowed], connector({ fill: "#ffffff", fill_opacity: 0 }))).toBeNull();
    expect(matchQuickStyle(presets, null)).toBeNull();
  });
});

describe("styleOptions · 分离按钮主体套用的值", () => {
  it("用过的用上次值，没用过的取主题默认", () => {
    const defaults = lastUsedOrTheme(
      { fill: null, stroke: null, shadow: null },
      ["#e8f1fd", "#4892ff"],
      "#0b5ed7",
    );
    expect(defaults.fill).toEqual(solidFill("#e8f1fd"));
    expect(defaults.stroke).toEqual({ color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 });
    expect(defaults.shadow).toEqual({
      kind: "set",
      color: "#000000",
      opacity: 0.3,
      blur: 6,
      offset_x: 3,
      offset_y: 3,
    });
    const stroke = { color: "#ff0000", width: 2, dash: "dash" as const, opacity: 1 };
    expect(lastUsedOrTheme({ fill: NO_FILL, stroke, shadow: { kind: "none" } }, [], "")).toEqual({
      fill: NO_FILL,
      stroke,
      shadow: { kind: "none" },
    });
  });

  it("从本地存储读回：字段不对的那一项按「没用过」算", () => {
    expect(parseLastUsedStyle(null)).toEqual({ fill: null, stroke: null, shadow: null });
    expect(parseLastUsedStyle("garbage")).toEqual({ fill: null, stroke: null, shadow: null });
    expect(
      parseLastUsedStyle({
        fill: { kind: "solid", color: "#ffffff", opacity: 0.5 },
        stroke: { color: "#191919", width: 2 },
        shadow: { kind: "none" },
      }),
    ).toEqual({
      fill: solidFill("#ffffff", 0.5),
      stroke: { color: "#191919", width: 2, dash: "solid", opacity: 1 },
      shadow: { kind: "none" },
    });
    // 类型不认、渐变缺终止色、线条缺粗细、阴影缺字段：各自是 null
    expect(
      parseLastUsedStyle({
        fill: { kind: "hatch", color: "#ffffff" },
        stroke: { color: "#191919" },
        shadow: { kind: "set", color: "#000000" },
      }),
    ).toEqual({ fill: null, stroke: null, shadow: null });
    expect(parseLastUsedStyle({ fill: { kind: "gradient", color: "#ffffff" } }).fill).toBeNull();
    expect(
      parseLastUsedStyle({
        shadow: { kind: "set", color: "#000000", opacity: 0.4, blur: 3, offset_x: 1, offset_y: -1 },
      }).shadow,
    ).toEqual({ kind: "set", color: "#000000", opacity: 0.4, blur: 3, offset_x: 1, offset_y: -1 });
  });
});

describe("styleOptions · 快捷键表", () => {
  const press = (key: string, mod = false, shift = false) => ({
    key,
    metaKey: mod,
    ctrlKey: false,
    shiftKey: shift,
    altKey: false,
  });

  it("按下 Shift 后方括号和花括号都能置顶或置底，不能误触逐层移动", () => {
    for (const key of ["]", "}"]) {
      expect(matchesShortcut(press(key, true, true), "bringToFront")).toBe(true);
      expect(matchesShortcut(press(key, true, true), "bringForward")).toBe(false);
    }
    for (const key of ["[", "{"]) {
      expect(matchesShortcut(press(key, true, true), "sendToBack")).toBe(true);
      expect(matchesShortcut(press(key, true, true), "sendBackward")).toBe(false);
    }
    expect(matchesShortcut(press("}", true), "bringForward")).toBe(false);
    expect(matchesShortcut(press("{", false, true), "sendToBack")).toBe(false);
  });

  it("键位：修饰键必须正好一致", () => {
    expect(matchesShortcut(press("]", true, true), "bringToFront")).toBe(true);
    expect(matchesShortcut(press("]", true), "bringToFront")).toBe(false);
    expect(matchesShortcut(press("]", true), "bringForward")).toBe(true);
    expect(matchesShortcut(press("d", true, true), "distributeH")).toBe(true);
    // 不带 Shift 的 Cmd/Ctrl + D 是「再制」，不是等间距
    expect(matchesShortcut(press("d", true), "distributeH")).toBe(false);
    expect(matchesShortcut(press("ArrowLeft", true, true), "alignLeft")).toBe(true);
    // 不带修饰键的方向键是微调
    expect(matchesShortcut(press("ArrowLeft"), "alignLeft")).toBe(false);
    // Ctrl 与 Cmd 等价
    expect(
      matchesShortcut({ key: "L", metaKey: false, ctrlKey: true, shiftKey: false, altKey: false }, "toggleLock"),
    ).toBe(true);
    // 多按了 Alt 也算锁定键（Alt 不参与这张表的匹配）
    expect(
      matchesShortcut(
        { key: "l", metaKey: true, ctrlKey: false, shiftKey: false, altKey: true },
        "toggleLock",
      ),
    ).toBe(true);
  });

  it("与已有快捷键不冲突：撤销重做 / 全选 / 剪贴板 / 组合 / 删除都不在表里", () => {
    const taken = [
      ["z", false],
      ["y", false],
      ["a", false],
      ["c", false],
      ["x", false],
      ["v", false],
      ["d", false],
      ["g", false],
    ] as const;
    for (const id of Object.keys(SHORTCUTS) as Array<keyof typeof SHORTCUTS>) {
      for (const [key, shift] of taken) {
        expect(
          matchesShortcut(press(key, true, shift), id),
          `${id} 抢了 ${key}`,
        ).toBe(false);
      }
    }
    // 带 Shift 的那几个旧键（重做、取消组合）也不能被抢
    for (const id of Object.keys(SHORTCUTS) as Array<keyof typeof SHORTCUTS>) {
      expect(matchesShortcut(press("z", true, true), id), id).toBe(false);
      expect(matchesShortcut(press("g", true, true), id), id).toBe(false);
    }
  });

  it("显示文字：Mac 用符号，其余平台写 Ctrl / Shift", () => {
    expect(shortcutLabel("bringToFront", true)).toBe("⇧⌘]");
    expect(shortcutLabel("bringForward", true)).toBe("⌘]");
    expect(shortcutLabel("alignLeft", true)).toBe("⇧⌘←");
    expect(shortcutLabel("toggleLock", false)).toBe("Ctrl+L");
    expect(shortcutLabel("distributeH", false)).toBe("Ctrl+Shift+D");
    expect(shortcutLabel("alignBottom", false)).toBe("Ctrl+Shift+↓");
  });
});

describe("styleOptions · 图案 / 纹理填充与阴影的种类", () => {
  const brick: Fill = {
    kind: "pattern",
    color: "#191919",
    opacity: 1,
    gradient: null,
    tile: { style: "brick", background: "#fff8ef" },
  };

  it("渲染项的回显：图案 / 纹理时 `fill` 是背景色，前景色与样式来自渲染项的 `pattern`", () => {
    expect(
      fillOf(
        shape({
          fill: "#fff8ef",
          pattern: {
            kind: "texture",
            style: "weave",
            foreground: "#515a6e",
            background: "#fff8ef",
            width: 16,
            height: 16,
            shapes: [],
          },
        }),
      ),
    ).toEqual({
      kind: "texture",
      color: "#515a6e",
      opacity: 1,
      gradient: null,
      tile: { style: "weave", background: "#fff8ef" },
    });
  });

  it("两个填充等价要比单元：样式或背景色不同就不算同一套", () => {
    expect(sameFill(brick, { ...brick })).toBe(true);
    expect(sameFill(brick, { ...brick, tile: { style: "dots", background: "#fff8ef" } })).toBe(false);
    expect(sameFill(brick, { ...brick, tile: { style: "brick", background: "#ffffff" } })).toBe(false);
    // 一个带单元、一个不带：不算同一套
    expect(sameFill(brick, { ...brick, tile: undefined })).toBe(false);
    expect(sameFill(solidFill("#ffffff"), { ...solidFill("#ffffff"), tile: { style: "brick", background: "#fff8ef" } })).toBe(false);
  });

  it("本地存储读回：图案 / 纹理带单元才留；缺单元的按「没用过」算", () => {
    expect(
      parseLastUsedStyle({
        fill: { kind: "pattern", color: "#191919", opacity: 1, tile: { style: "brick", background: "#fff8ef" } },
      }).fill,
    ).toEqual(brick);
    expect(
      parseLastUsedStyle({ fill: { kind: "pattern", color: "#191919", opacity: 1 } }).fill,
    ).toBeNull();
    // 样式不认、背景色空：都按「没用过」
    expect(
      parseLastUsedStyle({
        fill: { kind: "texture", color: "#191919", opacity: 1, tile: { style: "hatch", background: "#ffffff" } },
      }).fill,
    ).toBeNull();
    expect(
      parseLastUsedStyle({
        fill: { kind: "texture", color: "#191919", opacity: 1, tile: { style: "weave", background: "" } },
      }).fill,
    ).toBeNull();
  });

  it("本地存储读回：阴影的种类有就带上，没有就不带（后端按向外投影补默认）", () => {
    const base = { kind: "set", color: "#000000", opacity: 0.3, blur: 6, offset_x: 3, offset_y: 3 };
    expect(parseLastUsedStyle({ shadow: base }).shadow).toEqual(base);
    expect(
      parseLastUsedStyle({ shadow: { ...base, shadow_kind: "perspective" } }).shadow,
    ).toEqual({ ...base, shadow_kind: "perspective" });
    // 种类不认：按向外投影（不带字段）
    expect(
      parseLastUsedStyle({ shadow: { ...base, shadow_kind: "glow" } }).shadow,
    ).toEqual(base);
  });
});
