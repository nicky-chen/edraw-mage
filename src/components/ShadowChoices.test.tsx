import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { changeLanguage } from "@/i18n";
import { PickFeedback } from "@/components/StyleControls";
import { shadowPresetPatch } from "@/lib/shadowPresets";
import type { Shadow } from "@/lib/types/bindings/Shadow";

import { ShadowChoices } from "./ShadowChoices";

/** 按预置取出完整的阴影（颜色与不透明度取文档数据里的默认值）。 */
const presetShadow = (id: string): Shadow => {
  const patch = shadowPresetPatch(id);
  if (patch.kind !== "set") throw new Error(`${id} 不是外阴影预置`);
  return patch;
};
const LARGE: Shadow = presetShadow("large");

/** 一个预览里的投影方块（`cast`）与图形方块。 */
const rects = (label: string) => {
  const button = screen.getByRole("button", { name: label });
  const svg = button.querySelector("svg") as SVGSVGElement;
  const cast = svg.querySelector('[data-shadow-glyph="cast"]') as SVGRectElement;
  const box = svg.querySelector("rect:not([data-shadow-glyph])") as SVGRectElement;
  const number = (rect: SVGRectElement, name: string) => Number(rect.getAttribute(name));
  return {
    cast: { x: number(cast, "x"), y: number(cast, "y"), w: number(cast, "width"), opacity: cast.getAttribute("opacity") },
    box: { x: number(box, "x"), y: number(box, "y"), w: number(box, "width") },
  };
};

beforeEach(async () => {
  await changeLanguage("zh");
});

describe("ShadowChoices · 预设小样（S-08 回归）", () => {
  it("「右下阴影」和「大阴影」方向相同，靠偏移与散开程度分得出来（偏移不被封顶）", () => {
    render(<ShadowChoices value={null} onPick={vi.fn()} />);
    const outer = rects("右下阴影");
    const large = rects("大阴影");
    // 都往右下偏：投影在图形的右下方
    expect(outer.cast.x).toBeGreaterThan(outer.box.x);
    expect(outer.cast.y).toBeGreaterThan(outer.box.y);
    expect(large.cast.x).toBeGreaterThan(large.box.x);
    expect(large.cast.y).toBeGreaterThan(large.box.y);
    // 大阴影偏得更远（6pt × 1.2，不封顶）、散得更开（更淡）
    expect(large.cast.x - large.box.x).toBeGreaterThan(outer.cast.x - outer.box.x);
    expect(large.cast.y - large.box.y).toBeGreaterThan(outer.cast.y - outer.box.y);
    expect(large.cast.w).toBeGreaterThan(outer.cast.w);
    expect(Number(large.cast.opacity)).toBeLessThan(Number(outer.cast.opacity));
  });

  it("四个方向的预置各偏各的：左下在左下、右上在右上、左上在左上", () => {
    render(<ShadowChoices value={null} onPick={vi.fn()} />);
    const bottomLeft = rects("左下阴影");
    expect(bottomLeft.cast.x).toBeLessThan(bottomLeft.box.x);
    expect(bottomLeft.cast.y).toBeGreaterThan(bottomLeft.box.y);
    const topRight = rects("右上阴影");
    expect(topRight.cast.x).toBeGreaterThan(topRight.box.x);
    expect(topRight.cast.y).toBeLessThan(topRight.box.y);
    const topLeft = rects("左上阴影");
    expect(topLeft.cast.x).toBeLessThan(topLeft.box.x);
    expect(topLeft.cast.y).toBeLessThan(topLeft.box.y);
  });
});

describe("ShadowChoices · 当前值高亮与取值", () => {
  const pressed = () =>
    screen.getAllByRole("button").filter((node) => node.getAttribute("aria-pressed") === "true");

  it("无阴影 + 五个外阴影预置；没有阴影时「无阴影」高亮", () => {
    render(<ShadowChoices value={null} onPick={vi.fn()} />);
    expect(screen.getAllByRole("button").map((node) => node.getAttribute("aria-label"))).toEqual([
      "无阴影",
      "右下阴影",
      "左下阴影",
      "右上阴影",
      "左上阴影",
      "大阴影",
    ]);
    expect(pressed().map((node) => node.getAttribute("aria-label"))).toEqual(["无阴影"]);
  });

  it("整套对得上的预置才高亮；改过颜色或不透明度的是自定义阴影，不高亮", () => {
    const outer = presetShadow("outer");
    const { rerender } = render(<ShadowChoices value={outer} onPick={vi.fn()} />);
    expect(pressed().map((node) => node.getAttribute("aria-label"))).toEqual(["右下阴影"]);
    rerender(<ShadowChoices value={{ ...outer, opacity: 0.5 }} onPick={vi.fn()} />);
    expect(pressed()).toHaveLength(0);
    rerender(<ShadowChoices value={{ ...outer, color: "#191919" }} onPick={vi.fn()} />);
    expect(pressed()).toHaveLength(0);
    rerender(<ShadowChoices value={{ ...outer, blur: 8 }} onPick={vi.fn()} />);
    expect(pressed()).toHaveLength(0);
    // 大阴影
    rerender(<ShadowChoices value={LARGE} onPick={vi.fn()} />);
    expect(pressed().map((node) => node.getAttribute("aria-label"))).toEqual(["大阴影"]);
  });

  it("多选不一致（mixed）时不高亮；置灰时都不能点", () => {
    const onPick = vi.fn();
    const { rerender } = render(<ShadowChoices value={LARGE} mixed onPick={onPick} />);
    expect(pressed()).toHaveLength(0);
    rerender(<ShadowChoices value={LARGE} disabled onPick={onPick} />);
    for (const node of screen.getAllByRole("button")) expect(node).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "大阴影" }));
    expect(onPick).not.toHaveBeenCalled();
  });

  it("点预置给出对应的阴影补丁（无阴影是去掉）；取值后调 PickFeedback 的回调", () => {
    const onPick = vi.fn();
    const after = vi.fn();
    render(
      <PickFeedback onPick={after}>
        <ShadowChoices value={null} onPick={onPick} />
      </PickFeedback>,
    );
    fireEvent.click(screen.getByRole("button", { name: "大阴影" }));
    expect(onPick).toHaveBeenLastCalledWith(shadowPresetPatch("large"));
    fireEvent.click(screen.getByRole("button", { name: "无阴影" }));
    expect(onPick).toHaveBeenLastCalledWith({ kind: "none" });
    expect(after).toHaveBeenCalledTimes(2);
  });
});
