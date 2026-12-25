#!/usr/bin/env node
// 门禁总入口：按顺序执行，任一步失败即以非零码退出。
// 新增门禁时在 STEPS 里加一项，不要把命令散落在 AGENTS.md 以外的地方。
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const isWindows = process.platform === "win32";
const pnpm = "pnpm";

/** [名称, 命令, 参数] */
const STEPS = [
  ["rust fmt", "cargo", ["fmt", "--all", "--check"]],
  ["rust clippy", "cargo", ["clippy", "--workspace", "--all-targets", "--locked", "--", "-D", "warnings"]],
  ["rust test", "cargo", ["test", "--lib", "--locked"]],
  ["typecheck", pnpm, ["typecheck"]],
  ["lint", pnpm, ["lint"]],
  ["unit", pnpm, ["test:unit"]],
  // 二期门禁：模块依赖方向（architecture-policy.json 白名单）与闲置代码 / 依赖（零基线）
  ["architecture", "node", ["scripts/architecture-check.mjs"]],
  ["knip", pnpm, ["knip"]],
];

if (process.env.EM_VERIFY_PERF === "1") {
  STEPS.push(
    ["五种布局各 500 个节点", "cargo", ["test", "--lib", "--release", "--locked", "layout::tests::five_hundred_nodes", "--", "--nocapture"], { EM_LAYOUT_GATE: "1" }],
    ["性能测试前端", pnpm, ["exec", "vite", "build"]],
    ["性能测试引擎", "cargo", ["build", "--release", "--locked"]],
    ["5000 元素场景与吸附手势", "node", ["scripts/smoke/render-performance.mjs"], {
      EM_GRID: "100", EM_ROWS: "50", EM_LARGE: "0", EM_SNAP: "1", EM_NATIVE: "0",
      EM_BASELINE: "0", EM_PERF_GATE: "1", EDRAW_WEBUI_DIST: path.join(root, "dist"),
      EM_BIN: path.join(root, "target/release", isWindows ? "edraw-mage.exe" : "edraw-mage"),
    }],
    ["复杂文档分阶段采样", "node", ["scripts/smoke/complex-documents.mjs"], {
      EDRAW_WEBUI_DIST: path.join(root, "dist"),
      EM_BIN: path.join(root, "target/release", isWindows ? "edraw-mage.exe" : "edraw-mage"),
    }],
  );
}

function run(name, cmd, args, env) {
  process.stdout.write(`\n▶ ${name}\n  ${cmd} ${args.join(" ")}\n`);
  // Windows 的 pnpm.cmd 由 cmd.exe 解析。命令和参数仅取自上方固定列表。
  const res = spawnSync(cmd, args, {
    cwd: root, stdio: "inherit", shell: isWindows && cmd === pnpm,
    env: env ? { ...process.env, ...env } : process.env,
  });
  if (res.error) {
    process.stderr.write(`✗ ${name}：无法启动 ${cmd}（${res.error.message}）\n`);
    return false;
  }
  if (res.status !== 0) {
    process.stderr.write(`✗ ${name}（退出码 ${res.status}）\n`);
    return false;
  }
  return true;
}

/** 绑定新鲜度：cargo test 已顺带执行 export_bindings_*，这里只看生成物是否与提交一致。 */
function checkBindingsFresh() {
  const dir = path.join(root, "src/lib/types/bindings");
  if (!existsSync(dir)) return true;
  process.stdout.write("\n▶ bindings 新鲜度\n");
  const res = spawnSync("git", ["status", "--porcelain", "--", "src/lib/types/bindings"], {
    cwd: root,
    encoding: "utf8",
  });
  const out = (res.stdout ?? "").trim();
  if (res.status !== 0 || out) {
    process.stderr.write(
      "✗ src/lib/types/bindings 与 Rust 定义不同步或有未提交的生成物；请运行 pnpm bindings:gen 并提交结果\n" + out + "\n",
    );
    return false;
  }
  return true;
}

/** Rust 源码里声明了 ts-rs 导出的类型名，来自 #[ts(export, export_to = ".../bindings/<Name>.ts")]。 */
function expectedBindings() {
  const names = new Set();
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith(".rs")) {
        for (const m of readFileSync(full, "utf8").matchAll(/export_to\s*=\s*"[^"]*\/bindings\/(\w+)\.ts"/g)) {
          names.add(m[1]);
        }
      }
    }
  };
  walk(path.join(root, "src-tauri/src"));
  return names;
}

/** 绑定同步：Rust 里声明导出的类型 ↔ 磁盘上的生成文件必须一一对应。
 *  抓两类 git status 抓不到的问题：导出路径写错导致生成物全缺；类型删了生成物还留着。 */
function checkBindingsSync() {
  process.stdout.write("\n▶ bindings 同步\n");
  const dir = path.join(root, "src/lib/types/bindings");
  const expected = [...expectedBindings()].sort();
  const actual = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith(".ts"))
        .map((f) => f.slice(0, -3))
        .sort()
    : [];
  const missing = expected.filter((n) => !actual.includes(n));
  const stale = actual.filter((n) => !expected.includes(n));
  if (missing.length === 0 && stale.length === 0) {
    process.stdout.write(`  ${actual.length} 个生成文件与 Rust 定义一一对应\n`);
    return true;
  }
  process.stderr.write("✗ src/lib/types/bindings 与 Rust 定义不对应\n");
  if (missing.length) {
    process.stderr.write(
      `  缺少：${missing.join("、")}\n  先跑 pnpm bindings:gen；仍缺说明 export_to 路径不对（应写 ../../src/lib/types/bindings/<Name>.ts）\n`,
    );
  }
  if (stale.length) process.stderr.write(`  多余：${stale.join("、")}\n  对应的 Rust 类型已不存在，删除这些文件\n`);
  return false;
}

const failed = [];
for (const [name, cmd, args, env] of STEPS) {
  if (!run(name, cmd, args, env)) failed.push(name);
}
if (!checkBindingsSync()) failed.push("bindings 同步");
if (!checkBindingsFresh()) failed.push("bindings 新鲜度");

if (failed.length) {
  process.stderr.write(`\nverify 失败：${failed.join("、")}\n`);
  process.exit(1);
}
process.stdout.write("\nverify 通过\n");
