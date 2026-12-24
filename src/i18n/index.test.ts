import { describe, expect, it } from "vitest";

import en from "./locales/en.json";
import zh from "./locales/zh.json";
import zhTW from "./locales/zh-TW.json";
import i18n, { LANGUAGES, LANGUAGE_STORAGE_KEY, changeLanguage, resolveLanguage } from "./index";

describe("resolveLanguage · 初始语言", () => {
  it("本地存储的偏好优先于系统语言", () => {
    expect(resolveLanguage("en", "zh-CN")).toBe("en");
    expect(resolveLanguage("zh-TW", "en-US")).toBe("zh-TW");
    expect(resolveLanguage("zh", "zh-HK")).toBe("zh");
  });

  it("繁体中文地区的系统语言用繁体", () => {
    for (const tag of ["zh-TW", "zh-Hant", "zh-HK", "zh-hant-tw", "zh-MO"]) {
      expect(resolveLanguage(null, tag), tag).toBe("zh-TW");
    }
  });

  it("其余中文系统语言用简体", () => {
    for (const tag of ["zh", "zh-CN", "zh-Hans-CN", "zh-SG", "zh-Hans"]) {
      expect(resolveLanguage(null, tag), tag).toBe("zh");
    }
  });

  it("英文系统用英文；其他语言与缺失值回退默认简体", () => {
    expect(resolveLanguage(null, "en-US")).toBe("en");
    expect(resolveLanguage(null, "en-GB")).toBe("en");
    expect(resolveLanguage(null, "ja-JP")).toBe("zh");
    expect(resolveLanguage(null, undefined)).toBe("zh");
    expect(resolveLanguage(null, "")).toBe("zh");
  });

  it("不合法的存储值不生效", () => {
    expect(resolveLanguage("ja", "en-US")).toBe("en");
    expect(resolveLanguage("", "zh-CN")).toBe("zh");
    expect(resolveLanguage(42, "zh-CN")).toBe("zh");
  });
});

describe("i18n 注册与切换", () => {
  it("打包后三语每个词条和插值都与源文件一致", () => {
    for (const [language, expected] of Object.entries({ zh, en, "zh-TW": zhTW })) {
      expect(i18n.getResourceBundle(language, "translation")).toEqual(expected);
    }
  });

  it("只注册 zh / zh-TW / en", () => {
    expect(Object.keys(i18n.services.resourceStore.data).sort()).toEqual(["en", "zh", "zh-TW"]);
    expect([...LANGUAGES].sort()).toEqual(["en", "zh", "zh-TW"]);
  });

  it("三种语言都能把同一个 key 翻出来，而不是回落成原始 key", async () => {
    const translations = new Map<string, string>();
    for (const language of LANGUAGES) {
      await i18n.changeLanguage(language);
      translations.set(language, String(i18n.t("tabs.home")));
    }
    expect([...translations.keys()]).toHaveLength(3);
    expect(new Set(translations.values()).size).toBe(3);
    for (const value of translations.values()) expect(value).not.toBe("tabs.home");
  });

  it("changeLanguage 立即生效、记住偏好，并同步 <html lang> 与标题", async () => {
    await changeLanguage("en");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("en");
    expect(i18n.language).toBe("en");
    expect(document.documentElement.lang).toBe("en");
    expect(document.title).toBe("edraw-mage");

    await changeLanguage("zh-TW");
    expect(document.documentElement.lang).toBe("zh-TW");
    expect(document.title).toBe("句芒圖示");

    await changeLanguage("zh");
    expect(window.localStorage.getItem(LANGUAGE_STORAGE_KEY)).toBe("zh");
    expect(document.documentElement.lang).toBe("zh-CN");
    expect(document.title).toBe("句芒图示");
  });
});
