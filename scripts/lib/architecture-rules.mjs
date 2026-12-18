// 架构依赖门禁的纯逻辑核心（零依赖）：import 提取、specifier 解析、违规判定、
// baseline 指纹比对、--changed 的上游闭包。CLI 包装见 scripts/architecture-check.mjs，
// 判定矩阵测试见 scripts/lib/architecture-rules.test.mjs。
//
// 保守原则：宁可漏报不可误报——正则近似提取 import（漏掉的只是少查一条），
// 模块归属按路径第一段判定，未在 policy 声明的目标模块不报。

import { createHash } from "node:crypto";
import path from "node:path";

/** 提取源码中的 import specifier（近似正则：单行 import / 多行收尾 / export-from / 动态 import） */
export function extractImportSpecifiers(source) {
  const specs = new Set();
  const patterns = [
    /^\s*import\s+[^'"]*?from\s*["']([^"']+)["']/gm,
    /^\s*\}\s*from\s*["']([^"']+)["']/gm,
    /^\s*export\s+[^'"]*?from\s*["']([^"']+)["']/gm,
    /\bimport\(\s*["']([^"']+)["']/g,
  ];
  for (const re of patterns) {
    for (const m of source.matchAll(re)) {
      specs.add(m[1]);
    }
  }
  return [...specs];
}

/**
 * 解析 specifier 归属。
 * @returns {{ kind: "external" } | { kind: "internal", module: string, relPath: string }}
 *   alias（@/x）与相对路径（./ ../）解析为内部模块；其余（react、node:fs 等）为外部依赖。
 */
export function resolveSpecifier(spec, fromRelFile, policy) {
  const root = policy.root;
  let rel;
  if (spec.startsWith("@/")) {
    rel = spec.slice(2);
  } else if (spec.startsWith(".")) {
    rel = path
      .relative(root, path.resolve(root, path.dirname(fromRelFile), spec))
      .split(path.sep)
      .join("/");
    // 相对路径逃出 root（如 ../../scripts）视为外部
    if (rel.startsWith("../") || path.isAbsolute(rel)) {
      return { kind: "external" };
    }
  } else {
    return { kind: "external" };
  }
  const module = rel.split("/")[0] || "(root)";
  return { kind: "internal", module, relPath: rel };
}

/** 文件（相对 root 路径）所属顶层模块；根下散文件为 "(root)" */
export function moduleOf(relFile) {
  const first = relFile.split("/")[0];
  return first.includes(".") ? "(root)" : first;
}

/** 是否命中 policy 忽略路径（前缀匹配） */
export function isIgnored(relFile, policy) {
  return (policy.ignoredPaths ?? []).some((p) => relFile === p || relFile.startsWith(p + "/"));
}

/**
 * 对文件集合做违规判定。
 * @param {Array<{relFile: string, source: string}>} fileEntries
 * @returns {Array<{rule: string, fromModule: string, fromFile: string, toModule: string, specifier: string}>}
 */
export function findViolations(fileEntries, policy) {
  const findings = [];
  const modules = policy.modules;
  for (const { relFile, source } of fileEntries) {
    if (isIgnored(relFile, policy)) continue;
    const fromModule = moduleOf(relFile);
    const def = modules[fromModule];
    if (!def) continue; // 未声明模块不检查（保守）
    const allowed = def.allowed ?? [];
    if (allowed.includes("*")) continue;
    for (const spec of extractImportSpecifiers(source)) {
      const resolved = resolveSpecifier(spec, relFile, policy);
      if (resolved.kind !== "internal") continue;
      const toModule = resolved.module;
      if (toModule === fromModule) continue; // 模块内部互引天然合法
      if (!(toModule in modules)) continue; // 目标模块未声明不检查（保守）
      if (allowed.includes(toModule)) continue;
      findings.push({
        rule: "dependency-direction",
        fromModule,
        fromFile: relFile,
        toModule,
        specifier: spec,
      });
    }
  }
  return findings.toSorted((a, b) => a.fromFile.localeCompare(b.fromFile) || a.specifier.localeCompare(b.specifier));
}

/** 违规指纹（sha256 前 16 位）：rule + from + to 唯一定位一条存量 */
export function fingerprint(finding) {
  const raw = `${finding.rule}|${finding.fromFile}|${finding.toModule}|${finding.specifier}`;
  return createHash("sha256").update(raw).digest("hex").slice(0, 16);
}

/** findings 与 baseline 比对：added = 新增违规（红灯），existing = 冻结存量 */
export function diffAgainstBaseline(findings, baselineFingerprints) {
  const set = new Set(baselineFingerprints);
  const added = [];
  const existing = [];
  for (const f of findings) {
    (set.has(fingerprint(f)) ? existing : added).push(f);
  }
  return { added, existing };
}

/**
 * --changed 的上游闭包：变更文件 + 递归 import 它们的文件。
 * 反向索引 key 为"去扩展名的规范引用路径"；目录引用（@/lib → lib/index）自然命中。
 * @param {string[]} changedRelFiles 变更文件（相对 root）
 * @param {Map<string, Set<string>>} reverseIndex spec规范化路径 → 引用方文件集合
 */
export function upstreamClosure(changedRelFiles, reverseIndex) {
  const seen = new Set(changedRelFiles);
  const queue = [...changedRelFiles];
  while (queue.length > 0) {
    const file = queue.pop();
    const key = stripExtension(file);
    for (const importer of reverseIndex.get(key) ?? []) {
      if (!seen.has(importer)) {
        seen.add(importer);
        queue.push(importer);
      }
    }
  }
  return [...seen];
}

/** 构建反向索引：每个文件的内部 import（去扩展名、目录引用保持目录形态）→ 引用方 */
export function buildReverseIndex(fileEntries, policy) {
  const index = new Map();
  for (const { relFile, source } of fileEntries) {
    for (const spec of extractImportSpecifiers(source)) {
      const resolved = resolveSpecifier(spec, relFile, policy);
      if (resolved.kind !== "internal") continue;
      const key = stripExtension(resolved.relPath);
      if (!index.has(key)) index.set(key, new Set());
      index.get(key).add(relFile);
    }
  }
  return index;
}

function stripExtension(p) {
  return p.replace(/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/u, "");
}
