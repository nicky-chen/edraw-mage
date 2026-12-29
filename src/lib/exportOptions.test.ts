import { beforeEach, describe, expect, it } from "vitest";

import { preferences } from "@/preferences";

import { readImageOptions, writeImageOptions } from "./exportOptions";

const IMAGE = "editor.export.image";

describe("导出选项的记忆", () => {
  beforeEach(() => {
    preferences.removeItem(IMAGE);
  });

  it("没记过就是默认：不挑格式、2 倍、不透明、不分带", () => {
    expect(readImageOptions()).toEqual({
      format: undefined,
      scale: 2,
      transparent: false,
      tile_oversize: false,
    });
    expect(preferences.getItem(IMAGE)).toBeNull();
  });

  it("改过的选项记住，下次打开对话框读回来；范围不记", () => {
    writeImageOptions({ format: "jpg", scale: 3.5, transparent: true, tile_oversize: true });
    expect(readImageOptions()).toEqual({
      format: "jpg",
      scale: 3.5,
      transparent: true,
      tile_oversize: true,
    });
    expect(Object.keys(JSON.parse(preferences.getItem(IMAGE) ?? "{}")).sort()).toEqual([
      "format",
      "scale",
      "tile_oversize",
      "transparent",
    ]);
  });

  it("等于默认值的项不存；全都回到默认就把键删掉", () => {
    writeImageOptions({ format: "png", scale: 2, transparent: true, tile_oversize: false });
    expect(JSON.parse(preferences.getItem(IMAGE) ?? "{}")).toEqual({
      format: "png",
      transparent: true,
    });
    writeImageOptions({ format: undefined, scale: 2, transparent: false, tile_oversize: false });
    expect(preferences.getItem(IMAGE)).toBeNull();
  });

  it("存坏了的、对不上的那一项按默认算", () => {
    preferences.setItem(IMAGE, "{not json");
    expect(readImageOptions().scale).toBe(2);
    preferences.setItem(
      IMAGE,
      JSON.stringify({ format: "exe", scale: 99, transparent: "yes", tile_oversize: 1 }),
    );
    expect(readImageOptions()).toEqual({
      format: undefined,
      scale: 2,
      transparent: false,
      tile_oversize: false,
    });
    preferences.setItem(IMAGE, "[1,2]");
    expect(readImageOptions().scale).toBe(2);
  });
});
