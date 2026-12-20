import { describe, expect, it } from "vitest";

import { COLOR_BAND } from "./colorBand";

describe("colorBand · 取色色带的调色板", () => {
  it("每个色块都是小写的 #rrggbb（与文档里其他入口存的颜色同一个格式）", () => {
    expect(COLOR_BAND.length).toBe(81);
    for (const color of COLOR_BAND) expect(color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("按色相族排列：14 族 × 5 档（由浅到深）+ 11 级灰阶（白到黑），互不重复", () => {
    expect(new Set(COLOR_BAND).size).toBe(COLOR_BAND.length);
    // 灰阶在末尾：第一个是白、最后一个是黑
    expect(COLOR_BAND.at(-11)).toBe("#ffffff");
    expect(COLOR_BAND.at(-1)).toBe("#000000");
    // 灰阶只有明度在变
    for (const gray of COLOR_BAND.slice(-11)) {
      const [r, g, b] = [1, 3, 5].map((at) => Number.parseInt(gray.slice(at, at + 2), 16));
      expect(r).toBe(g);
      expect(g).toBe(b);
    }
  });

  it("同一族由浅到深：明度逐档下降；不同族的主色通道不同", () => {
    const red = COLOR_BAND.slice(0, 5).map((color) => Number.parseInt(color.slice(1, 3), 16));
    expect(red).toEqual([...red].sort((a, b) => b - a));
    // 第一族是红（红通道最大），第 10 族是蓝（蓝通道最大）
    const dominant = (color: string) =>
      [color.slice(1, 3), color.slice(3, 5), color.slice(5, 7)].reduce((a, b) =>
        Number.parseInt(b, 16) > Number.parseInt(a, 16) ? b : a,
      );
    expect(dominant(COLOR_BAND[2])).toBe(COLOR_BAND[2].slice(1, 3));
    const blue = COLOR_BAND[9 * 5 + 2];
    expect(dominant(blue)).toBe(blue.slice(5, 7));
  });
});
