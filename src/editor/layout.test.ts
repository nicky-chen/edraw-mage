import { DEFAULT_VIEW } from "@/lib/editorActions";
import { readGridNumbers } from "@/lib/gridSettings";
import { gridSpacing, marginGuide, roomForHoverPorts, selectionToolbarPosition } from "./layout";
import { describe, expect, it } from "vitest";

import {
  ACTUAL_SIZE,
  canvasZoom,
  PAGE,
  PAN_OVERSCROLL,
  RULER_MIN_LABEL_PX,
  RULER_MIN_MINOR_PX,
  RULER_UNITS,
  clampZoom,
  framedView,
  revealTemplateView,
  revealAlignedBounds,
  expansionPan,
  fitBounds,
  fitWidthZoom,
  fitZoom,
  fromRulerUnit,
  insertArea,
  navigatorWorld,
  pageOrigin,
  pagePlacement,
  panCenteredAt,
  readRulerUnit,
  rulerLabel,
  rulerScale,
  rulerTicks,
  toRulerUnit,
  viewportRect,
  scrolledPan,
  pinnedTitleY,
  visibleRect,
  writeRulerUnit,
  zoomIn,
  zoomOut,
  zoomedPan,
  type RulerUnit,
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

  it("加减各走五个百分点，到边界就停", () => {
    expect(zoomOut(4)).toBe(3.95);
    expect(zoomIn(1.25)).toBe(1.3);
    expect(zoomIn(1.3)).toBe(1.35);
    expect(zoomOut(1.0095)).toBe(0.96);
    // 走一步再走回来还是原值（在哪个档位上手感都一样）
    expect(zoomIn(zoomOut(0.37))).toBeCloseTo(0.37, 12);
    expect(zoomOut(0.1)).toBe(0.1);
    expect(zoomIn(4)).toBe(4);
  });

  it("窄窗整页与页宽共用收紧后的留白，恢复宽度时保留原边距",()=>{
    expect(fitZoom(200,500,PAGE)).toBeCloseTo(176/842);
    expect(fitWidthZoom(200,500,PAGE)).toBeCloseTo(176/842);
    expect(fitWidthZoom(400,500,PAGE)).toBeCloseTo(348/842);
  });

  it("fitWidthZoom 只按页面宽度适配，没量出视口时是 100%", () => {
    // (1000 − 52) / 842
    expect(fitWidthZoom(1000, 700, PAGE)).toBeCloseTo(948 / 842, 4);
    expect(fitWidthZoom(0, 0, PAGE)).toBe(ACTUAL_SIZE);
    // 窄到放不下：压到下限
    expect(fitWidthZoom(100, 700, PAGE)).toBe(canvasZoom(0.1));
  });
});

describe("视口平移", () => {
  it("向四周扩展后旧内容保持屏幕位置，撤销恢复原平移", () => {
    const grown = { width: PAGE.width + 90, height: PAGE.height + 70, expansion_offset: { x: 60, y: 10 } };
    const pan = { x: 12, y: -13 };
    const next = expansionPan(PAGE, grown, 2, pan);
    const at = pagePlacement(1000, 700, 2, PAGE, pan).origin;
    const to = pagePlacement(1000, 700, 2, grown, next).origin;
    expect({ x: to.x + 120, y: to.y + 20 }).toEqual(at);
    expect(expansionPan(grown, PAGE, 2, next)).toEqual(pan);
  });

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

describe("标尺 · 单位", () => {
  it("换算：A4 横向宽 842pt，约是 297 毫米 / 29.7 厘米 / 11.69 英寸", () => {
    expect(toRulerUnit(842, "mm")).toBeCloseTo(297, 1);
    expect(toRulerUnit(842, "cm")).toBeCloseTo(29.7, 2);
    expect(toRulerUnit(842, "in")).toBeCloseTo(11.69, 2);
    expect(toRulerUnit(842, "pt")).toBe(842);
    // 一英寸 = 72pt = 25.4mm
    expect(fromRulerUnit(1, "in")).toBe(72);
    expect(toRulerUnit(fromRulerUnit(25.4, "mm"), "in")).toBeCloseTo(1, 10);
    for (const unit of RULER_UNITS) {
      expect(toRulerUnit(fromRulerUnit(12.345, unit), unit)).toBeCloseTo(12.345, 10);
    }
  });

  it("毫米单位下 A4 右缘的最后一个数字不超过 300；英寸单位下是 11", () => {
    const lastLabel = (unit: RulerUnit, zoom: number) => {
      const scale = rulerScale(unit, zoom);
      const ticks = rulerTicks(PAGE.width * zoom, 0, zoom, fromRulerUnit(scale.label, unit));
      return toRulerUnit(ticks.at(-1) ?? 0, unit);
    };
    expect(lastLabel("mm", 1)).toBe(280);
    for (const zoom of [0.1, 0.36, 0.73, 1, 1.5, 2, 4]) {
      expect(lastLabel("mm", zoom), `毫米 ${zoom}`).toBeLessThanOrEqual(300);
      // 缩得不那么小的时候，页面上不止两三个数字
      if (zoom >= 0.36) expect(lastLabel("mm", zoom)).toBeGreaterThan(150);
    }
    expect(lastLabel("in", 1)).toBe(11.5);
    // 放大到 200%：数字每半英寸一个
    expect(lastLabel("in", 2)).toBe(11.5);
  });

  it("单位是本地偏好：记下来、读回来，存坏了回毫米", () => {
    window.localStorage.removeItem("editor.rulerUnit");
    expect(readRulerUnit()).toBe("mm");
    writeRulerUnit("in");
    expect(readRulerUnit()).toBe("in");
    window.localStorage.setItem("editor.rulerUnit", "光年");
    expect(readRulerUnit()).toBe("mm");
    window.localStorage.removeItem("editor.rulerUnit");
  });
});

describe("标尺 · 自适应刻度", () => {
  const px = (unit: RulerUnit, zoom: number, step: number) => fromRulerUnit(step, unit) * zoom;

  it("缩放 0.1 与 4 时相邻细刻度的屏幕距离都在 6–40px 之间", () => {
    for (const unit of RULER_UNITS) {
      for (const zoom of [0.1, 0.5, 1, 2, 4]) {
        const scale = rulerScale(unit, zoom);
        const minor = px(unit, zoom, scale.minor);
        expect(minor, `${unit} ${zoom} 细刻度`).toBeGreaterThanOrEqual(RULER_MIN_MINOR_PX - 1e-6);
        expect(minor, `${unit} ${zoom} 细刻度`).toBeLessThan(40);
      }
    }
    // 旧的固定步长在两端的问题不再有：10% 时细刻度每 10pt 才 1px，现在稀疏得当
    expect(px("pt", 0.1, rulerScale("pt", 0.1).minor)).toBeGreaterThanOrEqual(6);
  });

  it("数字间隔是 1 / 2 / 5 × 10ⁿ，屏幕上不小于 36px；细刻度整除粗刻度、粗刻度整除数字间隔", () => {
    for (const unit of RULER_UNITS) {
      for (const zoom of [0.1, 0.25, 0.5, 0.73, 1, 1.4, 2, 3, 4]) {
        const scale = rulerScale(unit, zoom);
        const labelPx = px(unit, zoom, scale.label);
        expect(labelPx, `${unit} ${zoom} 数字`).toBeGreaterThanOrEqual(RULER_MIN_LABEL_PX - 1e-6);
        // 数字间隔是 1 / 2 / 5 × 10ⁿ
        const digits = String(Math.round(scale.label * 1e6)).replace(/0+$/, "");
        expect(["1", "2", "5"], `${unit} ${zoom} 步长 ${scale.label}`).toContain(digits);
        expect(scale.label / scale.major, `${unit} ${zoom} 粗刻度`).toBeCloseTo(
          Math.round(scale.label / scale.major),
          6,
        );
        expect(scale.major / scale.minor, `${unit} ${zoom} 细刻度`).toBeCloseTo(
          Math.round(scale.major / scale.minor),
          6,
        );
        expect(scale.major / scale.minor).toBeGreaterThanOrEqual(1);
        expect(scale.major / scale.minor).toBeLessThanOrEqual(50);
      }
    }
  });

  it("100% 按每英寸 96px 显示，整页、缩小与放大的公制刻度与纸张同步", () => {
    expect(px("in", canvasZoom(1), 1)).toBe(96);
    expect(px("mm", canvasZoom(1), 10)).toBeCloseTo(37.795, 3);
    expect(Math.round(fitZoom(752, 653, PAGE) / ACTUAL_SIZE * 100)).toBe(62);
    for (const [percent, minor, label] of [[25, 10, 50], [62, 5, 20], [100, 5, 10], [200, 2.5, 5]]) {
      const scale = canvasZoom(percent / 100);
      expect(rulerScale("mm", scale)).toEqual({ minor, major: label, label });
      expect(rulerScale("cm", scale).minor).toBeCloseTo(minor / 10);
    }
  });

  it("刻度位置：页面原点为 0、向左 / 上为负，按新步长取整", () => {
    const scale = rulerScale("mm", 1);
    const labels = (length: number, origin: number) =>
      rulerTicks(length, origin, 1, fromRulerUnit(scale.label, "mm")).map((pt) =>
        rulerLabel(toRulerUnit(pt, "mm")),
      );
    expect(labels(800, 79)).toEqual(Array.from({ length: 14 }, (_, i) => String((i - 1) * 20)));
    // 原点在正中：两边都有数字，向左为负
    expect(labels(800, 400)).toEqual(Array.from({ length: 15 }, (_, i) => String((i - 7) * 20)));
    expect(rulerLabel(toRulerUnit(0.1 + 0.2, "pt"))).toBe("0.3");
    expect(rulerLabel(2.0000000000000004)).toBe("2");
  });
});

// ---- page navigator ----
describe("layout · 页面导航器", () => {
  const zoom = fitZoom(1000, 700, PAGE);
  const home = pagePlacement(1000, 700, zoom, PAGE, { x: 0, y: 0 }).origin;

  it("世界范围 = 页面 ∪ 视口能滚到的全部位置：居中时关于页面对称，平移不改范围", () => {
    const world = navigatorWorld(1000, 700, zoom, PAGE, { x: 0, y: 0 });
    // 左右、上下各留出工作区（PAN_OVERSCROLL 换成页面坐标），页面本身在中间
    expect(world.min_x).toBeCloseTo(-((home.x + PAN_OVERSCROLL) / zoom), 6);
    expect(world.max_x).toBeCloseTo((1000 - home.x + PAN_OVERSCROLL) / zoom, 6);
    expect(world.max_x - PAGE.width).toBeCloseTo(-world.min_x, 3);
    expect(world.max_y - PAGE.height).toBeCloseTo(-world.min_y, 3);
    // 平移到头时视口也不出这个框
    const panned = pagePlacement(1000, 700, zoom, PAGE, { x: 240, y: -240 }).origin;
    const visible = viewportRect(1000, 700, zoom, panned);
    expect(visible.min_x).toBeGreaterThanOrEqual(world.min_x - 1e-6);
    expect(visible.max_x).toBeLessThanOrEqual(world.max_x + 1e-6);
    expect(visible.min_y).toBeGreaterThanOrEqual(world.min_y - 1e-6);
    expect(visible.max_y).toBeLessThanOrEqual(world.max_y + 1e-6);
    // 页面比视口大得多（放大看局部）：范围跟着视口能滚到的位置走，页面整个在框里
    const far = pagePlacement(1000, 700, 4, PAGE, { x: 0, y: 0 });
    const zoomed = navigatorWorld(1000, 700, 4, PAGE, { x: 0, y: 0 });
    expect(zoomed.min_x).toBeLessThan(0);
    expect(zoomed.max_x).toBeGreaterThan(PAGE.width);
    expect(far.origin.x).toBeLessThan(home.x);
  });

  it("视口框：此刻看得见的范围（页面坐标），不让边", () => {
    const visible = viewportRect(1000, 700, zoom, home);
    expect(visible.min_x).toBeCloseTo(-home.x / zoom, 6);
    expect(visible.max_x).toBeCloseTo(visible.min_x + 1000 / zoom, 6);
    expect(visible.max_y).toBeCloseTo(visible.min_y + 700 / zoom, 6);
  });

  it("按比例装进小窗：缩放取较紧的一边、内容居中；往返换算不丢精度", () => {
    const world = navigatorWorld(1000, 700, zoom, PAGE, { x: 0, y: 0 });
    const fit = fitBounds(world, 192, 144, 6);
    const width = (world.max_x - world.min_x) * fit.scale;
    const height = (world.max_y - world.min_y) * fit.scale;
    // 不超出小窗（去掉内衬），并且有一边正好贴满
    expect(width).toBeLessThanOrEqual(180 + 1e-6);
    expect(height).toBeLessThanOrEqual(132 + 1e-6);
    expect(Math.max(width / 180, height / 132)).toBeCloseTo(1, 6);
    expect(fit.left).toBeCloseTo(6 + (180 - width) / 2, 6);
    expect(fit.top).toBeCloseTo(6 + (132 - height) / 2, 6);
    // 小窗里的点 → 页面坐标 → 以它为中心的平移 → 视口框中心正好在那一点
    const point = { x: 300, y: 200 };
    const inFrame = {
      x: fit.left + (point.x - world.min_x) * fit.scale,
      y: fit.top + (point.y - world.min_y) * fit.scale,
    };
    expect(inFrame.x).toBeGreaterThan(0);
    expect(inFrame.y).toBeGreaterThan(0);
    const pan = panCenteredAt(1000, 700, zoom, PAGE, point);
    const center = pagePlacement(1000, 700, zoom, PAGE, pan).origin;
    expect((1000 / 2 - center.x) / zoom).toBeCloseTo(point.x, 6);
    expect((700 / 2 - center.y) / zoom).toBeCloseTo(point.y, 6);
  });
});

describe("画布视图中的网格和边距", () => {
  it("自动间距与缩放及比例尺下的标尺细刻度对齐", () => {
    const step = gridSpacing(DEFAULT_VIEW, "mm", 2, 50);
    expect(step.x).toBeCloseTo(rulerScale("mm", 2 / 50).minor * 72 / 25.4 / 50);
    expect(step.x).toBe(step.y);
  });
  it("损坏的本机偏好不会产生零细分或负尺寸", () => {
    const values = readGridNumbers({ columns: 0, rows: "broken", top: -1, bottom: 99999, left: NaN });
    expect(values).toMatchObject({ columns: 1, rows: 2, top: 0, bottom: 1000, left: 10 });
    expect(marginGuide({width: 20, height: 50}, values)).toMatchObject({width:0, height:0});
  });
});

it("滚轮正向浏览右下方，滚到边缘后反向滚动立即生效", () => {
  const view = {width:900,height:540};
  const start = {x:0,y:0};
  const move = (pan:typeof start, x:number,y:number) => scrolledPan(view,1,PAGE,pan,{x,y});
  const place = (pan:typeof start) => pagePlacement(view.width,view.height,1,PAGE,pan);
  const first=place(start);
  const next=place(move(start,40,60));
  expect(next.origin).toEqual({x:first.origin.x-40,y:first.origin.y-60});
  const end=move(start,5000,5000);
  expect(end).toEqual(first.reach);
  expect(move(end,-1,-2)).toEqual({x:end.x-1,y:end.y-2});
});

it("固定标题在本行下边界退场，下一行接替", () => {
  const visible = viewportRect(400,300,2,{x:0,y:-120});
  expect(pinnedTitleY(visible,80,200,12)).toBeNull();
  expect(pinnedTitleY(visible,0,120,12)).toBe(60);
  expect(pinnedTitleY(visible,0,68,12)).toBe(56);
  expect(pinnedTitleY(visible,0,60,12)).toBeNull();
});

it("小图形的悬停胶点给中心点选让位，放大后恢复", () => {
  const icon = { width: 32, height: 30 };
  expect(roomForHoverPorts(icon, 0.27)).toBe(false);
  expect(roomForHoverPorts(icon, 0.42)).toBe(false);
  expect(roomForHoverPorts(icon, 1)).toBe(true);
  expect(roomForHoverPorts({ width: 14, height: 60 }, 2)).toBe(true);
});

describe("定位内容和选区", () => {
  const viewport = {width: 800, height: 600};
  const page = {width: 1200, height: 900};
  it("插入时间线时只为被裁切的结果让出角标空间，已可见的不动", () => {
    const view = { zoom: 1, pan: { x: 0, y: 0 } };
    const inside = {min_x: 240, min_y: 180, max_x: 950, max_y: 650};
    expect(revealTemplateView(inside, viewport, page, view)).toBeNull();
    const wide = { ...inside, min_x: 150, max_x: 1050 };
    const next = revealTemplateView(wide, viewport, page, view)!;
    expect(next.zoom).toBeCloseTo((800 - 72) / 900);
    const offCenter = { ...inside, min_x: 870, max_x: 1080, max_y: 300 };
    expect(revealTemplateView(offCenter, viewport, page, view)?.zoom).toBe(1);
    expect(revealTemplateView(wide, { width: 0, height: 0 }, page, view)).toBeNull();
  });
  it("为工具条留白并居中内容", () => {
    const view = framedView({min_x: 200, min_y: 150, max_x: 1000, max_y: 750}, viewport, page);
    expect(view.zoom).toBeCloseTo((600 - 192) / 600);
    expect(view.pan).toEqual({x: 0, y: 0});
  });
  it("聚焦点状选区也不会无限放大", () => {
    const view = framedView({min_x: 350, min_y: 400, max_x: 350, max_y: 400}, viewport, page);
    expect(view.zoom).toBe(canvasZoom(2));
    expect(view.pan).toEqual(panCenteredAt(800, 600, canvasZoom(2), page, {x: 350, y: 400}));
  });
});

describe("选区浮栏的屏幕位置", () => {
  const bounds = { min_x: 120, min_y: 150, max_x: 220, max_y: 210 };
  const position = (items: { paint_bounds: typeof bounds }[], x = 10) =>
    selectionToolbarPosition(bounds, {x,y:10}, 2, {width:700,height:600}, {width:300,height:64},items);
  it("按实际画布比例居中，视口旁保留间距", () => {
    expect(position([])).toEqual({x:200,y:186});
    expect(position([],-230)).toEqual({x:4,y:186});
    expect(position([],300)).toEqual({x:396,y:186});
    expect(position([],600)).toBeUndefined();
  });
  it("上方有对象改用下方，两侧都满退回停靠", () => {
    const obstacle = { paint_bounds: {...bounds,min_y:90,max_y:110} };
    expect(position([obstacle])).toEqual({x:200,y:490});
    expect(position([{paint_bounds:{...bounds,min_y:0,max_y:300}}])).toBeUndefined();
  });
});

describe("对齐后的视口", () => {
  const viewport = { width: 500, height: 300 };
  const before = { min_x: 390, max_x: 450, min_y: 260, max_y: 330 };
  const view = { zoom: 2, pan: { x: 0, y: 11 } };
  const reveal = (after: typeof before) =>
    revealAlignedBounds(before, after, viewport, PAGE, view, 16);

  it("移向纸边只滚动被裁切的一轴，已可见和未移动的选区不滚动", () => {
    const pan = reveal({ ...before, min_x: 0, max_x: 60 });
    expect(pan.y).toBe(view.pan.y);
    expect(pagePlacement(500, 300, 2, PAGE, pan).origin.x).toBe(16);
    expect(reveal({ ...before, min_x: 420, max_x: 480 })).toBe(view.pan);
    expect(reveal(before)).toBe(view.pan);
  });

  it("大于视口的选区已经横跨视野时保持位置", () => {
    expect(reveal({ ...before, min_x: 0, max_x: PAGE.width })).toBe(view.pan);
  });
});
