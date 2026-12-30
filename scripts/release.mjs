#!/usr/bin/env node
/**
 * release.mjs — 发版入口。本地只做预检、verify、给提交打注释标签并推送；构建与建 Release 由
 * .github/workflows/release.yml 接手（macOS 上再跑一遍 verify 当门禁 → 构建 macOS / Windows → publish）。
 *
 *   pnpm release                     预检 → pnpm verify → 打注释标签 v<版本> 并推送 → 盯着 Actions 跑完
 *   pnpm release --version 0.2.0     先把三处版本号改成 0.2.0 并提交（chore: 发布 v0.2.0），再走上面
 *   pnpm release --notes "…"         发行说明（写进标签注释；不给就按提交记录分组生成）
 *   pnpm release --since v0.1.0      自动生成说明时从这里起算（默认上一个 v* 标签）
 *   pnpm release --dry-run           只打印计划，什么都不改
 *   pnpm release --skip-verify       跳过本地 verify（CI 的门禁照样跑）
 *   pnpm release --no-wait           推完标签就返回，不等 Actions
 *   pnpm release --yes               不再二次确认
 *   pnpm release bump 0.2.0          只改三处版本号，不提交
 *   pnpm release publish --dir dist  CI 用：核对产物 → SHA256SUMS.txt → gh release create
 *                                    （--dry-run 可以在本地对着一个产物目录演练）
 *
 * 版本号唯一真源是 src-tauri/Cargo.toml（见 scripts/lib/release-plan.mjs）。手工 `git tag -a` 再推也能
 * 触发工作流，但说明得自己写；轻量标签没有正文，publish 会按提交记录生成。
 */

import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import readline from "node:readline";
import { pathToFileURL } from "node:url";
import {
  PLATFORMS,
  VERSION_FILES,
  cargoTomlVersion,
  checksumLines,
  collectAssets,
  compareVersions,
  githubSlug,
  inspectVersions,
  isPrerelease,
  latestTag,
  manifestName,
  neverStarted,
  notesFromTag,
  parseVersion,
  publishCommand,
  releaseAssetUrl,
  releaseNotes,
  releaseTitle,
  tagName,
  tagMessage,
  tagVersion,
  updaterManifest,
  withVersions,
} from "./lib/release-plan.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const WORKFLOW = "release.yml";
const BRANCH = "main";
const SUMS_FILE = "SHA256SUMS.txt";
/** 更新包改名后的暂存目录（在 dist 里，随 Release 一起上传）。 */
const STAGE_DIR = "upload";

const log = (...parts) => console.log("[release]", ...parts);
function fail(message) {
  console.error("[release] ✗", message);
  process.exit(1);
}

/** 跑一条命令：默认收输出（trim）并在失败时退出；allowFail 时以 { ok, out, err } 返回而不退出。 */
function run(cmd, args, { allowFail = false, inherit = false } = {}) {
  const res = spawnSync(cmd, args, {
    cwd: ROOT,
    encoding: "utf8",
    stdio: inherit ? "inherit" : ["ignore", "pipe", "pipe"],
  });
  if (res.error) {
    if (allowFail) return { ok: false, out: "", err: res.error.message };
    fail(`无法启动 ${cmd}：${res.error.message}`);
  }
  if (res.status !== 0 && !allowFail) {
    const detail = (res.stderr || res.stdout || "").trim();
    fail(`${cmd} ${args.join(" ")} 失败（退出码 ${res.status}）：${detail}`);
  }
  return allowFail
    ? { ok: res.status === 0, out: (res.stdout ?? "").trim(), err: (res.stderr ?? "").trim() }
    : (res.stdout ?? "").trim();
}
const git = (args, options) => run("git", args, options);
const read = (file) => readFileSync(path.join(ROOT, file), "utf8");
const sources = () => ({
  cargoToml: read(VERSION_FILES.cargoToml),
  packageJson: read(VERSION_FILES.packageJson),
  cargoLock: read(VERSION_FILES.cargoLock),
});
/**
 * 列出一个 artifact 目录里的文件：文件名列表 + 「文件名 → 相对路径」。actions/upload-artifact 以几条路径的
 * 公共祖先为根，下载下来的产物可能套着 dmg/、macos/、nsis/ 子目录——核对与上传只认文件名，读盘按相对路径。
 * 目录不存在当成空的（collectAssets 会报「目录不存在」）。
 */
const listArtifact = (dir) => {
  const names = [];
  const where = {};
  const walk = (rel) => {
    for (const entry of readdirSync(rel ? path.join(dir, rel) : dir, { withFileTypes: true })) {
      const child = rel ? path.join(rel, entry.name) : entry.name;
      if (entry.isDirectory()) walk(child);
      else {
        names.push(entry.name);
        where[entry.name] = child;
      }
    }
  };
  try {
    walk("");
  } catch {
    return { names: [], where: {} };
  }
  return { names, where };
};
const ask = (question) =>
  new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim());
    });
  });

/** 命令行 → { command, positional, …开关 }。不认识的参数抛错，由 main 统一报出来。 */
export function parseArgs(argv) {
  const flags = {
    notes: null,
    since: null,
    version: null,
    tag: null,
    dir: null,
    platforms: null,
    draft: false,
    dryRun: false,
    skipVerify: false,
    noWait: false,
    yes: false,
  };
  const values = {
    "--notes": "notes",
    "--since": "since",
    "--version": "version",
    "--tag": "tag",
    "--dir": "dir",
    "--platforms": "platforms",
  };
  const switches = {
    "--dry-run": "dryRun",
    "--skip-verify": "skipVerify",
    "--no-wait": "noWait",
    "--yes": "yes",
    "--draft": "draft",
  };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (values[arg]) {
      const value = argv[++i];
      if (value === undefined || value.startsWith("--")) throw new Error(`${arg} 后面要跟一个值`);
      flags[values[arg]] = value;
    } else if (switches[arg]) {
      // 开关后面跟 true / false 就按它来：CI 里写的是 --draft "${{ inputs.draft }}"，标签推送时它是空串
      // （只按开关算会把正式发版静默建成草稿），空串算 false
      const next = argv[i + 1];
      if (next !== undefined && /^(true|false)?$/.test(next)) {
        flags[switches[arg]] = next === "true";
        i++;
      } else {
        flags[switches[arg]] = true;
      }
    } else if (arg.startsWith("--")) {
      throw new Error(`未知参数：${arg}`);
    } else {
      positional.push(arg);
    }
  }
  const command = ["bump", "publish"].includes(positional[0]) ? positional.shift() : "tag";
  return { command, positional, ...flags };
}

/** 等 Actions 的 release.yml 出现这个标签的运行，盯着它跑完，再报 Release 的地址。 */
async function watchRun(tag, slug) {
  const gh = (args, options) =>
    run("gh", args[0] === "--version" || !slug ? args : [...args, "--repo", slug], options);
  if (!gh(["--version"], { allowFail: true }).ok)
    return log("没装 gh 命令，进度自己看上面的地址。");
  log(`等 Actions 的 ${WORKFLOW} 跑起来…`);
  for (let attempt = 0; attempt < 18; attempt++) {
    const listed = gh(
      ["run", "list", "--workflow", WORKFLOW, "--limit", "20", "--json", "databaseId,headBranch"],
      {
        allowFail: true,
      },
    );
    const runId = listed.ok
      ? JSON.parse(listed.out).find((item) => item.headBranch === tag)?.databaseId
      : undefined;
    if (runId) {
      const watched = gh(["run", "watch", String(runId), "--exit-status", "--interval", "30"], {
        allowFail: true,
        inherit: true,
      });
      if (!watched.ok) {
        // 排队超时被取消、一步都没执行：是 GitHub 的 runner 容量问题，说清楚怎么办（重跑即可，别重推标签）
        const view = gh(["run", "view", String(runId), "--json", "conclusion,jobs"], {
          allowFail: true,
        });
        const info = view.ok ? JSON.parse(view.out) : null;
        if (info && neverStarted(info.conclusion, info.jobs))
          return fail(
            [
              "Actions 没跑起来：job 一直排队没被 runner 领走，到时限被 GitHub 取消，一步都没执行",
              "（macOS runner 容量紧张时会这样，状态页也不会报故障）。",
              `过一阵重跑同一个运行就行，不用重推标签：gh run rerun ${runId}`,
            ].join("\n"),
          );
        return fail(`Actions 没跑完或失败了：https://github.com/${slug}/actions/runs/${runId}`);
      }
      const release = gh(["release", "view", tag, "--json", "url", "-q", ".url"], {
        allowFail: true,
      });
      return log(
        `✅ ${release.ok ? release.out : `Release 已建：https://github.com/${slug}/releases/tag/${tag}`}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 10000));
  }
  log(
    `三分钟内没等到运行记录，进度自己看：https://github.com/${slug}/actions/workflows/${WORKFLOW}`,
  );
}

/** 默认命令：预检 → verify → 打注释标签并推送 → 等 Actions 建 Release。 */
async function tagRelease(args) {
  // 1. 仓库：在 main 上、没有未提交的改动和冲突，origin 是 GitHub 仓库
  const branch = git(["symbolic-ref", "--short", "-q", "HEAD"], { allowFail: true });
  const remote = git(["remote", "get-url", "origin"], { allowFail: true });
  const slug = githubSlug(remote.out);
  const errors = [];
  if (!branch.ok) errors.push("当前不在任何分支上（游离 HEAD），发版要在 main 上");
  else if (branch.out !== BRANCH)
    errors.push(`当前分支是 ${branch.out}，发版只从 ${BRANCH} 打标签`);
  const dirty = git(["status", "--porcelain", "--untracked-files=no"]);
  if (dirty) errors.push(`有未提交的改动，先提交或收起来：\n${dirty}`);
  if (git(["ls-files", "-u"])) errors.push("有没解决的合并冲突");
  if (!remote.ok) errors.push("没有 origin 远端，标签没处推");
  else if (!slug) errors.push(`origin（${remote.out}）不是 GitHub 仓库，工作流不会被触发`);
  const head = git(["rev-parse", "HEAD"]);

  // 2. 版本号：不给 --version 时三处必须一致；给了就只要求合法、且比现在的新
  const target = args.version ?? cargoTomlVersion(read(VERSION_FILES.cargoToml));
  const { versions, errors: versionErrors } = inspectVersions(sources());
  const current = versions[VERSION_FILES.cargoToml];
  if (!parseVersion(target)) errors.push(`版本号不是 X.Y.Z（可带 -预发布）：${target ?? "找不到"}`);
  if (args.version) {
    if (
      parseVersion(args.version) &&
      parseVersion(current) &&
      compareVersions(args.version, current) <= 0
    ) {
      errors.push(`${args.version} 不比当前版本 ${current} 新`);
    }
  } else {
    errors.push(...versionErrors);
  }
  const tag = parseVersion(target) ? tagName(target) : null;

  // 3. 标签：本地没有、不比已有的低；本地 main 与远端一致、远端没有同名标签
  const localTags = tag
    ? git(["tag", "--list", "v*", "--merged", "HEAD"]).split("\n").filter(Boolean)
    : [];
  const previous = latestTag(localTags.filter((name) => name !== tag));
  if (tag && localTags.includes(tag)) errors.push(`标签 ${tag} 本地已经存在`);
  if (tag && previous && compareVersions(tagVersion(tag), tagVersion(previous)) <= 0) {
    errors.push(`${tag} 不比已有标签 ${previous} 新：发过的版本不重发，往上升版本号`);
  }
  if (tag && remote.ok) {
    const ls = git(["ls-remote", "origin", `refs/heads/${BRANCH}`, `refs/tags/${tag}`], {
      allowFail: true,
    });
    if (!ls.ok) errors.push(`连不上 origin：${ls.err || ls.out}`);
    else {
      const lines = ls.out.split("\n").filter(Boolean);
      const remoteMain = lines
        .find((line) => line.endsWith(`\trefs/heads/${BRANCH}`))
        ?.split("\t")[0];
      if (remoteMain !== head) {
        errors.push(
          `本地 ${BRANCH}（${head.slice(0, 7)}）与 origin/${BRANCH}（${remoteMain?.slice(0, 7) ?? "没有"}）不一致：先 git pull --rebase，再 git push`,
        );
      }
      if (lines.some((line) => line.includes("\trefs/tags/"))) errors.push(`远端已经有标签 ${tag}`);
    }
  }
  if (errors.length) fail(errors.join("\n"));

  // 4. 发行说明：--notes 优先，否则按上一个标签以来的提交记录分组生成
  const since = args.since ?? previous;
  const subjects = git(["log", "--format=%s", "--no-merges", since ? `${since}..HEAD` : "HEAD"])
    .split("\n")
    .filter(Boolean);
  const notes =
    args.notes ||
    releaseNotes({
      previousTag: since,
      subjects,
      compareUrl: since && slug ? `https://github.com/${slug}/compare/${since}...${tag}` : null,
    });

  // 5. 把计划摆出来再动手
  const versionLine = args.version
    ? `${current} → ${args.version}（改 ${Object.values(VERSION_FILES).join("、")}）`
    : `${current}（三处一致）`;
  const steps = [
    args.skipVerify ? "跳过本地 verify（--skip-verify）" : "pnpm verify",
    ...(args.version ? [`提交 chore: 发布 ${tag}`, `推送 origin/${BRANCH}`] : []),
    `git tag -a ${tag}`,
    "推送标签",
    args.noWait ? "不等待（--no-wait）" : `等 Actions 的 ${WORKFLOW} 建好 Release`,
  ];
  console.log(
    [
      "",
      `版本    ${versionLine}`,
      `标签    ${tag}；上一个：${previous ?? "无，首个版本"}；${since ? `${since}..HEAD` : "全部历史"} 共 ${subjects.length} 条提交`,
      `提交    ${head.slice(0, 7)}`,
      `流程    ${steps.join(" → ")}`,
      `地址    https://github.com/${slug}/releases/tag/${tag}`,
      "",
      notes.trim(),
      "",
    ].join("\n"),
  );
  if (args.dryRun) return log("--dry-run：到此为止，什么都没改。");
  if (!args.yes) {
    if (!process.stdin.isTTY) fail("当前不是交互终端；确认计划无误后加 --yes 再跑");
    const answer = await ask(`推标签 ${tag} 会触发构建并发布到 GitHub，继续？[y/N] `);
    if (!/^y(es)?$/i.test(answer)) return log("已取消。");
  }

  // 6. 改版本号 → verify → 提交推送 → 打标签推送
  if (args.version) {
    const next = withVersions(sources(), args.version);
    for (const [key, content] of Object.entries(next)) {
      writeFileSync(path.join(ROOT, VERSION_FILES[key]), content);
    }
    const lock = run("cargo", ["metadata", "--locked", "--no-deps", "--format-version", "1"], {
      allowFail: true,
    });
    if (!lock.ok) {
      if (/ENOENT/.test(lock.err)) log("⚠ 没找到 cargo，跳过 Cargo.lock 校验");
      else {
        fail(
          `三处版本号已改成 ${args.version}，但 cargo metadata --locked 没过（${lock.err.split("\n").at(-1)}）；改回来：git checkout -- ${Object.values(VERSION_FILES).join(" ")}`,
        );
      }
    }
    log(`三处版本号已改成 ${args.version}`);
  }
  if (!args.skipVerify) {
    log("跑 pnpm verify…");
    const verified = run("node", ["scripts/verify.mjs"], { allowFail: true, inherit: true });
    if (!verified.ok) {
      fail(
        args.version
          ? "verify 没过：版本号已改但没提交。修好后提交这三处，再跑 pnpm release（不带 --version）"
          : "verify 没过，什么都没推",
      );
    }
  }
  if (args.version) {
    git(["add", ...Object.values(VERSION_FILES)]);
    git(["commit", "-m", `chore: 发布 ${tag}`]);
    git(["push", "origin", BRANCH]);
  }
  git(["tag", "-a", tag, "-m", tagMessage(tag, notes)]);
  git(["push", "origin", tag]);
  log(`标签 ${tag} 已推送；进度：https://github.com/${slug}/actions/workflows/${WORKFLOW}`);
  if (!args.noWait) await watchRun(tag, slug);
}

/** 只改三处版本号，不提交、不打标签。 */
function bump(args) {
  const [version] = args.positional;
  if (!parseVersion(version)) {
    return fail(`用法：pnpm release bump <X.Y.Z>（可带 -预发布），收到：${version ?? "（空）"}`);
  }
  const { versions, errors } = inspectVersions(sources());
  const current = versions[VERSION_FILES.cargoToml];
  if (parseVersion(current) && compareVersions(version, current) <= 0) {
    return fail(`${version} 不比当前版本 ${current} 新；要往回改就手动改三处`);
  }
  const next = withVersions(sources(), version);
  console.log(
    [
      "",
      `版本    ${current} → ${version}`,
      `文件    ${Object.values(VERSION_FILES).join("、")}`,
      ...(errors.length
        ? ["", "当前三处不一致，这次一并改齐：", ...errors.map((e) => `  ${e}`)]
        : []),
      "",
    ].join("\n"),
  );
  if (args.dryRun) return log("--dry-run：什么都没改。");
  for (const [key, content] of Object.entries(next)) {
    writeFileSync(path.join(ROOT, VERSION_FILES[key]), content);
  }
  log(
    `三处版本号已改成 ${version}；提交后 pnpm release 打标签，或直接 pnpm release --version ${version} 一步到位`,
  );
}

/** CI 的最后一步：核对产物（安装包 + 更新包与 .sig）→ SHA256SUMS.txt 与 latest.json → gh release create。 */
function publish(args) {
  const tag = args.tag ?? process.env.GITHUB_REF_NAME;
  const version = tagVersion(tag);
  if (!version)
    fail(`标签要是 vX.Y.Z（可带 -预发布）：${tag ?? "没给 --tag，也没有 GITHUB_REF_NAME"}`);
  const dir = path.resolve(ROOT, args.dir ?? "dist");
  const { versions } = inspectVersions(sources());
  if (versions[VERSION_FILES.cargoToml] !== version) {
    fail(`标签 ${tag} 与 src-tauri/Cargo.toml 的版本 ${versions[VERSION_FILES.cargoToml]} 对不上`);
  }

  // 1. 产物：每个平台恰好一个带版本号的安装包，外加一对更新包与 .sig；少一个就不建 Release
  const platforms = (args.platforms ?? Object.keys(PLATFORMS).join(",")).split(",").filter(Boolean);
  const dirs = {};
  const where = {};
  for (const platform of platforms) {
    const artifact = PLATFORMS[platform]?.artifact;
    if (!artifact) continue;
    const listed = listArtifact(path.join(dir, artifact));
    const repeated = listed.names.filter((name, index) => listed.names.indexOf(name) !== index);
    if (repeated.length)
      fail(
        `dist/${artifact}/ 里有重名文件（${[...new Set(repeated)].join("、")}），上传后分不清是哪个`,
      );
    dirs[artifact] = listed.names;
    where[artifact] = listed.where;
  }
  // 产物在目录里的实际路径（可能套着子目录）
  const locate = (name, artifact) => path.join(dir, artifact, where[artifact]?.[name] ?? name);
  const { files, updates, errors } = collectAssets(dirs, { platforms, version });
  if (errors.length)
    fail(
      `${errors.join("\n")}\n产物不齐，不建 Release（缺平台 = 那个平台的用户拿不到包，装了旧版的也收不到更新）。`,
    );

  // 2. 上传清单：附件一律用 edrawMage 开头的对外 ASCII 名（GitHub 会剥附件名里的非 ASCII，
  //    磁盘上的中文名传上去就成残名，清单跟着指空）；与磁盘名不同的拷进暂存目录改名，
  //    .sig 的内容写进 latest.json（更新器只认清单里的签名，.sig 文件本身不用上传）
  const slug =
    process.env.GITHUB_REPOSITORY ||
    githubSlug(git(["remote", "get-url", "origin"], { allowFail: true }).out);
  const sha256 = (file) => createHash("sha256").update(readFileSync(file)).digest("hex");
  const uploads = files.map((file) => {
    const real = locate(file.name, file.dir);
    return {
      name: file.name,
      from: real,
      to: file.uploadName === file.name ? real : path.join(dir, STAGE_DIR, file.uploadName),
    };
  });
  const entries = files.map((file) => ({
    name: file.uploadName,
    sha256: sha256(locate(file.name, file.dir)),
  }));
  const manifestUpdates = [];
  for (const update of updates) {
    const signature = readFileSync(locate(update.sig, update.dir), "utf8").trim();
    if (!signature) fail(`${update.name} 的签名文件是空的`);
    const from = locate(update.name, update.dir);
    // 安装程序本身就是更新包时，它已经按安装包上传过、校验和也记过
    if (!update.shared) {
      uploads.push({
        name: update.uploadName,
        from,
        // 对外名与磁盘名一致的（新 CLI 的安装程序兼更新包）就地上传，其余拷进暂存目录改名
        to: update.uploadName === update.name ? from : path.join(dir, STAGE_DIR, update.uploadName),
      });
      entries.push({ name: update.uploadName, sha256: sha256(from) });
    }
    manifestUpdates.push({
      key: update.key,
      signature,
      url: releaseAssetUrl(slug, tag, update.uploadName),
    });
  }
  const sums = checksumLines(entries);

  // 3. 发行说明：注释标签的正文；轻量标签没有正文，按提交记录生成
  let notes = notesFromTag(git(["tag", "-l", "--format=%(contents)", `refs/tags/${tag}`]), tag);
  if (!notes) {
    const end = git(["rev-parse", "-q", "--verify", `${tag}^{commit}`], { allowFail: true }).ok
      ? tag
      : "HEAD";
    const previous =
      git(["describe", "--tags", "--abbrev=0", "--match", "v[0-9]*", `${end}^`], {
        allowFail: true,
      }).out || null;
    const subjects = git([
      "log",
      "--format=%s",
      "--no-merges",
      previous ? `${previous}..${end}` : end,
    ])
      .split("\n")
      .filter(Boolean);
    notes = releaseNotes({
      previousTag: previous,
      subjects,
      compareUrl:
        previous && slug ? `https://github.com/${slug}/compare/${previous}...${tag}` : null,
    });
  }
  const notesFile = path.join(tmpdir(), "edraw-release-notes.md");
  const title = releaseTitle(tag, JSON.parse(read("src-tauri/tauri.conf.json")).productName);
  const manifest = updaterManifest({
    version,
    notes: notes.trim(),
    pubDate: new Date().toISOString(),
    updates: manifestUpdates,
  });
  const manifestFile = path.join(dir, manifestName(tag));
  const command = publishCommand({
    tag,
    title,
    files: [uploads.map((item) => item.to), path.join(dir, SUMS_FILE), manifestFile].flat(),
    notesFile,
    draft: args.draft,
    prerelease: isPrerelease(tag),
    repo: slug,
  });
  const shown = command.map((part) => (/\s/.test(part) ? JSON.stringify(part) : part)).join(" ");
  const renamed = uploads
    .filter((item) => item.from !== item.to)
    .map((item) => `  ${path.relative(dir, item.from)} → ${path.relative(dir, item.to)}`);
  console.log(
    [
      "",
      `标题    ${title}${args.draft ? "（草稿）" : ""}`,
      `说明    ${notesFile}`,
      "",
      notes.trim(),
      "",
      `${SUMS_FILE}`,
      sums.trimEnd(),
      "",
      `${manifestName(tag)}（应用内更新清单）`,
      JSON.stringify(manifest, null, 2),
      ...(renamed.length ? ["", "改名上传（磁盘名 → 对外 ASCII 名）：", ...renamed] : []),
      "",
      `$ gh ${shown}`,
      "",
    ].join("\n"),
  );
  if (args.dryRun) return log("--dry-run：没有写文件，也没有调 gh。");
  if (!process.env.GH_TOKEN && !process.env.GITHUB_TOKEN) {
    fail("没有 GH_TOKEN：CI 里用 github.token，本地演练加 --dry-run");
  }
  const staged = uploads.filter((item) => item.from !== item.to);
  if (staged.length) mkdirSync(path.dirname(staged[0].to), { recursive: true });
  for (const item of uploads) {
    if (item.from !== item.to) copyFileSync(item.from, item.to);
  }
  writeFileSync(path.join(dir, SUMS_FILE), sums);
  writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
  writeFileSync(notesFile, notes);
  run("gh", command, { inherit: true });
  log(
    `✅ ${tag} ${args.draft ? "已建成草稿" : "已发布"}：https://github.com/${slug}/releases/tag/${tag}`,
  );
  log(`更新清单：${releaseAssetUrl(slug, tag, manifestName(tag))}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.command === "bump") return bump(args);
  if (args.command === "publish") return publish(args);
  return tagRelease(args);
}

// 直接 `node scripts/release.mjs` 才执行；被测试 import 时不跑。
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => fail(error.message));
}
