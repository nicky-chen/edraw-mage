#!/usr/bin/env node
/**
 * i18n 同步脚本 — 以 zh.json 为基准同步 en / zh-TW 的 key 结构：
 *   - 目标缺失的 key → 补 `[待翻译]:<zh 原文>` 占位（翻译者拿文件即知原文）；
 *   - 目标多余的 key → 删除；
 *   - 已有译文（含占位符）一律不动。
 *
 * 用法：pnpm i18n:sync
 * 注意：占位符会被 localeIntegrity 测试拦截（硬门禁），sync 后需补译再提交。
 * 不做字典序重排，保留 zh.json 的语义分组顺序。
 */
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { BASE_LOCALE, TARGET_LOCALES, deepSync, parseLocaleJson, serializeLocaleJson } from "./lib/i18n-logic.mjs";

const LOCALE_DIR = resolve(process.cwd(), "src/i18n/locales");

function readLocale(locale) {
  return parseLocaleJson(readFileSync(resolve(LOCALE_DIR, `${locale}.json`), "utf8"));
}

const base = readLocale(BASE_LOCALE);
let touched = 0;

for (const locale of TARGET_LOCALES) {
  const target = readLocale(locale);
  const { tree, report } = deepSync(base, target);
  if (report.added.length > 0 || report.removed.length > 0) {
    writeFileSync(resolve(LOCALE_DIR, `${locale}.json`), serializeLocaleJson(tree), "utf8");
    touched += 1;
  }
  console.log(`[${locale}] +${report.added.length} / -${report.removed.length}`);
  for (const key of report.added.slice(0, 20)) console.log(`  + ${key}`);
  if (report.added.length > 20) console.log(`  … 另外 ${report.added.length - 20} 个`);
  for (const key of report.removed.slice(0, 20)) console.log(`  - ${key}`);
  if (report.removed.length > 20) console.log(`  … 另外 ${report.removed.length - 20} 个`);
}

console.log(
  touched === 0
    ? "i18n 同步完成：en / zh-TW 与 zh 的 key 结构一致，无改动"
    : `i18n 同步完成：已更新 ${touched} 个文件（占位词条需补译，否则 verify 拦截）`,
);
