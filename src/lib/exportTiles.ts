// 超大页面的分带导出。一张 canvas 画不下（一边超过 16384 像素、或总面积超过 6700 万像素）时，
// 默认把清晰度降下来；勾了「超出上限时分带导出」就按原清晰度切成几块、各画一张，
// 连同一份说明拼法的 tiles.json 打成一个 zip，拼起来就是完整的一页。
// 这里只算怎么切、怎么改写 SVG；画图与打包在 export.ts。

import { MAX_CANVAS_PIXELS, MAX_CANVAS_SIDE, parseSvg, type PageSize } from "./export";

/** 一块的像素范围（整页按给定清晰度栅格化后的坐标）。 */
export interface Tile {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TilePlan {
  /** 清晰度：页面上 1pt 画成几个像素。 */
  scale: number;
  /** 整页的像素尺寸。 */
  width: number;
  height: number;
  tiles: Tile[];
}

/** 条带数的上限：再多的页面本就不该按原清晰度导出。 */
export const MAX_TILES = 256;

/** 这页按这个清晰度一张 canvas 画得下吗（与 export.ts 的 pixelSize 同一套上限）。 */
export function needsTiling(page: PageSize, scale: number): boolean {
  const factor = Math.min(
    MAX_CANVAS_SIDE / page.width,
    MAX_CANVAS_SIDE / page.height,
    Math.sqrt(MAX_CANVAS_PIXELS / (page.width * page.height)),
  );
  return scale > factor + 1e-9;
}

/**
 * 按清晰度切块：先按单边上限定块的宽，再按总面积上限定块的高；最后一块补齐余数。
 * 长边在竖向的页面就是一列几行（常见的「长图」），横向超宽的页面是几列一行。
 */
export function tilePlan(page: PageSize, scale: number): TilePlan {
  const width = Math.max(1, Math.round(page.width * scale));
  const height = Math.max(1, Math.round(page.height * scale));
  const tileWidth = Math.max(1, Math.min(width, MAX_CANVAS_SIDE));
  const tileHeight = Math.max(
    1,
    Math.min(height, MAX_CANVAS_SIDE, Math.floor(MAX_CANVAS_PIXELS / tileWidth)),
  );
  const tiles: Tile[] = [];
  for (let y = 0; y < height; y += tileHeight) {
    for (let x = 0; x < width; x += tileWidth) {
      tiles.push({
        x,
        y,
        width: Math.min(tileWidth, width - x),
        height: Math.min(tileHeight, height - y),
      });
    }
  }
  return { scale, width, height, tiles };
}

/** 把一页的 SVG 改写成某一块的图：`viewBox` 取这一块在页面上的范围，宽高是它的像素数。
 * 原视框不一定从 (0,0) 起（裁到可见图元、分页里的某一张纸），块的位置要加上它的起点。 */
export function tileSvg(svg: string, plan: TilePlan, tile: Tile): string {
  const unit = 1 / plan.scale;
  const root = parseSvg(svg).documentElement;
  const [originX, originY] = (root.getAttribute("viewBox") ?? "").split(/[\s,]+/).map(Number);
  const left = (Number.isFinite(originX) ? originX : 0) + tile.x * unit;
  const top = (Number.isFinite(originY) ? originY : 0) + tile.y * unit;
  root.setAttribute(
    "viewBox",
    [left, top, tile.width * unit, tile.height * unit]
      .map((value) => +value.toFixed(6))
      .join(" "),
  );
  root.setAttribute("width", String(tile.width));
  root.setAttribute("height", String(tile.height));
  return new XMLSerializer().serializeToString(root.ownerDocument);
}

/** tiles.json 的内容：整页尺寸、清晰度、每块的文件名（`extension` 是不带点的扩展名）与位置。 */
export function tileManifest(page: PageSize, plan: TilePlan, extension = "png"): string {
  return JSON.stringify(
    {
      page,
      scale: plan.scale,
      size: { width: plan.width, height: plan.height },
      tiles: plan.tiles.map((tile, index) => ({ file: `${index + 1}.${extension}`, ...tile })),
    },
    null,
    2,
  );
}
