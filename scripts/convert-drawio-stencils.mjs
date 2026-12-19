#!/usr/bin/env node
// drawio 符号库转换：把 drawio 发布包里的 js/stencils.min.js（内置符号库的自解压档案）解码，
// 提取几何轮廓，转成本产品自己的符号包格式（JSON，路径写在单位框里；格式说明见 lib/stencil-pack.mjs）。
//
//   pnpm stencils:convert --input "<drawio 目录>/js/stencils.min.js" --out <输出目录> [--only er,flowchart]
//
// 每个符号集出一个 JSON（`er.json`），转不了的符号连同原因列在报告里。
// 转完建议过一遍引擎自己的校验：cargo run -p edraw-mage -- --check-stencils <输出目录>/<符号集>.json
// 输入、输出路径一律走参数，不写死在代码里。转换结果受 drawio 的 Apache-2.0 许可约束（写在每个包的 source 里）。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import {
  convertStencilSet,
  decodeStencilArchive,
  listStencilSets,
  serializePack,
  slugify,
} from "./lib/stencil-pack.mjs";

/** 命令行参数：`--key value` 与 `--key=value` 都认，没有值的开关记为空串。 */
export function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index++) {
    const [key, inline] = argv[index].split("=");
    if (!key.startsWith("--")) continue;
    if (inline !== undefined) {
      args[key.slice(2)] = inline;
    } else if (argv[index + 1] !== undefined && !argv[index + 1].startsWith("--")) {
      args[key.slice(2)] = argv[++index];
    } else {
      args[key.slice(2)] = "";
    }
  }
  return args;
}

const USAGE =
  "用法：pnpm stencils:convert --input <drawio 的 js/stencils.min.js> --out <输出目录> [--only er,flowchart]";

function main(argv) {
  const args = parseArgs(argv);
  if (!args.input || !args.out) {
    console.error(USAGE);
    return 2;
  }
  const sets = listStencilSets(readFileSync(args.input, "utf8"));
  if (sets.size === 0) {
    console.error("输入文件里没有符号集：要的是 drawio 发布包里的 js/stencils.min.js");
    return 1;
  }
  const only = new Set(
    (args.only ?? "")
      .split(",")
      .map((name) => name.trim())
      .filter(Boolean),
  );

  let setCount = 0;
  let stencilCount = 0;
  let skippedCount = 0;
  for (const [name, archive] of sets) {
    const key = name.replaceAll("\\", "/");
    if (only.size > 0 && !only.has(key) && !only.has(key.replace(/\.xml$/, ""))) continue;
    const id = slugify(key.replace(/\.xml$/, ""));
    const { pack, skipped } = convertStencilSet(decodeStencilArchive(archive), { id, name: key });
    const target = path.join(args.out, `${id}.json`);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, serializePack(pack));
    setCount += 1;
    stencilCount += pack.stencils.length;
    skippedCount += skipped.length;
    console.log(
      `${key}: ${pack.stencils.length} 个符号 → ${target}` +
        (skipped.length > 0 ? `，跳过 ${skipped.length}` : ""),
    );
    for (const item of skipped) console.log(`  - 跳过「${item.name}」：${item.reason}`);
  }
  console.log(`共 ${setCount} 个符号集、${stencilCount} 个符号${skippedCount ? `，跳过 ${skippedCount}` : ""}。`);
  return 0;
}

// 作为脚本直接运行时才执行；被测试 import 时不跑命令行。
if (import.meta.url === `file://${process.argv[1]}`) {
  process.exitCode = main(process.argv.slice(2));
}
