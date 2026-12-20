// i18n 未引用词条门禁：写了的词条必须有引用。
// 判定规则在 scripts/lib/i18n-logic.mjs 的 collectUsedKeys（四维度，宁漏勿误报）：
// t() 字面量、模板前缀家族 t(`前缀.${id}`)、全文点分 token、xxxKey 属性值。
// 本项目没有历史包袱，不设基线：出现未引用词条即失败——要么删词条，要么补引用。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  BASE_LOCALE,
  collectUsedKeys,
  flattenLocale,
  listSourceFiles,
  readLocaleFile,
} from "../../scripts/lib/i18n-logic.mjs";

const bundle = readLocaleFile(`src/i18n/locales/${BASE_LOCALE}.json`);
const allKeys = new Set(flattenLocale(bundle).keys());

// 扫描范围与 keyCoverage 对齐：src 下 ts/tsx（含测试文件——测试里引用的 key 也算使用），
// 排除语言包目录自身。
const files = listSourceFiles("src", { ext: /\.(ts|tsx)$/, skip: ["locales"] });
const used = collectUsedKeys(files, allKeys, (rel) =>
  readFileSync(resolve(process.cwd(), rel), "utf8"),
);

describe("i18n 未引用词条", () => {
  it("基准语言包的每条词条都有引用", () => {
    const unused = [...allKeys].filter((key) => !used.has(key)).sort();
    expect(
      unused,
      `${unused.length} 条词条没有任何引用（删掉，或改成 t() 引用）:\n${unused.join("\n")}`,
    ).toEqual([]);
  });

  it("动态 key 的前缀家族能被识别（自检，防止检测器失效后全量误报）", () => {
    // tabs.* 全部通过 t(`tabs.${id}`) 引用
    expect(used.has("tabs.home")).toBe(true);
    expect(used.has("tabs.advanced")).toBe(true);
  });
});
