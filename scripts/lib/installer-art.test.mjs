// scripts/render-installer-art.mjs 的回归测试：Windows 安装向导两张品牌图的 BMP 编码。
// NSIS 的 MUI 只认 BMP，sharp 出不了，这里自己写 24 位 BMP——文件头各字段、行序（自下而上）、
// 像素序（BGR）和每行的 4 字节补齐错一个，向导里就是花屏或斜纹。

import { describe, expect, it } from "vitest";

import { bmp24, svgToBmp } from "../render-installer-art.mjs";

describe("bmp24", () => {
  it("文件头：BM、总长、像素偏移 54、信息头 40、宽高、1 个平面、24 位、72 DPI", () => {
    // 2×2 像素：行补齐到 4 字节后每行 8 字节（2×3=6 补 2）
    const bmp = bmp24(2, 2, Buffer.alloc(16));
    expect(bmp.subarray(0, 2).toString("ascii")).toBe("BM");
    expect(bmp.readUInt32LE(2)).toBe(54 + 16);
    expect(bmp.readUInt32LE(10)).toBe(54);
    expect(bmp.readUInt32LE(14)).toBe(40);
    expect(bmp.readInt32LE(18)).toBe(2);
    expect(bmp.readInt32LE(22)).toBe(2);
    expect(bmp.readUInt16LE(26)).toBe(1);
    expect(bmp.readUInt16LE(28)).toBe(24);
    expect(bmp.readUInt32LE(34)).toBe(16);
    expect(bmp.readInt32LE(38)).toBe(2835);
  });

  it("像素：自上而下的 RGBA 进去，出来是自下而上的 BGR，行尾补零", () => {
    // 2×2：左上红、右上绿、左下蓝、右下白（RGBA）
    const rgba = Buffer.from([
      255,
      0,
      0,
      255,
      0,
      255,
      0,
      255, //
      0,
      0,
      255,
      255,
      255,
      255,
      255,
      255,
    ]);
    const bmp = bmp24(2, 2, rgba);
    // 第一行存的是最下面一行：蓝、白、补零
    expect([...bmp.subarray(54, 62)]).toEqual([255, 0, 0, 255, 255, 255, 0, 0]);
    // 第二行是最上面一行：红、绿、补零
    expect([...bmp.subarray(62, 70)]).toEqual([0, 0, 255, 0, 255, 0, 0, 0]);
  });

  it("宽度是 4 的倍数时不补齐", () => {
    const bmp = bmp24(4, 1, Buffer.alloc(16));
    expect(bmp.length).toBe(54 + 12);
  });
});

describe("svgToBmp", () => {
  it("SVG 的 1px 渲成 1 个像素：尺寸照旧，颜色是填充色", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2" fill="#ff8000"/></svg>';
    const bmp = await svgToBmp(svg, 3, 2);
    expect(bmp.readInt32LE(18)).toBe(3);
    expect(bmp.readInt32LE(22)).toBe(2);
    // 每个像素都是 #ff8000 → BGR: 00 80 ff
    expect([...bmp.subarray(54, 57)]).toEqual([0x00, 0x80, 0xff]);
  });

  it("尺寸与 SVG 的 width/height 不同时按参数缩放", async () => {
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="114"><rect width="300" height="114" fill="#000"/></svg>';
    const bmp = await svgToBmp(svg, 150, 57);
    expect(bmp.readInt32LE(18)).toBe(150);
    expect(bmp.readInt32LE(22)).toBe(57);
  });
});
