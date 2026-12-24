import { expect, it } from "vitest";
import { guideDrop, guideKey, guidePosition } from "./rulerGuide";

const page = { id: "sheet", width: 300, height: 100 };
it("拖回标尺才删除，原地、取消与纸外松手无修改", () => {
  expect(guideDrop(page, "x", null, 120, false)).toMatchObject({
    page_id: "sheet",
    from: null,
    to: 120,
  });
  expect(guideDrop(page, "y", null, 120, false)).toBeNull();
  expect(guideDrop(page, "y", 10, 10, false)).toBeNull();
  expect(guideDrop(page, "y", 10, -1, false)).toBeNull();
  expect(guideDrop(page, "y", 10, 10, true)).toMatchObject({ from: 10, to: null });
  expect(guideDrop(page, "x", null, -1, true)).toBeNull();
});
it("沿唯一可动轴微调，不越过纸边", () => {
  const guide = { axis: "y", at: 95 } as const;
  expect(guideKey(page, guide, "ArrowRight", false)).toBeNull();
  expect(guideKey(page, guide, "ArrowUp", false)).toMatchObject({ to: 94 });
  expect(guideKey(page, guide, "ArrowDown", true)).toMatchObject({ to: 100 });
  expect(guideKey(page, guide, "Backspace", false)).toMatchObject({ to: null });
});
it("位置输入换算标尺单位和比例，纸边舍入不越界", () => {
  expect(guidePosition(page, "x", "25.4", "mm", 2)).toBeCloseTo(36);
  expect(guidePosition(page, "y", "1.3889", "in", 1)).toBe(100);
  expect(guidePosition(page, "y", "1.39", "in", 1)).toBeNull();
  expect(guidePosition(page, "x", "", "pt", 1)).toBeNull();
});
