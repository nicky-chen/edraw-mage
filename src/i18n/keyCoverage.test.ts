// i18n key 覆盖守卫：代码里引用的词条必须在 zh / zh-TW / en 三语都有。
// 守两类引用：① t("字面量") 的绝对 key；② t(`前缀.${id}`) 的模板前缀家族——
// 这类调用静态扫描看不到完整 key，只断言前缀下确实有词条，避免写错前缀后静默显示原始 key。

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  BASE_LOCALE,
  TARGET_LOCALES,
  flattenLocale,
  readLocaleFile,
} from "../../scripts/lib/i18n-logic.mjs";

const LOCALES = [BASE_LOCALE, ...TARGET_LOCALES] as const;

type Bundle = Record<string, unknown>;

function read(rel: string): string {
  return readFileSync(resolve(process.cwd(), rel), "utf8");
}

function sourceFiles(dir = "src"): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(resolve(process.cwd(), dir), { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name === "locales") continue;
      out.push(...sourceFiles(`${dir}/${entry.name}`));
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name)) {
      out.push(`${dir}/${entry.name}`);
    }
  }
  return out;
}

function lookup(bundle: Bundle, key: string): unknown {
  let cursor: unknown = bundle;
  for (const part of key.split(".")) {
    if (typeof cursor !== "object" || cursor === null) return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

const files = sourceFiles();
const sources = files.map((file) => ({ file, text: read(file) }));

/** t("…") 里的绝对字面量 key。 */
function literalKeys(): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const { file, text } of sources) {
    for (const match of text.matchAll(/\bt\(\s*"([^"]+)"/g)) {
      const key = match[1];
      if (key.endsWith(".") || key.includes("${")) continue;
      found.set(key, [...(found.get(key) ?? []), file]);
    }
  }
  return found;
}

/** t(`前缀.${…}`) 的前缀。 */
function templatePrefixes(): { prefix: string; file: string }[] {
  const out: { prefix: string; file: string }[] = [];
  for (const { file, text } of sources) {
    for (const match of text.matchAll(/\bt\(\s*`([^`$]*)\$\{/g)) {
      if (match[1]) out.push({ prefix: match[1], file });
    }
  }
  return out;
}

const bundles = Object.fromEntries(
  LOCALES.map((locale) => [locale, readLocaleFile(`src/i18n/locales/${locale}.json`) as Bundle]),
) as Record<(typeof LOCALES)[number], Bundle>;

const flat = Object.fromEntries(
  LOCALES.map((locale) => [locale, flattenLocale(bundles[locale])]),
) as Record<(typeof LOCALES)[number], Map<string, string>>;

describe("i18n key 覆盖", () => {
  it('所有 t("字面量") key 在 zh / zh-TW / en 都有词条', () => {
    const keys = literalKeys();
    expect(keys.size).toBeGreaterThan(40);

    const missing = [...keys.keys()]
      .map((key) => ({
        key,
        locales: LOCALES.filter((locale) => lookup(bundles[locale], key) === undefined),
        files: keys.get(key)!,
      }))
      .filter((entry) => entry.locales.length > 0)
      .map((entry) => `${entry.key} [缺 ${entry.locales.join(",")}] <- ${entry.files[0]}`);
    expect(missing).toEqual([]);
  });

  it("模板前缀家族 t(`前缀.${id}`) 的前缀下确实有词条", () => {
    const families = templatePrefixes();
    expect(families.length).toBeGreaterThan(3);
    const broken = families
      .filter(({ prefix }) => ![...flat[BASE_LOCALE].keys()].some((key) => key.startsWith(prefix)))
      .map(({ prefix, file }) => `${prefix} 下没有任何词条 <- ${file}`);
    expect(broken).toEqual([]);
  });
});
