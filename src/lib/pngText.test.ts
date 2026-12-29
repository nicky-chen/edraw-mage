import { describe, expect, it } from "vitest";

import { crc32, pngInsertText, pngReadText, SOURCE_KEYWORD, withSource } from "./pngText";

/** 一个只有 IHDR 与 IEND 的最小 PNG（1×1）。 */
function minimalPng(): Uint8Array {
  const bytes = new Uint8Array(8 + 25 + 12);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  bytes.set([0, 0, 0, 13], 8);
  bytes.set([0x49, 0x48, 0x44, 0x52], 12);
  bytes.set([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0], 16);
  bytes.set([0, 0, 0, 0], 29);
  bytes.set([0, 0, 0, 0], 33);
  bytes.set([0x49, 0x45, 0x4e, 0x44], 37);
  bytes.set([0, 0, 0, 0], 41);
  return bytes;
}

const u32 = (bytes: Uint8Array, at: number) =>
  ((bytes[at] << 24) >>> 0) + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);

describe("PNG 的 tEXt 块", () => {
  it("CRC-32 对得上标准向量", () => {
    const text = new TextEncoder().encode("123456789");
    expect(crc32(text)).toBe(0xcbf43926);
    expect(crc32(new Uint8Array())).toBe(0);
  });

  it("插在 IHDR 之后，块结构完整、CRC 正确，其余字节原样", () => {
    const png = minimalPng();
    const out = pngInsertText(png, SOURCE_KEYWORD, "UEsDBA==");
    expect(out.length).toBe(png.length + 12 + SOURCE_KEYWORD.length + 1 + 8);
    expect(Array.from(out.subarray(0, 33))).toEqual(Array.from(png.subarray(0, 33)));
    expect(Array.from(out.subarray(out.length - 12))).toEqual(
      Array.from(png.subarray(png.length - 12)),
    );
    const at = 33;
    expect(u32(out, at)).toBe(SOURCE_KEYWORD.length + 1 + 8);
    expect(String.fromCharCode(...out.subarray(at + 4, at + 8))).toBe("tEXt");
    expect(String.fromCharCode(...out.subarray(at + 8, at + 8 + SOURCE_KEYWORD.length))).toBe(
      SOURCE_KEYWORD,
    );
    expect(u32(out, at + 8 + u32(out, at))).toBe(
      crc32(out.subarray(at + 4, at + 8 + u32(out, at))),
    );
  });

  it("写进去的能读回来；没有这个关键字、不是 PNG、半截文件都读不出", () => {
    const png = pngInsertText(pngInsertText(minimalPng(), "Software", "x"), SOURCE_KEYWORD, "UEs=");
    expect(pngReadText(png, SOURCE_KEYWORD)).toBe("UEs=");
    expect(pngReadText(png, "Software")).toBe("x");
    expect(pngReadText(png, "other")).toBeNull();
    expect(pngReadText(minimalPng(), SOURCE_KEYWORD)).toBeNull();
    expect(pngReadText(new Uint8Array([1, 2, 3]), SOURCE_KEYWORD)).toBeNull();
    expect(pngReadText(png.subarray(0, 40), SOURCE_KEYWORD)).toBeNull();
    expect(pngReadText(png, SOURCE_KEYWORD)).toBe("UEs=");
    expect(pngReadText(minimalPng(), SOURCE_KEYWORD)).toBeNull();
  });

  it("给 PNG 补源数据：不是 PNG 或已经有了就原样返回；不是 ASCII 的关键字与不是 PNG 的字节拒绝", () => {
    const png = minimalPng();
    const once = withSource(png, "UEs=");
    expect(once).not.toBe(png);
    expect(pngReadText(once, SOURCE_KEYWORD)).toBe("UEs=");
    expect(withSource(once, "别的")).toBe(once);
    expect(withSource(png, "")).toBe(png);
    const other = new Uint8Array([1, 2, 3]);
    expect(withSource(other, "UEs=")).toBe(other);
    expect(() => pngInsertText(png, "", "x")).toThrow();
    expect(() => pngInsertText(png, "a".repeat(80), "x")).toThrow();
    expect(() => pngInsertText(png, "关键字", "x")).toThrow();
    expect(() => pngInsertText(other, SOURCE_KEYWORD, "x")).toThrow();
  });

  it("二十几 MB 的 base64 也读得回：不把几十万个字节展开成函数参数", () => {
    const big = "QUJD".repeat(6_000_000 / 4);
    const png = withSource(minimalPng(), big);
    expect(pngReadText(png, SOURCE_KEYWORD)).toBe(big);
  });

  it("Latin-1 的高位字节原样往返", () => {
    const png = pngInsertText(minimalPng(), "k", "\u00e9\u00ff");
    expect(pngReadText(png, "k")).toBe("\u00e9\u00ff");
  });
});
