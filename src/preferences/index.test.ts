import { afterEach, expect, it, vi } from "vitest";
import { initPreferences, preferences } from "./index";

afterEach(() => {
  localStorage.clear();
  vi.restoreAllMocks();
});

it("仅迁移已知偏好，旧值不能覆盖数据库的新值", async () => {
  localStorage.setItem("editor.view", "legacy");
  localStorage.setItem("editor.otherWindow", "untouched");
  localStorage.setItem("language", "zh");
  const sync = vi.fn(async (): Promise<[string, string][]> => [["language", "en"]]);
  await initPreferences(sync);
  expect(sync).toHaveBeenLastCalledWith([["editor.view", "legacy"]]);
  expect(preferences.getItem("language")).toBe("en");
  expect(preferences.getItem("editor.view")).toBe("legacy");
  expect(localStorage.getItem("editor.view")).toBeNull();
  expect(localStorage.getItem("editor.otherWindow")).toBe("untouched");
});

it("读库失败后只在本次会话缓存，不重建第二份落盘状态", async () => {
  await expect(
    initPreferences(async () => {
      throw Error("offline");
    }),
  ).rejects.toThrow();
  preferences.setItem("editor.panel", "style");
  expect(preferences.getItem("editor.panel")).toBe("style");
  expect(localStorage.getItem("editor.panel")).toBeNull();
});

it("迁移写入失败时保留旧值以供重试", async () => {
  vi.spyOn(console, "warn").mockImplementation(() => {});
  localStorage.setItem("editor.panel", "style");
  await initPreferences(async (edits) => {
    if (edits.length) throw Error("failed");
    return [];
  });
  expect(localStorage.getItem("editor.panel")).toBe("style");
});
