// 硬编码中文门禁：界面文案必须走 t()。
// 扫描 src 下 .tsx（非测试文件），拦三类（先剥注释，中文注释不算）：
//   a) UI 属性裸中文：placeholder/title/label/aria-label/message/description/tooltip = 或 : "中文"
//   b) JSX 文本节点裸中文：>…中文…<
//   c) notify/message 类调用里的裸中文
// 本项目不设基线：出现即失败。

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

import {
  hardcodedCjkKey,
  listSourceFiles,
  scanHardcodedCjk,
} from "../../scripts/lib/i18n-logic.mjs";

const files = listSourceFiles("src", { ext: /\.tsx$/, skip: ["locales", "test"] }).filter(
  (f) => !f.endsWith(".test.tsx"),
);
const findings = scanHardcodedCjk(files, (rel) =>
  readFileSync(resolve(process.cwd(), rel), "utf8"),
);

describe("硬编码中文", () => {
  it("确实扫描到了组件源码（自检）", () => {
    expect(files.some((f) => f.endsWith("App.tsx"))).toBe(true);
  });

  it("组件里不得硬编码中文：新 UI 文案必须走 t()", () => {
    const hits = findings.map(hardcodedCjkKey);
    expect(hits, `${hits.length} 处硬编码中文:\n${hits.join("\n")}`).toEqual([]);
  });
});
