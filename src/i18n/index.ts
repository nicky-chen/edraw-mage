import { preferences } from "@/preferences";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

import messages from "virtual:editor-locales";

type Dictionary = { [key: string]: string | Dictionary };

function dictionary(tree: typeof messages, language: 0 | 1 | 2): Dictionary {
  const output: Dictionary = {};
  for (const [key, value] of Object.entries(tree)) {
    if (Array.isArray(value)) {
      const text = value[language];
      output[key] = text === 0 ? value[0] : text;
    } else {
      output[key] = dictionary(value, language);
    }
  }
  return output;
}

export type Language = "zh" | "zh-TW" | "en";

/** 支持的语言，顺序即语言选择器里的顺序。 */
export const LANGUAGES: readonly Language[] = ["zh", "zh-TW", "en"];

/** 语言偏好持久化键。 */
export const LANGUAGE_STORAGE_KEY = "language";

const DEFAULT_LANGUAGE: Language = "zh";
const HTML_LANG: Record<Language, string> = { "zh-TW": "zh-TW", zh: "zh-CN", en: "en" };

function isLanguage(value: unknown): value is Language {
  return typeof value === "string" && (LANGUAGES as readonly string[]).includes(value);
}

/**
 * 初始语言：本地存储的偏好 > 系统语言 > 默认。
 * 系统语言按 BCP 47 前缀判断：繁体中文地区（hant / tw / hk / mo）用繁体，其余中文用简体。
 */
export function resolveLanguage(stored: unknown, systemTag: string | undefined): Language {
  if (isLanguage(stored)) return stored;
  const tag = systemTag?.toLowerCase();
  if (!tag) return DEFAULT_LANGUAGE;
  if (/^zh(-hant|-tw|-hk|-mo)/.test(tag)) return "zh-TW";
  if (tag.startsWith("zh")) return "zh";
  if (tag.startsWith("en")) return "en";
  return DEFAULT_LANGUAGE;
}

function getInitialLanguage(): Language {
  let stored: unknown = null;
  try {
    stored =
      typeof window === "undefined" ? null : preferences.getItem(LANGUAGE_STORAGE_KEY);
  } catch {
    // 偏好存储不可用（隐私模式等）时按系统语言走
  }
  const system =
    typeof navigator === "undefined"
      ? undefined
      : (navigator.languages?.[0] ?? navigator.language ?? undefined);
  return resolveLanguage(stored, system);
}

void i18n.use(initReactI18next).init({
  resources: {
    en: { translation: dictionary(messages, 2) },
    zh: { translation: dictionary(messages, 0) },
    "zh-TW": { translation: dictionary(messages, 1) },
  },
  lng: getInitialLanguage(),
  fallbackLng: "en",
  interpolation: { escapeValue: false }, // React 已默认转义
  debug: false,
});

/** 界面标题与 <html lang> 跟随语言：lang 不同步的话读屏器会按错误语种朗读。 */
const applyDocumentLanguage = () => {
  if (typeof document === "undefined") return;
  document.documentElement.lang = HTML_LANG[i18n.language as Language] ?? "zh-CN";
  document.title = i18n.t("app.name");
};
applyDocumentLanguage();
i18n.on("languageChanged", applyDocumentLanguage);

/** 切换语言并记住偏好；立即生效，不需要重启。 */
export async function changeLanguage(language: Language): Promise<void> {
  try {
    preferences.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // 存不下就只在本次会话生效
  }
  await i18n.changeLanguage(language);
}

export default i18n;
