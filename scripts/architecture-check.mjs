#!/usr/bin/env node
// 架构依赖门禁 CLI（ZCode architecture-check 移植简化版）。
//
//   node scripts/architecture-check.mjs                 # check：全量，只对 baseline 外新增违规红
//   node scripts/architecture-check.mjs --changed       # 增量：git 变更文件 + 上游闭包
//   node scripts/architecture-check.mjs report          # 文本报告（含存量清单）
//   node scripts/architecture-check.mjs baseline:update # 全量重算并冻结存量指纹
//
// 规则与白名单见 architecture-policy.json；逻辑核心见 scripts/lib/architecture-rules.mjs。

import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { relative, join, extname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  buildReverseIndex,
  diffAgainstBaseline,
  findViolations,
  fingerprint,
  isIgnored,
  upstreamClosure,
} from "./lib/architecture-rules.mjs";

const ROOT_DIR = fileURLToPath(new URL("..", import.meta.url));
const policyPath = join(ROOT_DIR, "architecture-policy.json");
const baselinePath = join(ROOT_DIR, ".architecture-baseline.json");
const SRC = "src";
const CODE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts"]);

function loadPolicy() {
  return JSON.parse(readFileSync(policyPath, "utf8"));
}

function loadBaseline() {
  try {
    return JSON.parse(readFileSync(baselinePath, "utf8"));
  } catch {
    return { version: 1, fingerprints: [] };
  }
}

function walkSrc(policy) {
  const entries = [];
  const visit = (absDir) => {
    for (const name of readdirSync(absDir)) {
      const abs = join(absDir, name);
      const rel = relative(join(ROOT_DIR, SRC), abs).split("\\").join("/");
      if (statSync(abs).isDirectory()) {
        visit(abs);
      } else if (CODE_EXTS.has(extname(name)) && !isIgnored(rel, policy)) {
        entries.push({ relFile: rel, source: readFileSync(abs, "utf8") });
      }
    }
  };
  visit(join(ROOT_DIR, SRC));
  return entries;
}

function gitOutput(args) {
  try {
    return execFileSync("git", args, { cwd: ROOT_DIR, encoding: "utf8" });
  } catch {
    return "";
  }
}

/** git 变更（含 untracked）中位于 src/ 下的文件（相对 src 根） */
function changedSrcFiles() {
  const tracked = gitOutput(["diff", "HEAD", "--name-only", "--diff-filter=ACMR"]);
  const untracked = gitOutput(["ls-files", "--others", "--exclude-standard"]);
  return [...new Set(`${tracked}\n${untracked}`.split("\n"))]
    .map((p) => p.trim())
    .filter((p) => p.startsWith(SRC + "/") && CODE_EXTS.has(extname(p)))
    .map((p) => p.slice(SRC.length + 1));
}

function main() {
  const args = process.argv.slice(2);
  const mode = args[0] === "report" || args[0] === "baseline:update" ? args[0] : "check";
  const changedOnly = args.includes("--changed");

  const policy = loadPolicy();
  const baseline = loadBaseline();
  const allEntries = walkSrc(policy);
  // policy/baseline 自身有变更时增量结果不可信，退化为全量
  const policyChanged = gitChangedTouches(["architecture-policy.json", ".architecture-baseline.json"]);

  // --changed 但 policy/baseline 本身变更（或无变更文件）→ 退化为全量
  let entries = allEntries;
  let scopeLabel = "全量";
  if (changedOnly && !policyChanged) {
    const changed = changedSrcFiles();
    if (changed.length > 0) {
      const reverseIndex = buildReverseIndex(allEntries, policy);
      const closure = new Set(upstreamClosure(changed, reverseIndex));
      entries = allEntries.filter((e) => closure.has(e.relFile));
      scopeLabel = `增量（${changed.length} 个变更文件的依赖闭包，检查 ${entries.length} 个文件）`;
    }
  }

  const findings = findViolations(entries, policy);
  const { added, existing } = diffAgainstBaseline(findings, baseline.fingerprints ?? []);

  if (mode === "baseline:update") {
    const fingerprints = findViolations(allEntries, policy).map(fingerprint);
    writeFileSync(
      baselinePath,
      JSON.stringify({ version: 1, generatedAt: new Date().toISOString(), fingerprints }, null, 2) + "\n",
      "utf8",
    );
    console.log(`[architecture] baseline 已更新：冻结 ${fingerprints.length} 条存量违规 -> ${baselinePath}`);
    process.exit(0);
  }

  if (mode === "report") {
    console.log(`[architecture] 报告（检查 ${entries.length} 个文件，${scopeLabel}）`);
    console.log(`新增违规 ${added.length}，存量豁免 ${existing.length}`);
    for (const f of [...added, ...existing]) {
      const tag = added.includes(f) ? "新增" : "存量";
      console.log(`  [${tag}] ${f.fromModule} -> ${f.toModule}  ${f.fromFile}  ${f.specifier}`);
    }
    process.exit(added.length > 0 ? 1 : 0);
  }

  // check
  console.log(
    `[architecture] ${scopeLabel}${changedOnly && policyChanged ? "（policy/baseline 有变更，增量退化全量）" : ""}：新增违规 ${added.length}，存量豁免 ${existing.length}（阈值见 .architecture-baseline.json）`,
  );
  for (const f of added) {
    console.error(`[architecture] 新增违规：${f.fromModule} -> ${f.toModule}  ${f.fromFile}  ${f.specifier}`);
  }
  if (added.length > 0) {
    console.error(
      "[architecture] 修复方向：把反向依赖下沉/上提，或在 architecture-policy.json 显式放宽并说明理由；确属存量搬移请跑 pnpm architecture:baseline:update",
    );
  }
  process.exit(added.length > 0 ? 1 : 0);
}

function gitChangedTouches(paths) {
  const out = gitOutput(["diff", "HEAD", "--name-only"]).concat(
    gitOutput(["ls-files", "--others", "--exclude-standard"]),
  );
  return paths.some((p) => out.split("\n").some((line) => line.trim() === p));
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) main();
