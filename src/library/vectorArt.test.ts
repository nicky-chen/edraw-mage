import { expect, it } from "vitest";
import { artwork, correctedSticker } from "./vectorArt";

it("仅校正完整匹配的旧版贴纸，保留每张的配色与图案", () => {
  const stickers = artwork(true);
  expect(stickers).toHaveLength(48);
  for (const current of stickers) {
    const [prefix, data] = current.data_url.split(",");
    const old = atob(data).replace(
      /<rect [^>]+? fill=/,
      '<path d="M-1 2Q0 -3 6 -2L22 -1Q27 0 26 7L25 22Q24 27 18 26L2 25Q-3 24 -2 18Z" fill=',
    );
    expect(correctedSticker(prefix + "," + btoa(old))).toEqual(current);
    expect(correctedSticker(current.data_url)).toBeUndefined();
    const modified = old.replace('stroke="#ffffff"', 'stroke="#123456"');
    expect(correctedSticker(prefix + "," + btoa(modified))).toBeUndefined();
  }
});

it("普通图标和无效图片不提供贴纸校正", () => {
  for (const item of artwork(false)) expect(correctedSticker(item.data_url)).toBeUndefined();
  expect(correctedSticker()).toBeUndefined();
  expect(correctedSticker("data:image/svg+xml;base64,?")).toBeUndefined();
});
