import { describe, expect, it } from "vitest";

import { COLOR_BAND } from "./colorBand";

describe("画布底部取色色带", () => {
  it("91 个小写色值互不重复，可直接应用到文档", () => {
    expect(COLOR_BAND).toHaveLength(91);
    expect(new Set(COLOR_BAND).size).toBe(COLOR_BAND.length);
    for (const color of COLOR_BAND) expect(color).toMatch(/^#[0-9a-f]{6}$/);
  });

  it("按样图顺序从深红、青色开始，到暖灰结束，每组五色", () => {
    expect(COLOR_BAND.slice(0, 80).filter((_, i) => i % 5 === 0)).toEqual([
      "#bf0016", "#008293", "#ff3e00", "#009981", "#a91f62", "#538a00", "#1d28b6", "#ffc600",
      "#a64ce8", "#00813e", "#fc1214", "#1944ab", "#802900", "#008fdf", "#7f4c31", "#8c7f76",
    ]);
  });

  it("尾部灰阶从近黑到纯白", () => {
    expect(COLOR_BAND.slice(80)).toEqual([
      "#191919", "#303030", "#454545", "#595959", "#7c7c7c", "#bcbcbc",
      "#cbcbcb", "#dadada", "#e7e7e7", "#f3f3f3", "#ffffff",
    ]);
  });
});
