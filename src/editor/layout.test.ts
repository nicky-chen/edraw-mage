import { describe, expect, it } from "vitest";

import {
  PAGE,
  PAN_OVERSCROLL,
  clampZoom,
  fitWidthZoom,
  insertArea,
  pageOrigin,
  pagePlacement,
  visibleRect,
  zoomIn,
  zoomOut,
  zoomedPan,
} from "./layout";

describe("visibleRect", () => {
  it("缩放 100%：页面居中在视口里，可视区从「负的页面偏移」到「视口减偏移」，四周让开 16px", () => {
    // 视口 1000×700、A4 横向 842×595 居中 → 页面左上角在 (79, 52.5)
    expect(pageOrigin(1000, 700, 1, PAGE)).toEqual({ x: 79, y: 52.5 });
    const rect = visibleRect(1000, 700, 1, PAGE);
    expect(rect.min_x).toBeCloseTo(-63, 9);
    expect(rect.min_y).toBeCloseTo(-36.5, 9);
    expect(rect.max_x).toBeCloseTo(905, 9);
    expect(rect.max_y).toBeCloseTo(631.5, 9);
    // 正中就是页面中心
    expect((rect.min_x + rect.max_x) / 2).toBeCloseTo(421, 9);
    expect((rect.min_y + rect.max_y) / 2).toBeCloseTo(297.5, 9);
  });

  it("放大到 200%：范围按缩放换算，让开的 16 屏幕像素折成 8pt", () => {
    // 842×595 的页面放大一倍是 1684×1190，比视口大：左上角落到 (−342, −245)
    expect(pageOrigin(1000, 700, 2, PAGE)).toEqual({ x: -342, y: -245 });
    const rect = visibleRect(1000, 700, 2, PAGE);
    expect(rect.min_x).toBeCloseTo(179, 9);
    expect(rect.min_y).toBeCloseTo(130.5, 9);
    expect(rect.max_x).toBeCloseTo(663, 9);
    expect(rect.max_y).toBeCloseTo(464.5, 9);
    // 看得见的范围缩到 zoom 100% 时（968pt）的一半，但正中没变
    expect(rect.max_x - rect.min_x).toBeCloseTo(484, 9);
    expect((rect.min_x + rect.max_x) / 2).toBeCloseTo(421, 9);
    expect((rect.min_y + rect.max_y) / 2).toBeCloseTo(297.5, 9);
  });
});

describe("insertArea", () => {
  it("整页都在视口里：范围就是页面", () => {
    expect(insertArea(1000, 700, 1, PAGE, 120, 80)).toEqual({
      min_x: 0,
      min_y: 0,
      max_x: 842,
      max_y: 595,
    });
  });

  it("页面比视口宽：只取页面露出来的那一段", () => {
    const wide = { width: 1200, height: 595 };
    // 页面 1200 宽居中 → 左上角 (−100, 52.5)；可视区 x 从 116 到 1084、y 从 −36.5 到 631.5
    const area = insertArea(1000, 700, 1, wide, 120, 80);
    expect(area.min_x).toBeCloseTo(116, 9);
    expect(area.min_y).toBe(0);
    expect(area.max_x).toBeCloseTo(1084, 9);
    expect(area.max_y).toBe(595);
  });

  it("放大到页面比视口还大：范围就是可视区", () => {
    expect(insertArea(1000, 700, 2, PAGE, 120, 80)).toEqual(visibleRect(1000, 700, 2, PAGE));
  });

  it("页面露出来的部分放不下这个尺寸：退回整个可视区", () => {
    const small = { width: 200, height: 150 };
    // 小页面居中 → 左上角 (400, 275)；300×200 的图形比页面还大
    const area = insertArea(1000, 700, 1, small, 300, 200);
    expect(area).toEqual(visibleRect(1000, 700, 1, small));
    expect(area.min_x).toBeCloseTo(-384, 9);
    expect(area.max_y).toBeCloseTo(409, 9);
  });
});

describe("缩放", () => {
  it("clampZoom 限制在 10%–400%，不是有限数就回到 100%", () => {
    expect(clampZoom(0.01)).toBe(0.1);
    expect(clampZoom(50)).toBe(4);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(Number.NaN)).toBe(1);
    expect(clampZoom(Number.POSITIVE_INFINITY)).toBe(1);
  });

  it("缩小 / 放大按比例走一步（÷1.2 / ×1.2），到边界就停", () => {
    expect(zoomOut(1)).toBeCloseTo(1 / 1.2, 12);
    expect(zoomIn(1)).toBeCloseTo(1.2, 12);
    // 走一步再走回来还是原值（在哪个档位上手感都一样）
    expect(zoomIn(zoomOut(0.37))).toBeCloseTo(0.37, 12);
    expect(zoomOut(0.1)).toBe(0.1);
    expect(zoomIn(4)).toBe(4);
  });

  it("fitWidthZoom 只按页面宽度适配，没量出视口时是 100%", () => {
    // (1000 − 150) / 842
    expect(fitWidthZoom(1000, 700, PAGE)).toBeCloseTo(1.0095, 4);
    expect(fitWidthZoom(0, 0, PAGE)).toBe(1);
    // 窄到放不下：压到下限
    expect(fitWidthZoom(100, 700, PAGE)).toBe(0.1);
  });
});

describe("视口平移", () => {
  it("没有平移时页面居中；页面比视口小时最多各平移一段工作区", () => {
    expect(pagePlacement(1000, 700, 1, PAGE, { x: 0, y: 0 }).origin).toEqual({ x: 79, y: 52.5 });
    // 超出范围的部分被收回来
    const moved = pagePlacement(1000, 700, 1, PAGE, { x: 10_000, y: -10_000 });
    expect(moved.origin.x).toBeCloseTo(79 - PAN_OVERSCROLL, 9);
    expect(moved.origin.y).toBeCloseTo(52.5 + PAN_OVERSCROLL, 9);
  });

  it("页面比视口大时能滚到页面的每个角，再多滚一段工作区", () => {
    // 放大到 400%：页面 3368×2380，比视口 1000×700 大得多
    const { home, origin, reach } = pagePlacement(1000, 700, 4, PAGE, {
      x: 10_000,
      y: 10_000,
    });
    expect(home).toEqual({ x: -1184, y: -840 });
    expect(reach.x).toBeCloseTo(1184 + PAN_OVERSCROLL, 9);
    expect(reach.y).toBeCloseTo(840 + PAN_OVERSCROLL, 9);
    // 滚到右下角：页面的右下角至少进入视口
    expect(origin.x).toBeCloseTo(home.x - reach.x, 9);
    expect(origin.y).toBeCloseTo(home.y - reach.y, 9);
    expect(origin.x + PAGE.width * 4).toBeGreaterThanOrEqual(1000 - PAN_OVERSCROLL);
  });

  it("围绕锚点缩放：锚点底下的文档点不动", () => {
    const zoom = 1;
    const next = 2;
    const anchor = { x: 300, y: 200 };
    const pan = zoomedPan(1000, 700, zoom, next, PAGE, { x: 0, y: 0 }, anchor);
    const before = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;
    const after = pagePlacement(1000, 700, next, PAGE, pan).origin;
    const docX = (anchor.x - before.x) / zoom;
    const docY = (anchor.y - before.y) / zoom;
    expect(after.x + docX * next).toBeCloseTo(anchor.x, 9);
    expect(after.y + docY * next).toBeCloseTo(anchor.y, 9);
    // 以视口中心为锚点 = 页面仍然居中
    const centred = zoomedPan(1000, 700, 1, 1.5, PAGE, { x: 0, y: 0 }, { x: 500, y: 350 });
    expect(centred.x).toBeCloseTo(0, 9);
    expect(centred.y).toBeCloseTo(0, 9);
  });

  it("平移后可视范围与插入落点跟着页面走", () => {
    const origin = { x: 79 - 100, y: 52.5 + 60 };
    const rect = visibleRect(1000, 700, 1, PAGE, origin);
    expect((rect.min_x + rect.max_x) / 2).toBeCloseTo(421 + 100, 9);
    expect((rect.min_y + rect.max_y) / 2).toBeCloseTo(297.5 - 60, 9);
    const area = insertArea(1000, 700, 1, PAGE, 100, 100, origin);
    // 页面 ∩ 可视区放得下：落点范围仍是页面里的那一段可视区
    expect(area.min_x).toBeCloseTo(Math.max(rect.min_x, 0), 9);
    expect(area.max_x).toBeCloseTo(Math.min(rect.max_x, PAGE.width), 9);
  });
});
