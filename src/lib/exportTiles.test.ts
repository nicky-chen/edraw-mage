import { describe, expect, it } from "vitest";

import { MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, svgPageSize } from "./export";
import { needsTiling, tileManifest, tilePlan, tileSvg } from "./exportTiles";

describe("超大页面的分带", () => {
  it("竖向的长图切成一列几行，每块都在 canvas 上限内、拼起来是整页", () => {
    const plan = tilePlan({ width: 1000, height: 20000 }, 2);
    expect(plan.width).toBe(2000);
    expect(plan.height).toBe(40000);
    expect(plan.tiles.map((tile) => tile.y)).toEqual([0, 16384, 32768]);
    expect(plan.tiles.map((tile) => tile.height)).toEqual([16384, 16384, 7232]);
    expect(plan.tiles.every((tile) => tile.x === 0 && tile.width === 2000)).toBe(true);
    expect(plan.tiles.reduce((sum, tile) => sum + tile.height, 0)).toBe(plan.height);
  });

  it("横向超宽的页面切成几列一行；总面积超限的按高度切", () => {
    const wide = tilePlan({ width: 20000, height: 1000 }, 2);
    expect(wide.tiles.map((tile) => tile.x)).toEqual([0, 16384, 32768]);
    expect(wide.tiles.map((tile) => tile.width)).toEqual([16384, 16384, 7232]);
    expect(wide.tiles.every((tile) => tile.height === 2000)).toBe(true);
    const square = tilePlan({ width: 4000, height: 4000 }, 3);
    expect(square.tiles.map((tile) => tile.height)).toEqual([5592, 5592, 816]);
    for (const plan of [wide, square]) {
      for (const tile of plan.tiles) {
        expect(tile.width).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
        expect(tile.height).toBeLessThanOrEqual(MAX_CANVAS_SIDE);
        expect(tile.width * tile.height).toBeLessThanOrEqual(MAX_CANVAS_PIXELS);
      }
    }
  });

  it("画布装得下的页面不用分带", () => {
    expect(needsTiling({ width: 842, height: 595 }, 2)).toBe(false);
    expect(needsTiling({ width: 842, height: 595 }, 8)).toBe(false);
    expect(needsTiling({ width: 1000, height: 20000 }, 2)).toBe(true);
    expect(needsTiling({ width: 1000, height: 5000 }, 8)).toBe(true);
    expect(needsTiling({ width: 1000, height: 5000 }, 2)).toBe(false);
  });

  it("把一页的 SVG 改写成某一块：viewBox 取这一块在页面上的范围，宽高是像素数", () => {
    const page = { width: 1000, height: 20000 };
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1000" height="20000" viewBox="0 0 1000 20000"><rect width="1" height="1"/></svg>`;
    const plan = tilePlan(page, 2);
    const out = tileSvg(svg, plan, plan.tiles[1]);
    const root = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    expect(root.getAttribute("viewBox")).toBe("0 8192 1000 8192");
    expect(root.getAttribute("width")).toBe("2000");
    expect(root.getAttribute("height")).toBe("16384");
    expect(root.querySelector("rect")).not.toBeNull();
    expect(svgPageSize(svg)).toEqual(page);
  });

  it("tiles.json 记整页尺寸、清晰度、每块的文件名与位置", () => {
    const page = { width: 1000, height: 20000 };
    const manifest = JSON.parse(tileManifest(page, tilePlan(page, 2)));
    expect(manifest.page).toEqual(page);
    expect(manifest.scale).toBe(2);
    expect(manifest.size).toEqual({ width: 2000, height: 40000 });
    expect(manifest.tiles).toEqual([
      { file: "1.png", x: 0, y: 0, width: 2000, height: 16384 },
      { file: "2.png", x: 0, y: 16384, width: 2000, height: 16384 },
      { file: "3.png", x: 0, y: 32768, width: 2000, height: 7232 },
    ]);
  });

  it("原视框不从 (0,0) 起（裁到可见图元、分页里的某张纸）时，每块的位置加上视框起点", () => {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="20000pt" height="1000pt" viewBox="100 50 20000 1000"><rect/></svg>`;
    const plan = tilePlan(svgPageSize(svg), 1);
    const out = tileSvg(svg, plan, plan.tiles[1]);
    const root = new DOMParser().parseFromString(out, "image/svg+xml").documentElement;
    expect(root.getAttribute("viewBox")).toBe("16484 50 3616 1000");
  });

  it("tiles.json 的文件名跟着扩展名走", () => {
    const page = { width: 1000, height: 20000 };
    expect(JSON.parse(tileManifest(page, tilePlan(page, 2), "jpg")).tiles[1].file).toBe("2.jpg");
  });
});
