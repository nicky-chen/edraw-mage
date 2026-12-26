import { expect, it } from "vitest";
import { artwork, correctedSticker } from "./vectorArt";

it("仅校正完整匹配的旧版贴纸，保留每张的配色与图案", () => {
  const stickers = artwork(true);
  expect(stickers).toHaveLength(48);
  const dots = ["#e74c3c", "#9b59b6", "#f5a623", "#0b5ed7", "#017fff", "#1abc9c"];
  for (const [index, current] of stickers.entries()) {
    const [prefix, data] = current.data_url.split(",");
    const svg = atob(data);
    expect(svg).not.toContain("<circle");
    const dotted = svg.replace("/>", `/><circle cx="23" cy="1" r="3" fill="${dots[index % 6]}"/>`);
    const old = dotted.replace(
      /<rect [^>]+? fill=/,
      '<path d="M-1 2Q0 -3 6 -2L22 -1Q27 0 26 7L25 22Q24 27 18 26L2 25Q-3 24 -2 18Z" fill=',
    );
    expect(correctedSticker(prefix + "," + btoa(old))).toEqual(current);
    expect(correctedSticker(prefix + "," + btoa(dotted))).toEqual(current);
    expect(correctedSticker(current.data_url)).toBeUndefined();
    const modified = old.replace('stroke="#ffffff"', 'stroke="#123456"');
    expect(correctedSticker(prefix + "," + btoa(modified))).toBeUndefined();
  }
});

it("普通图标和无效图片不提供贴纸校正", () => {
  for (const item of artwork(false)) expect(correctedSticker(item.data_url)).toBeUndefined();
  for (const item of artwork(false, { style: "multi" })) {
    expect(atob(item.data_url.split(",")[1])).toContain('<circle cx="15" cy="10" r="11"');
    expect(correctedSticker(item.data_url)).toBeUndefined();
  }
  expect(correctedSticker()).toBeUndefined();
  expect(correctedSticker("data:image/svg+xml;base64,?")).toBeUndefined();
});

it("套组使用独立的可插入图片，各图案编号与内容不重复", async () => {
  const { stickerPacks, stickers } = await import("./stickerCatalog");
  expect(new Set(stickerPacks.map((p) => p.key)).size).toBe(10);
  expect(stickers).toHaveLength(105);
  expect(new Set(stickers.map((item) => item.id)).size).toBe(stickers.length);
  expect(new Set(stickers.map((item) => item.data_url)).size).toBe(stickers.length);
  for (const item of stickers) {
    const raw = atob(item.data_url.split(",")[1]);
    const doc = new DOMParser().parseFromString(raw, "image/svg+xml");
    expect(doc.documentElement.localName, item.id).toBe("svg");
    expect(raw).not.toMatch(/undefined|NaN|<script|<image/);
    expect(correctedSticker(item.data_url)).toBeUndefined();
  }
});
