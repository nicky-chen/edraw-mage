// i18n locale 完整性门禁（语言包文件本身）。与 keyCoverage 互补：
// keyCoverage 守「代码引用的 key 有词条」，这里守「三个语言包之间」：
//   1. en / zh-TW 的 key 集合与 zh（基准）完全一致——缺失即漏翻，多余即已删词条残留；
//   2. 叶子值必须是 string；
//   3. 不得残留 [待翻译] 占位符（pnpm i18n:sync 补位后必须补译完才能提交）；
//   4. 每个 key 的 {{插值}} 变量三语一致。
// 工作流：改了 zh.json → pnpm i18n:sync 补占位 → 翻译 → 提交。

import { describe, expect, it } from "vitest";

import {
  BASE_LOCALE,
  PLACEHOLDER_PREFIX,
  TARGET_LOCALES,
  flattenLocale,
  interpolationVars,
  readLocaleFile,
} from "../../scripts/lib/i18n-logic.mjs";

const LOCALES = [BASE_LOCALE, ...TARGET_LOCALES] as const;
const MAX_ISSUES = 50;

const bundles = Object.fromEntries(
  LOCALES.map((locale) => [locale, readLocaleFile(`src/i18n/locales/${locale}.json`)]),
) as Record<string, Record<string, unknown>>;

const flat = Object.fromEntries(
  LOCALES.map((locale) => [locale, flattenLocale(bundles[locale])]),
) as Record<string, Map<string, string>>;

describe("i18n locale 完整性", () => {
  it("en / zh-TW 的 key 集合与 zh 完全一致", () => {
    const baseKeys = new Set(flat[BASE_LOCALE].keys());
    expect(baseKeys.size).toBeGreaterThan(200);

    const issues: string[] = [];
    for (const locale of TARGET_LOCALES) {
      const keys = new Set(flat[locale].keys());
      for (const key of baseKeys) {
        if (!keys.has(key)) issues.push(`${locale} 缺少 ${key}`);
      }
      for (const key of keys) {
        if (!baseKeys.has(key))
          issues.push(`${locale} 多出 ${key}（zh 已删，跑 pnpm i18n:sync 清理）`);
      }
    }
    expect(
      issues.slice(0, MAX_ISSUES),
      `共 ${issues.length} 个 key 集差异\n${issues.join("\n")}`,
    ).toEqual([]);
  });

  it("叶子值必须是 string", () => {
    const issues: string[] = [];
    const walk = (obj: Record<string, unknown>, prefix: string, locale: string) => {
      for (const [k, v] of Object.entries(obj)) {
        const path = prefix ? `${prefix}.${k}` : k;
        if (v !== null && typeof v === "object") {
          if (Array.isArray(v)) issues.push(`${locale} ${path} 是数组（本仓语言包只用嵌套对象）`);
          else walk(v as Record<string, unknown>, path, locale);
        } else if (typeof v !== "string") {
          issues.push(`${locale} ${path} = ${JSON.stringify(v)}`);
        }
      }
    };
    for (const locale of LOCALES) walk(bundles[locale], "", locale);
    expect(issues).toEqual([]);
  });

  it("不得残留 [待翻译] 占位符", () => {
    const issues: string[] = [];
    for (const locale of LOCALES) {
      for (const [key, value] of flat[locale]) {
        if (value.startsWith(PLACEHOLDER_PREFIX))
          issues.push(`${locale} ${key} = ${value.slice(0, 60)}`);
      }
    }
    expect(
      issues.slice(0, MAX_ISSUES),
      `共 ${issues.length} 个未翻译占位\n${issues.join("\n")}`,
    ).toEqual([]);
  });

  it("每个 key 的 {{插值}} 变量三语一致", () => {
    const issues: string[] = [];
    for (const [key, baseValue] of flat[BASE_LOCALE]) {
      const baseVars = interpolationVars(baseValue);
      for (const locale of TARGET_LOCALES) {
        const value = flat[locale].get(key);
        if (value === undefined) continue; // key 集差异由上一条断言报告
        const vars = interpolationVars(value);
        const missing = [...baseVars].filter((v) => !vars.has(v));
        const extra = [...vars].filter((v) => !baseVars.has(v));
        if (missing.length > 0 || extra.length > 0) {
          issues.push(
            `${locale} ${key}: zh=${JSON.stringify([...baseVars])} ${locale}=${JSON.stringify([...vars])}`,
          );
        }
      }
    }
    expect(
      issues.slice(0, MAX_ISSUES),
      `共 ${issues.length} 个插值变量不匹配\n${issues.join("\n")}`,
    ).toEqual([]);
  });

  it("译文长度异常只告警（> zh 原文长度 ×4 + 80 视为疑似塞了注释）", () => {
    const warnings: string[] = [];
    for (const locale of TARGET_LOCALES) {
      for (const [key, baseValue] of flat[BASE_LOCALE]) {
        const value = flat[locale].get(key);
        if (value === undefined || value.length <= baseValue.length * 4 + 80) continue;
        warnings.push(`${locale} ${key}: ${baseValue.length} → ${value.length} 字符`);
      }
    }
    if (warnings.length > 0) {
      console.warn(
        `[i18n] ${warnings.length} 条译文异常超长（不拦截）：\n${warnings.slice(0, 20).join("\n")}`,
      );
    }
  });
});
