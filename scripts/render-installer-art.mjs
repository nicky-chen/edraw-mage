#!/usr/bin/env node
// 渲染 Windows 安装向导的两张品牌图：src-tauri/nsis/*.svg → 同目录的 *.bmp。
// NSIS 的 MUI 头部图 / 侧栏图只认 BMP，sharp 不出 BMP，这里拿它的原始像素自己写 24 位 BMP。
//
//   pnpm installer:art        改了 SVG 或应用图标后跑一次，生成物要提交（CI 不渲染，直接用）
//
// 侧栏图里的 {{ICON_PNG}} 换成 src-tauri/icons/icon.png 的 data URL。

import { createRequire } from "node:module";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// 从当前工作目录解析 sharp：单测环境里 import.meta.url 不是 file: URL，不能拿它建 require
const require = createRequire(`${process.cwd()}/`);
const sharp = require("sharp");

/** 像素（自上而下的 RGBA）→ 24 位 BMP 文件：文件头 14 字节 + 信息头 40 字节，行自下而上、BGR、补齐到 4 字节。 */
export function bmp24(width, height, rgba) {
  const rowSize = Math.floor((24 * width + 31) / 32) * 4;
  const pixelBytes = rowSize * height;
  const bmp = Buffer.alloc(54 + pixelBytes);
  bmp.write("BM", 0);
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(pixelBytes, 34);
  bmp.writeInt32LE(2835, 38);
  bmp.writeInt32LE(2835, 42);
  for (let y = 0; y < height; y++) {
    const src = (height - 1 - y) * width * 4;
    const dst = 54 + y * rowSize;
    for (let x = 0; x < width; x++) {
      const s = src + x * 4;
      const d = dst + x * 3;
      bmp[d] = rgba[s + 2];
      bmp[d + 1] = rgba[s + 1];
      bmp[d + 2] = rgba[s];
    }
  }
  return bmp;
}

/** 把一张 SVG 渲成给定尺寸的 24 位 BMP（density 72：SVG 的 1px 就是 1 个像素）。 */
export async function svgToBmp(svg, width, height) {
  const { data } = await sharp(Buffer.from(svg), { density: 72 })
    .resize(width, height)
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return bmp24(width, height, data);
}

// 被当模块导入（单测）时不渲染；那时的 import.meta.url 不是 file: URL，比较会抛错
const isMain = (() => {
  try {
    return !!process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  const ROOT = fileURLToPath(new URL("..", import.meta.url));
  const NSIS_DIR = join(ROOT, "src-tauri", "nsis");
  const iconPng = readFileSync(join(ROOT, "src-tauri", "icons", "icon.png")).toString("base64");
  const jobs = [
    ["header", 150, 57],
    ["sidebar", 164, 314],
  ];
  for (const [name, width, height] of jobs) {
    const svg = readFileSync(join(NSIS_DIR, `${name}.svg`), "utf8").replaceAll(
      "{{ICON_PNG}}",
      `data:image/png;base64,${iconPng}`,
    );
    writeFileSync(join(NSIS_DIR, `${name}.bmp`), await svgToBmp(svg, width, height));
    console.log(`${name}.bmp  ${width}×${height}`);
  }
}
