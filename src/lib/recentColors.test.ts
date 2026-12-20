import { beforeEach, describe, expect, it } from "vitest";

import {
  RECENT_COLORS_KEY,
  RECENT_COLORS_LIMIT,
  clearRecentColors,
  normalizeColor,
  pushRecentColor,
  recentColors,
} from "./recentColors";
import {
  RECENT_FONTS_KEY,
  RECENT_FONTS_LIMIT,
  clearRecentFonts,
  pushRecentFont,
  recentFonts,
} from "./recentFonts";

describe("最近使用颜色", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("新的在前，去重后挪到最前，最多记上限个", () => {
    expect(recentColors()).toEqual([]);
    pushRecentColor("#ff0000");
    pushRecentColor("#00ff00");
    expect(recentColors()).toEqual(["#00ff00", "#ff0000"]);
    // 再用一次已有的：挪到最前，不留两份
    pushRecentColor("#ff0000");
    expect(recentColors()).toEqual(["#ff0000", "#00ff00"]);
    // 超出上限：最旧的丢掉
    for (let index = 0; index < RECENT_COLORS_LIMIT + 2; index += 1) {
      pushRecentColor(`#0000${index.toString(16).padStart(2, "0")}`);
    }
    const stored = recentColors();
    expect(stored).toHaveLength(RECENT_COLORS_LIMIT);
    expect(stored[0]).toBe("#00000b");
    expect(stored).not.toContain("#ff0000");
    // 存进去的就是一份字符串数组
    expect(JSON.parse(window.localStorage.getItem(RECENT_COLORS_KEY) ?? "[]")).toHaveLength(
      RECENT_COLORS_LIMIT,
    );
  });

  it("颜色不分大小写：写法统一成小写，比较时不把同一个色记两遍", () => {
    expect(normalizeColor("  #FF00AA ")).toBe("#ff00aa");
    pushRecentColor("#FF00AA");
    pushRecentColor("#ff00aa");
    expect(recentColors()).toEqual(["#ff00aa"]);
  });

  it("存坏了、存了不是数组的东西、或存储不可用：按没有记录处理", () => {
    window.localStorage.setItem(RECENT_COLORS_KEY, "{oops");
    expect(recentColors()).toEqual([]);
    window.localStorage.setItem(RECENT_COLORS_KEY, JSON.stringify({ a: 1 }));
    expect(recentColors()).toEqual([]);
    // 数组里混着不是字符串的、空串的、重复的：读的时候滤掉
    window.localStorage.setItem(
      RECENT_COLORS_KEY,
      JSON.stringify(["#ffffff", 42, "", "#ffffff", null, "#191919"]),
    );
    expect(recentColors()).toEqual(["#ffffff", "#191919"]);
    clearRecentColors();
    expect(recentColors()).toEqual([]);

    // 隐私模式之类：localStorage 一读一写都抛异常，也不能把调用方带崩
    const getItem = window.localStorage.getItem;
    const setItem = window.localStorage.setItem;
    window.localStorage.getItem = () => {
      throw new Error("blocked");
    };
    window.localStorage.setItem = () => {
      throw new Error("blocked");
    };
    try {
      expect(recentColors()).toEqual([]);
      expect(pushRecentColor("#ff0000")).toEqual(["#ff0000"]);
    } finally {
      window.localStorage.getItem = getItem;
      window.localStorage.setItem = setItem;
    }
  });
});

describe("最近使用字体", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  it("新的在前、去重、最多记上限个，与最近使用颜色各记各的", () => {
    expect(recentFonts()).toEqual([]);
    for (const family of ["Arial", "Helvetica", "Georgia", "Arial", "Verdana", "Tahoma"]) {
      pushRecentFont(family);
    }
    // Arial 用过两次只留一份，而且挪到了它最后一次用的位置（Georgia 之前）：共 5 种，正好到上限
    expect(recentFonts()).toEqual(["Tahoma", "Verdana", "Arial", "Georgia", "Helvetica"]);
    pushRecentFont("Impact");
    // 到了上限：最久没用的（Helvetica）让位
    expect(recentFonts()).toEqual(["Impact", "Tahoma", "Verdana", "Arial", "Georgia"]);
    expect(recentFonts()).toHaveLength(RECENT_FONTS_LIMIT);
    expect(recentColors()).toEqual([]);
    clearRecentFonts();
    expect(recentFonts()).toEqual([]);
    expect(window.localStorage.getItem(RECENT_FONTS_KEY)).toBeNull();
  });
});
