import { afterEach, describe, expect, it } from "vitest";
import { preferences } from "@/preferences";
import { readRails, saveRails } from "./RailDialog";

describe("两侧工具栏设置", () => {
  afterEach(() => saveRails({}));

  it("过滤旧入口和重复项，并按工具栏展示顺序恢复", () => {
    preferences.setItem(
      "editor.railVisibility",
      JSON.stringify({
        left: ["image", "extra", "image", "template", "outline"],
        right: ["versions", "legacy", "guide", "guide"],
      }),
    );
    expect(readRails()).toEqual({ left: ["template", "image"], right: ["guide", "versions"] });
  });

  it("单侧数据缺失只恢复该侧，不能用版本窗口代替可展开的面板", () => {
    preferences.setItem(
      "editor.railVisibility",
      JSON.stringify({ left: ["symbols"], right: ["versions"] }),
    );
    expect(readRails()).toEqual({ left: ["symbols"] });
    preferences.setItem("editor.railVisibility", "not-json");
    expect(readRails()).toEqual({});
    saveRails({ right: ["style", "properties"] });
    expect(readRails()).toEqual({ right: ["style", "properties"] });
    saveRails({});
    expect(preferences.getItem("editor.railVisibility")).toBeNull();
  });
});
