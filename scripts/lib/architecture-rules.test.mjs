// scripts/lib/architecture-rules.mjs 判定矩阵回归测试。
// 覆盖：import 提取（单行 / 多行 / export-from / 动态 / type）、specifier 解析
// （alias / 相对路径 / 外部 / 越根）、违规判定（白名单 / 同模块 / (root) / 未声明模块 / 忽略路径）、
// baseline 指纹比对、--changed 上游闭包。纯内存 fixture，不碰真实仓库——
// 这里验的是判定逻辑本身，真实仓库的检查是 `pnpm architecture:check`。

import { describe, expect, it } from "vitest";
import {
  buildReverseIndex,
  diffAgainstBaseline,
  extractImportSpecifiers,
  findViolations,
  fingerprint,
  moduleOf,
  resolveSpecifier,
  upstreamClosure,
} from "./architecture-rules.mjs";

const policy = {
  root: "src",
  alias: { "@": "src" },
  ignoredPaths: ["src/generated"],
  modules: {
    "(root)": { allowed: ["*"] },
    lib: { allowed: ["types", "utils"] },
    hooks: { allowed: ["types", "utils", "lib"] },
    components: { allowed: ["types", "utils", "lib", "hooks"] },
    types: { allowed: [] },
    utils: { allowed: ["types"] },
  },
};

describe("extractImportSpecifiers", () => {
  it("提取单行 / 多行 / export-from / 动态 import / type 五种形态", () => {
    const source = [
      'import { a } from "@/lib/a";',
      'import type { B } from "./b";',
      "import {",
      "  c,",
      "  d,",
      '} from "@/types/c";',
      'export { e } from "@/hooks/e";',
      'export * from "@/utils/f";',
      'const g = () => import("@/lib/g");',
    ].join("\n");
    expect(extractImportSpecifiers(source)).toEqual([
      "@/lib/a",
      "./b",
      "@/types/c",
      "@/hooks/e",
      "@/utils/f",
      "@/lib/g",
    ]);
  });

  it("字符串字面量里的 from 不误报", () => {
    const source = `const notImport = "we should not match from 'x' here";`;
    expect(extractImportSpecifiers(source)).toEqual([]);
  });
});

describe("resolveSpecifier / moduleOf", () => {
  it("alias 解析到模块", () => {
    expect(resolveSpecifier("@/lib/ipc", "hooks/a.ts", policy).module).toBe("lib");
  });

  it("相对路径解析（跨目录上跳到顶层）", () => {
    expect(resolveSpecifier("../../config/x", "utils/sub/a.ts", policy).module).toBe("config");
  });

  it("相对路径越出 root 视为外部", () => {
    expect(resolveSpecifier("../../scripts/x", "lib/a.ts", policy).kind).toBe("external");
  });

  it("裸包名为外部", () => {
    expect(resolveSpecifier("react", "lib/a.ts", policy).kind).toBe("external");
  });

  it("根散文件模块为 (root)，目录文件取首段", () => {
    expect(moduleOf("App.tsx")).toBe("(root)");
    expect(moduleOf("components/ui/x.tsx")).toBe("components");
  });
});

describe("findViolations", () => {
  const findings = findViolations(
    [
      { relFile: "lib/evil.ts", source: 'import { X } from "@/components/ui/badge";' },
      {
        relFile: "lib/ok.ts",
        source: 'import { T } from "@/types/t"; import { u } from "@/utils/u";',
      },
      { relFile: "lib/same.ts", source: 'import { z } from "@/lib/other";' }, // 同模块
      { relFile: "App.tsx", source: 'import { C } from "@/components/anything";' }, // (root) 全放行
      { relFile: "lib/unknown.ts", source: 'import { q } from "@/somewhere/undeclared";' }, // 目标未声明
      { relFile: "generated/x.ts", source: 'import { X } from "@/components/ui/badge";' }, // 忽略路径
      {
        relFile: "components/normal.tsx",
        source: 'import { h } from "@/hooks/h"; import { l } from "@/lib/l";',
      },
    ],
    policy,
  );

  it("只报 1 条真实违规", () => {
    expect(findings).toHaveLength(1);
  });

  it("违规字段完整", () => {
    expect(findings[0]).toEqual({
      rule: "dependency-direction",
      fromModule: "lib",
      fromFile: "lib/evil.ts",
      toModule: "components",
      specifier: "@/components/ui/badge",
    });
  });
});

describe("baseline 指纹比对", () => {
  const [finding] = findViolations(
    [{ relFile: "lib/evil.ts", source: 'import { X } from "@/components/ui/badge";' }],
    policy,
  );

  it("同一违规指纹稳定，specifier 不同则指纹不同", () => {
    const fp = fingerprint(finding);
    expect(fingerprint({ ...finding })).toBe(fp);
    expect(fingerprint({ ...finding, specifier: "@/components/other" })).not.toBe(fp);
  });

  it("命中 baseline 为存量，空 baseline 全部为新增", () => {
    const { added, existing } = diffAgainstBaseline([finding], [fingerprint(finding)]);
    expect(added).toHaveLength(0);
    expect(existing).toHaveLength(1);
    expect(diffAgainstBaseline([finding], []).added).toHaveLength(1);
  });
});

describe("upstreamClosure（--changed 反向传播）", () => {
  const fileEntries = [
    { relFile: "components/a.tsx", source: 'import { b } from "@/lib/b";' },
    { relFile: "lib/b.ts", source: 'import { c } from "@/lib/c";' },
    { relFile: "lib/c.ts", source: "" },
    { relFile: "lib/unrelated.ts", source: "" },
  ];

  it("改动 c 的闭包含 b 与 a，无关节点不进闭包", () => {
    const closure = upstreamClosure(["lib/c.ts"], buildReverseIndex(fileEntries, policy));
    expect(closure.sort()).toEqual(["components/a.tsx", "lib/b.ts", "lib/c.ts"]);
  });

  it("目录引用（@/lib → lib/index）命中", () => {
    const index = buildReverseIndex(
      [{ relFile: "hooks/h.ts", source: 'import { z } from "@/lib";' }],
      policy,
    );
    expect(index.get("lib")?.has("hooks/h.ts")).toBe(true);
  });
});
