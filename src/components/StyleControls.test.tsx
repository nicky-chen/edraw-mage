import { useState } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { STANDARD_COLORS, shadeColor } from "@/lib/styleOptions";
import type { Fill } from "@/lib/types/bindings/Fill";
import type { StrokePatch } from "@/lib/types/bindings/StrokePatch";

import {
  BrightnessSlider,
  ChoiceGroup,
  ComingSoon,
  FillEditor,
  FillKindChoices,
  LineEditor,
  PickFeedback,
  ShadowKindChoices,
  SliderField,
  StyleColorSwatches,
} from "./StyleControls";

/** 两个基准色 × 5 档：与引擎下发的顺序一致（每个基准色连续 5 档）。 */
const BASES = ["#0b5ed7", "#c0392b"];
const VARIANTS = [60, 30, 0, -30, -45];
const themeColors = BASES.flatMap((base) => VARIANTS.map((amount) => shadeColor(base, amount)));
/** 同一批颜色按行排：每行一个亮度档、每列一个基准色。 */
const byRows = VARIANTS.flatMap((amount) => BASES.map((base) => shadeColor(base, amount)));

const NO_FILL = { kind: "none", color: null, opacity: 1, gradient: null } as const;
const solid = (color: string, opacity = 1) =>
  ({ kind: "solid", color, opacity, gradient: null }) as const;
const GRADIENT = {
  kind: "gradient",
  color: "#c0392b",
  opacity: 1,
  gradient: { to: "#0b5ed7", angle: 90 },
} as const;
const STROKE = { color: "#0b5ed7", width: 1, dash: "solid", opacity: 1 } as const;

/** 押着高亮状态的按钮 / 单选项。 */
const pressed = () =>
  screen.getAllByRole("button").filter((node) => node.getAttribute("aria-pressed") === "true");

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("StyleColorSwatches · 分区色板（取色的唯一调用点）", () => {
  it("主题颜色按行画（每行一个亮度档）、标准颜色 12 列、第一格可以是「无」", () => {
    render(
      <StyleColorSwatches
        themeColors={themeColors}
        standardColors={STANDARD_COLORS}
        noneLabel="无填充"
        noneActive
        onPick={vi.fn()}
      />,
    );
    const theme = screen.getByRole("group", { name: "主题颜色" });
    const standard = screen.getByRole("group", { name: "标准颜色" });
    expect(
      within(theme)
        .getAllByRole("button")
        .map((button) => button.getAttribute("aria-label")),
    ).toEqual(byRows);
    expect(within(standard).getAllByRole("button")).toHaveLength(STANDARD_COLORS.length);
    expect(screen.getByRole("button", { name: "无填充" })).toHaveAttribute("aria-pressed", "true");
    // 没给 noneLabel 就没有「无」这一格
    expect(pressed()).toHaveLength(1);
  });

  it("当前值高亮（不分大小写）；多选不一致（不给 value）时没有高亮", () => {
    const { rerender } = render(
      <StyleColorSwatches
        themeColors={themeColors}
        standardColors={STANDARD_COLORS}
        value="#0B5ED7"
        onPick={vi.fn()}
      />,
    );
    expect(screen.getByRole("button", { name: "#0b5ed7" })).toHaveAttribute("aria-pressed", "true");
    expect(pressed()).toHaveLength(1);
    rerender(
      <StyleColorSwatches
        themeColors={themeColors}
        standardColors={STANDARD_COLORS}
        value={null}
        onPick={vi.fn()}
      />,
    );
    expect(pressed()).toHaveLength(0);
  });

  it("取色给出色值；点「无」走 onPickNone；置灰时都不能点", () => {
    const onPick = vi.fn();
    const onPickNone = vi.fn();
    const { rerender } = render(
      <StyleColorSwatches
        themeColors={themeColors}
        standardColors={STANDARD_COLORS}
        noneLabel="无线条"
        onPick={onPick}
        onPickNone={onPickNone}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onPick).toHaveBeenCalledWith("#c0392b");
    fireEvent.click(screen.getByRole("button", { name: "无线条" }));
    expect(onPickNone).toHaveBeenCalledTimes(1);
    rerender(
      <StyleColorSwatches
        themeColors={themeColors}
        standardColors={STANDARD_COLORS}
        noneLabel="无线条"
        onPick={onPick}
        onPickNone={onPickNone}
        disabled
      />,
    );
    expect(screen.getByRole("button", { name: "#c0392b" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "无线条" })).toBeDisabled();
  });

  it("套了 PickFeedback：取值后调一次回调（功能区弹层用它收起）；不套就不调", () => {
    const after = vi.fn();
    render(
      <>
        <PickFeedback onPick={after}>
          <StyleColorSwatches themeColors={themeColors} standardColors={[]} onPick={vi.fn()} />
        </PickFeedback>
        <StyleColorSwatches themeColors={[]} standardColors={["#123456"]} onPick={vi.fn()} />
      </>,
    );
    fireEvent.click(screen.getByRole("button", { name: "#0b5ed7" }));
    expect(after).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "#123456" }));
    expect(after).toHaveBeenCalledTimes(1);
  });
});

describe("ChoiceGroup / ComingSoon / FillKindChoices", () => {
  it("选项组：当前值高亮，null 不高亮；取值后调回调", () => {
    const onPick = vi.fn();
    const after = vi.fn();
    render(
      <PickFeedback onPick={after}>
        <ChoiceGroup
          label="粗细"
          choices={[
            { value: 1, label: "1 pt" },
            { value: 2, label: "2 pt" },
          ]}
          value={2}
          onPick={onPick}
        />
        <ChoiceGroup
          label="线型"
          choices={[{ value: "solid", label: "实线" }]}
          value={null}
          onPick={vi.fn()}
        />
      </PickFeedback>,
    );
    const width = screen.getByRole("group", { name: "粗细" });
    expect(within(width).getByRole("button", { name: "2 pt" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(width).getByRole("button", { name: "1 pt" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(
      within(screen.getByRole("group", { name: "线型" })).getByRole("button", { name: "实线" }),
    ).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(within(width).getByRole("button", { name: "1 pt" }));
    expect(onPick).toHaveBeenCalledWith(1);
    expect(after).toHaveBeenCalledTimes(1);
  });

  it("还没做的项：摆出来但不可用，提示统一是「即将推出」", () => {
    render(
      <>
        <ComingSoon label="图案填充" kind="radio" />
        <ComingSoon label="保护清单…" kind="item" />
        <ComingSoon label="线头样式" kind="chip" />
      </>,
    );
    for (const label of ["图案填充", "保护清单…", "线头样式"]) {
      const node = screen.getByText(label);
      expect(node).toHaveAttribute("aria-disabled", "true");
      expect(node).toHaveAttribute("title", `${label}（即将推出）`);
    }
  });

  it("填充类型：无填充 / 单色 / 渐变 / 图案 / 纹理和单色渐变可用；没有当前值时都不打点", () => {
    const onPick = vi.fn();
    const { unmount } = render(<FillKindChoices value="solid" onPick={onPick} />);
    const group = () => screen.getByRole("radiogroup", { name: "填充类型" });
    expect(within(group()).getByRole("radio", { name: "单色填充" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(group()).getByRole("radio", { name: "渐变填充" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
    fireEvent.click(within(group()).getByRole("radio", { name: "单色渐变填充" }));
    expect(onPick).toHaveBeenCalledWith("mono");
    fireEvent.click(within(group()).getByRole("radio", { name: "渐变填充" }));
    expect(onPick).toHaveBeenCalledWith("gradient");
    // 图案 / 纹理是可用项
    fireEvent.click(within(group()).getByRole("radio", { name: "图案填充" }));
    expect(onPick).toHaveBeenLastCalledWith("pattern");
    fireEvent.click(within(group()).getByRole("radio", { name: "纹理填充" }));
    expect(onPick).toHaveBeenLastCalledWith("texture");
    unmount();
    render(<FillKindChoices value={null} onPick={vi.fn()} />);
    expect(
      screen.getAllByRole("radio").filter((radio) => radio.getAttribute("aria-checked") === "true"),
    ).toHaveLength(0);
  });
});

describe("SliderField / BrightnessSlider", () => {
  it("滑杆 + 步进：改动就提交；行里已经有名字，输入框前不再重复显示", () => {
    const onCommit = vi.fn();
    const { rerender } = render(<SliderField label="透明度" value={20} onCommit={onCommit} />);
    const slider = screen.getByRole("slider", { name: "透明度" });
    expect(screen.getAllByText("透明度")).toHaveLength(1);
    fireEvent.change(slider, { target: { value: "55" } });
    expect(onCommit).toHaveBeenCalledWith(55);
    expect(slider).toHaveValue("55");
    // 等待回显期间接着拖：按最新的草稿显示
    fireEvent.change(slider, { target: { value: "60" } });
    expect(onCommit).toHaveBeenLastCalledWith(60);
    expect(slider).toHaveValue("60");
    // 引擎的回显到了：显示外面的值
    rerender(<SliderField label="透明度" value={60} onCommit={onCommit} />);
    expect(screen.getByRole("slider", { name: "透明度" })).toHaveValue("60");
    // 换了选中元素（外面的值被别处改了）：跟着外面的值
    rerender(<SliderField label="透明度" value={0} onCommit={onCommit} />);
    expect(screen.getByRole("slider", { name: "透明度" })).toHaveValue("0");
  });

  it("步进输入框提交也走同一个回调并夹到范围", () => {
    const onCommit = vi.fn();
    render(<SliderField label="透明度" value={20} onCommit={onCommit} />);
    const input = screen.getByRole("textbox", { name: "透明度" });
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: "150" } });
    fireEvent.blur(input);
    expect(onCommit).toHaveBeenCalledWith(100);
  });

  it("亮度是纯视图：拖动时按住按下那一刻的底色，松手回到 0；换了底色也回到 0", () => {
    const commits: string[] = [];
    // 每次提交都把结果当成新的底色（引擎回显就是这样）
    function Host({ initial = "#0b5ed7" }: { initial?: string }) {
      const [base, setBase] = useState(initial);
      return (
        <BrightnessSlider
          base={base}
          onCommit={(color) => {
            commits.push(color);
            setBase(color);
          }}
        />
      );
    }
    render(<Host />);
    const slider = screen.getByRole("slider", { name: "亮度" });
    expect(slider).toHaveValue("0");
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "30" } });
    expect(commits).toEqual([shadeColor("#0b5ed7", 30)]);
    // 底色已经跟着变了，但还按着：仍以按下那一刻的颜色算
    fireEvent.change(slider, { target: { value: "60" } });
    expect(commits).toEqual([shadeColor("#0b5ed7", 30), shadeColor("#0b5ed7", 60)]);
    fireEvent.pointerUp(slider);
    expect(slider).toHaveValue("0");
    // 没按下的改动（键盘）：以当前底色算
    fireEvent.change(slider, { target: { value: "-45" } });
    expect(commits.at(-1)).toBe(shadeColor(shadeColor("#0b5ed7", 60), -45));
    fireEvent.keyUp(slider, { key: "ArrowLeft" });
    expect(slider).toHaveValue("0");
  });

  it("亮度换了底色（换了选中元素）回到 0；禁用时不响应", () => {
    const onCommit = vi.fn();
    const { rerender } = render(<BrightnessSlider base="#ff0000" onCommit={onCommit} />);
    const slider = screen.getByRole("slider", { name: "亮度" });
    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: "20" } });
    fireEvent.pointerUp(slider);
    expect(onCommit).toHaveBeenLastCalledWith(shadeColor("#ff0000", 20));
    fireEvent.change(slider, { target: { value: "20" } });
    expect(slider).toHaveValue("20");
    rerender(<BrightnessSlider base="#00ff00" onCommit={onCommit} />);
    expect(screen.getByRole("slider", { name: "亮度" })).toHaveValue("0");
    rerender(<BrightnessSlider base="#00ff00" disabled onCommit={onCommit} />);
    expect(screen.getByRole("slider", { name: "亮度" })).toBeDisabled();
  });
});

describe("FillEditor", () => {
  const setup = (value: typeof NO_FILL | null) => {
    const onChange = vi.fn();
    const view = render(
      <FillEditor
        value={value}
        fallbackColor="#e8f1fd"
        themeColors={themeColors}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    return { onChange, unmount: view.unmount };
  };

  it("没选中：整块置灰、不高亮", () => {
    setup(null);
    expect(screen.getByRole("radio", { name: "单色填充" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "#0b5ed7" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "透明度" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "无填充" })).toHaveAttribute("aria-pressed", "false");
    expect(
      within(screen.getByRole("radiogroup", { name: "填充类型" }))
        .getAllByRole("radio")
        .filter((r) => r.getAttribute("aria-checked") === "true"),
    ).toHaveLength(0);
  });

  it("从无填充切到单色 / 渐变：用回退的颜色；渐变默认自上而下、终止色是起始色加深", () => {
    const { onChange } = setup(NO_FILL);
    expect(screen.getByRole("radio", { name: "无填充" })).toHaveAttribute("aria-checked", "true");
    fireEvent.click(screen.getByRole("radio", { name: "单色填充" }));
    expect(onChange).toHaveBeenLastCalledWith(solid("#e8f1fd"));
    fireEvent.click(screen.getByRole("radio", { name: "渐变填充" }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "gradient",
      color: "#e8f1fd",
      opacity: 1,
      gradient: { to: shadeColor("#e8f1fd", -45), angle: 90 },
    });
  });

  it("取色 / 亮度 / 透明度：每次给出改完的整套填充；高亮跟着回显走；无填充时透明度与亮度不可用", () => {
    const onChange = vi.fn();
    // 回显对象：每次改动照引擎回显那样换成改完的填充
    function Host() {
      const [fill, setFill] = useState<Fill>(solid("#0b5ed7", 0.8));
      return (
        <FillEditor
          value={fill}
          fallbackColor="#e8f1fd"
          themeColors={themeColors}
          standardColors={[]}
          onChange={(next) => {
            onChange(next);
            setFill(next);
          }}
        />
      );
    }
    render(<Host />);
    expect(screen.getByRole("button", { name: "#0b5ed7" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onChange).toHaveBeenLastCalledWith(solid("#c0392b", 0.8));
    expect(screen.getByRole("button", { name: "#c0392b" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.change(screen.getByRole("slider", { name: "透明度" }), { target: { value: "25" } });
    expect(onChange).toHaveBeenLastCalledWith(solid("#c0392b", 0.75));
    fireEvent.change(screen.getByRole("slider", { name: "亮度" }), { target: { value: "30" } });
    expect(onChange).toHaveBeenLastCalledWith(solid(shadeColor("#c0392b", 30), 0.75));
    fireEvent.click(screen.getByRole("button", { name: "无填充" }));
    expect(onChange).toHaveBeenLastCalledWith(NO_FILL);
    expect(screen.getByRole("radio", { name: "无填充" })).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("slider", { name: "透明度" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "亮度" })).toBeDisabled();
  });

  it("无填充时取色直接得到单色", () => {
    const { onChange } = setup(NO_FILL);
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onChange).toHaveBeenLastCalledWith(solid("#c0392b"));
  });

  it("渐变：色板改的是选中的那一端（默认起始颜色），角度可改", () => {
    const onChange = vi.fn();
    render(
      <FillEditor
        value={GRADIENT}
        fallbackColor="#e8f1fd"
        themeColors={themeColors}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    expect(screen.getByRole("button", { name: "起始颜色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    // 色板高亮的是起始颜色
    expect(screen.getByRole("button", { name: "#c0392b" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "#9dbfef" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...GRADIENT, color: "#9dbfef" });
    fireEvent.click(screen.getByRole("button", { name: "终止颜色" }));
    expect(screen.getByRole("button", { name: "终止颜色" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "#0b5ed7" })).toHaveAttribute("aria-pressed", "true");
    const dark = shadeColor("#c0392b", -45);
    fireEvent.click(screen.getByRole("button", { name: dark }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...GRADIENT,
      gradient: { to: dark, angle: 90 },
    });
    const angle = screen.getByRole("textbox", { name: "角度" });
    expect(angle).toHaveValue("90");
    fireEvent.focus(angle);
    fireEvent.change(angle, { target: { value: "0" } });
    fireEvent.blur(angle);
    expect(onChange).toHaveBeenLastCalledWith({
      ...GRADIENT,
      gradient: { to: "#0b5ed7", angle: 0 },
    });
  });
});

describe("LineEditor", () => {
  const setup = (
    value: StrokePatch | null,
    extra: Partial<Parameters<typeof LineEditor>[0]> = {},
  ) => {
    const onChange = vi.fn();
    const onArrowChange = vi.fn();
    const view = render(
      <LineEditor
        value={value}
        fallbackColor="#0b5ed7"
        fallbackWidth={2}
        themeColors={themeColors}
        standardColors={[]}
        onChange={onChange}
        onArrowChange={onArrowChange}
        {...extra}
      />,
    );
    return { onChange, onArrowChange, unmount: view.unmount };
  };
  /** 「无线条 / 线条」那组（色板里的「无线条」格同名，得限定范围）。 */
  const onOff = (name: string) =>
    within(screen.getByRole("group", { name: "线条" })).getByRole("button", { name });

  it("没选中：整块置灰", () => {
    setup(null);
    expect(onOff("线条")).toBeDisabled();
    expect(screen.getByRole("button", { name: "虚线" })).toBeDisabled();
    expect(screen.getByRole("slider", { name: "透明度" })).toBeDisabled();
  });

  it("无线条 ↔ 线条：找回线条时用回退的粗细；当前状态高亮；没有线时粗细 / 线型不高亮", () => {
    const { onChange } = setup({ ...STROKE, width: 0 });
    expect(onOff("无线条")).toHaveAttribute("aria-pressed", "true");
    // 色板第一格的「无线条」也高亮（与开关同名，排在开关后面）
    expect(screen.getAllByRole("button", { name: "无线条" })[1]).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(onOff("线条")).toHaveAttribute("aria-pressed", "false");
    expect(
      within(screen.getByRole("group", { name: "粗细" })).getByRole("button", { name: "1 pt" }),
    ).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("slider", { name: "透明度" })).toBeDisabled();
    fireEvent.click(onOff("线条"));
    expect(onChange).toHaveBeenLastCalledWith({ width: 2 });
    fireEvent.click(screen.getAllByRole("button", { name: "无线条" })[1] as HTMLElement);
    expect(onChange).toHaveBeenLastCalledWith({ width: 0 });
  });

  it("没有颜色的无线条找回线条时连颜色一起给；取色也会把线找回来", () => {
    const { onChange } = setup({ color: null, width: 0, dash: null, opacity: 1 });
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(onOff("线条"));
    expect(onChange).toHaveBeenLastCalledWith({ width: 2, color: "#0b5ed7" });
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onChange).toHaveBeenLastCalledWith({ width: 2, color: "#c0392b" });
  });

  it("只下发改动的字段：粗细 / 自定义粗细 / 线型 / 颜色 / 透明度；当前值高亮", () => {
    const { onChange } = setup(STROKE);
    const inGroup = (group: string, name: string) =>
      within(screen.getByRole("group", { name: group })).getByRole("button", { name });
    expect(inGroup("粗细", "1 pt")).toHaveAttribute("aria-pressed", "true");
    expect(inGroup("虚线", "实线")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "#0b5ed7" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(inGroup("粗细", "2 pt"));
    expect(onChange).toHaveBeenLastCalledWith({ width: 2 });
    fireEvent.click(inGroup("虚线", "双点划线"));
    expect(onChange).toHaveBeenLastCalledWith({ dash: "dash_dot_dot" });
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onChange).toHaveBeenLastCalledWith({ color: "#c0392b" });
    fireEvent.change(screen.getByRole("slider", { name: "透明度" }), { target: { value: "40" } });
    expect(onChange).toHaveBeenLastCalledWith({ opacity: 0.6 });
    const custom = screen.getByRole("textbox", { name: "自定义粗细" });
    fireEvent.focus(custom);
    fireEvent.change(custom, { target: { value: "0.75" } });
    fireEvent.blur(custom);
    expect(onChange).toHaveBeenLastCalledWith({ width: 0.75 });
  });

  it("档位之外的线宽：预置都不高亮，自定义输入框显示它", () => {
    setup({ ...STROKE, width: 0.75 });
    expect(
      within(screen.getByRole("group", { name: "粗细" }))
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true"),
    ).toHaveLength(0);
    expect(screen.getByRole("textbox", { name: "自定义粗细" })).toHaveValue("0.75");
  });

  it("箭头：只在给了 arrows 时显示；值是 null 时列出但不高亮", () => {
    const plain = setup(STROKE);
    expect(screen.queryByRole("group", { name: "起点箭头" })).not.toBeInTheDocument();
    plain.unmount();
    const { onArrowChange, unmount } = setup(STROKE, {
      arrows: { begin: "none", end: "triangle" },
    });
    const begin = () => screen.getByRole("group", { name: "起点箭头" });
    const end = () => screen.getByRole("group", { name: "终点箭头" });
    expect(within(end()).getByRole("button", { name: "三角" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(within(begin()).getByRole("button", { name: "无" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(within(begin()).getByRole("button", { name: "菱形" }));
    expect(onArrowChange).toHaveBeenCalledWith("begin", "diamond");
    unmount();
    setup(STROKE, { arrows: null });
    expect(
      within(screen.getByRole("group", { name: "终点箭头" }))
        .getAllByRole("button")
        .filter((b) => b.getAttribute("aria-pressed") === "true"),
    ).toHaveLength(0);
  });

  it("线帽与箭头倍率单独下发，透明线可以恢复", () => {
    const { onChange } = setup(
      { ...STROKE, opacity: 0 },
      { arrows: { begin: "none", end: "triangle" } },
    );
    fireEvent.click(screen.getByRole("button", { name: "方头" }));
    expect(onChange).toHaveBeenLastCalledWith({ line_cap: "square" });
    fireEvent.click(screen.getByRole("button", { name: "150%" }));
    expect(onChange).toHaveBeenLastCalledWith({ arrow_scale: 1.5 });
    const sizes = within(screen.getByRole("group", { name: "箭头大小" }));
    fireEvent.click(sizes.getByRole("button", { name: "起点" }));
    expect(onChange).toHaveBeenCalledTimes(2);
    fireEvent.click(sizes.getByRole("button", { name: "75%" }));
    expect(onChange).toHaveBeenLastCalledWith({ begin_arrow_scale: 0.75 });
    fireEvent.click(sizes.getByRole("button", { name: "终点" }));
    fireEvent.click(sizes.getByRole("button", { name: "300%" }));
    expect(onChange).toHaveBeenLastCalledWith({ end_arrow_scale: 3 });
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onChange).toHaveBeenLastCalledWith({ color: "#c0392b", opacity: 1 });
    fireEvent.click(screen.getByRole("button", { name: "双线" }));
    expect(onChange).toHaveBeenLastCalledWith({ compound: "double" });
    fireEvent.click(screen.getByRole("button", { name: "渐变线" }));
    expect(onChange).toHaveBeenLastCalledWith({
      line_gradient: { angle: 0, to: expect.any(String) },
    });
    fireEvent.click(screen.getByRole("button", { name: "单色线" }));
    expect(onChange).toHaveBeenLastCalledWith({ clear_line_gradient: true });
  });
});

// ---- 阴影与填充的种类扩展（图案 / 纹理填充、内阴影 / 透视阴影） ----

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

describe("FillEditor · 图案 / 纹理填充", () => {
  const PATTERN: Fill = {
    kind: "pattern",
    color: "#191919",
    opacity: 1,
    gradient: null,
    tile: { style: "dots", background: "#fff8ef" },
  };

  it("样式网格只列当前种类的样式、当前样式高亮；点选给出换样式的整套填充", async () => {
    const onChange = vi.fn();
    render(
      <FillEditor
        value={PATTERN}
        fallbackColor="#ffffff"
        fallbackForeground="#191919"
        themeColors={[]}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    const grid = await screen.findByRole("radiogroup", { name: "图案样式" });
    expect(within(grid).getAllByRole("radio")).toHaveLength(2);
    expect(within(grid).getByRole("radio", { name: "点阵" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(grid).getByRole("radio", { name: "斜线" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...PATTERN,
      tile: { style: "diagonal", background: "#fff8ef" },
    });
  });

  it("前景 / 背景色切换：色板改的是选中的那一端，透明度照常生效", async () => {
    const onChange = vi.fn();
    render(
      <FillEditor
        value={PATTERN}
        fallbackColor="#ffffff"
        fallbackForeground="#191919"
        themeColors={themeColors}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    // 默认改前景色；切到背景色后同一块色板改的是背景色
    expect(screen.getByRole("button", { name: "前景色" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "背景色" }));
    expect(screen.getByRole("button", { name: "背景色" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "#0b5ed7" }));
    expect(onChange).toHaveBeenLastCalledWith({
      ...PATTERN,
      tile: { style: "dots", background: "#0b5ed7" },
    });
    fireEvent.click(screen.getByRole("button", { name: "前景色" }));
    fireEvent.click(screen.getByRole("button", { name: "#c0392b" }));
    expect(onChange).toHaveBeenLastCalledWith({ ...PATTERN, color: "#c0392b" });
    fireEvent.change(screen.getByRole("slider", { name: "透明度" }), { target: { value: "25" } });
    expect(onChange).toHaveBeenLastCalledWith({ ...PATTERN, opacity: 0.75 });
  });

  it("从单色切到图案 / 纹理：前景色沿用、背景用回退色、样式取种类的默认；纹理网格只列纹理", async () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <FillEditor
        value={solid("#0b5ed7")}
        fallbackColor="#e8f1fd"
        fallbackForeground="#191919"
        themeColors={[]}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "图案填充" }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "pattern",
      color: "#0b5ed7",
      opacity: 1,
      gradient: null,
      tile: { style: "diagonal", background: "#e8f1fd" },
    });
    fireEvent.click(screen.getByRole("radio", { name: "纹理填充" }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "texture",
      color: "#0b5ed7",
      opacity: 1,
      gradient: null,
      tile: { style: "weave", background: "#e8f1fd" },
    });
    rerender(
      <FillEditor
        value={{
          kind: "texture",
          color: "#191919",
          opacity: 1,
          gradient: null,
          tile: { style: "weave", background: "#fff8ef" },
        }}
        fallbackColor="#ffffff"
        fallbackForeground="#191919"
        themeColors={[]}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    expect(
      within(await screen.findByRole("radiogroup", { name: "纹理样式" })).getAllByRole("radio"),
    ).toHaveLength(1);

    // 前后景撞成同一个色（默认白底切过来）：前景退回主题线条色，图案才看得见
    rerender(
      <FillEditor
        value={solid("#ffffff")}
        fallbackColor="#ffffff"
        fallbackForeground="#191919"
        themeColors={[]}
        standardColors={[]}
        onChange={onChange}
      />,
    );
    fireEvent.click(screen.getByRole("radio", { name: "图案填充" }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "pattern",
      color: "#191919",
      opacity: 1,
      gradient: null,
      tile: { style: "diagonal", background: "#ffffff" },
    });
  });

  it("重按保留自定义渐变，换类型从主色继承亮度与透明度，混选可统一", () => {
    const onChange = vi.fn();
    const props = { fallbackColor: "#ffffff", themeColors: [], standardColors: [], onChange };
    const tone = { base: "#000000", percent: 10 };
    const value: Fill = {
      kind: "gradient", color: "#191919", opacity: 0.4, tone,
      gradient: { to: "#ffaabb", angle: 37 },
    };
    const { rerender } = render(<FillEditor {...props} value={value} />);
    const pick = (name: string) => fireEvent.click(screen.getByRole("radio", { name }));
    fireEvent.click(screen.getByRole("button", { name: "终止颜色" }));
    pick("渐变填充");
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "终止颜色" })).toHaveAttribute("aria-pressed", "true");
    pick("单色填充");
    expect(onChange).toHaveBeenLastCalledWith({ ...solid("#191919"), tone, opacity: 0.4 });
    pick("单色渐变填充");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({
      tone, opacity: 0.4, gradient: expect.objectContaining({ angle: 37 }),
    }));
    rerender(<FillEditor {...props} value={value} mixed />);
    pick("渐变填充");
    expect(onChange).toHaveBeenLastCalledWith(value);
    const pattern = { ...PATTERN, opacity: 0.4, tone, end_tone: { base: "#ffffff", percent: -5 } };
    rerender(<FillEditor {...props} value={pattern} />);
    fireEvent.click(screen.getByRole("button", { name: "背景色" }));
    pick("纹理填充");
    expect(onChange).toHaveBeenLastCalledWith({
      ...pattern, kind: "texture", tile: { style: "weave", background: "#fff8ef" },
    });
    pick("渐变填充");
    expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ tone, opacity: 0.4, color: "#191919" }));
    expect(onChange.mock.lastCall?.[0]).not.toHaveProperty("end_tone");
  });

  it("右侧六种填充入口按序排列，单色渐变跟随基色", () => {
    const onChange = vi.fn();
    const { rerender } = render(
      <FillEditor
        value={PATTERN}
        fallbackColor="#ffffff"
        fallbackForeground="#191919"
        themeColors={[]}
        standardColors={[]}
        kindControl="segments"
        onChange={onChange}
      />,
    );
    const group = screen.getByRole("group", { name: "填充类型" });
    expect(
      within(group)
        .getAllByRole("button")
        .map((node) => node.textContent),
    ).toEqual(["无填充", "单色填充", "渐变填充", "单色渐变填充", "图案填充", "纹理填充"]);
    expect(within(group).getByRole("button", { name: "图案填充" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    fireEvent.click(within(group).getByRole("button", { name: "纹理填充" }));
    expect(onChange).toHaveBeenLastCalledWith({
      kind: "texture",
      color: "#191919",
      opacity: 1,
      gradient: null,
      tile: { style: "weave", background: "#fff8ef" },
    });
    rerender(
      <FillEditor
        value={NO_FILL}
        fallbackColor="#ffffff"
        themeColors={[]}
        standardColors={[]}
        kindControl="segments"
        onChange={onChange}
      />,
    );
    expect(
      within(group)
        .getAllByRole("button")
        .filter((node) => node.getAttribute("aria-pressed") === "true"),
    ).toHaveLength(1);
    fireEvent.click(within(group).getByRole("button", { name: "单色渐变填充" }));
    expect(onChange).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: "gradient",
        color: "#ffffff",
        gradient: { to: "#a6a6a6", angle: 90 },
      }),
    );
  });
});

describe("ShadowKindChoices", () => {
  it("三个种类单选：当前高亮，点了给出种类", () => {
    const onPick = vi.fn();
    const { rerender } = render(<ShadowKindChoices value="outer" onPick={onPick} />);
    const group = screen.getByRole("radiogroup", { name: "阴影种类" });
    expect(within(group).getByRole("radio", { name: "外阴影" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    fireEvent.click(within(group).getByRole("radio", { name: "内阴影" }));
    expect(onPick).toHaveBeenCalledWith("inner");
    rerender(<ShadowKindChoices value="perspective" onPick={onPick} />);
    expect(within(group).getByRole("radio", { name: "透视阴影" })).toHaveAttribute(
      "aria-checked",
      "true",
    );
    expect(within(group).getByRole("radio", { name: "外阴影" })).toHaveAttribute(
      "aria-checked",
      "false",
    );
  });
});
