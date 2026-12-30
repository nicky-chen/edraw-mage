/**
 * 发版的纯决策与文本生成：本地 `scripts/release.mjs`（预检、打标签）与 CI 里的 `release publish`
 * 共用，回归测试在 release-plan.test.mjs。这里只做字符串与结构判定，不碰 git 与文件系统。
 *
 * 版本号的唯一真源是 src-tauri/Cargo.toml 的 [package].version：tauri.conf.json 不写 version，
 * Tauri 打包与 app_info 都回退到它。package.json 与 Cargo.lock 里的是镜像，`release bump` 三处一起改。
 */

/** 三处版本号所在的文件；Cargo.lock 里认的包名写在 LOCK_PACKAGE。 */
export const VERSION_FILES = {
  cargoToml: "src-tauri/Cargo.toml",
  packageJson: "package.json",
  cargoLock: "Cargo.lock",
};
export const LOCK_PACKAGE = "edraw-mage";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?$/;

/** "0.2.0" / "0.2.0-rc.1" → { major, minor, patch, prerelease: string[] }；不是 X.Y.Z 返回 null。 */
export function parseVersion(text) {
  if (typeof text !== "string") return null;
  const m = text.trim().match(SEMVER);
  if (!m) return null;
  return {
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    prerelease: m[4] ? m[4].split(".") : [],
  };
}

/** semver 优先级：a 低于 b 返回 -1，相等 0，更高 1（带预发布标识的低于同号正式版）。 */
export function compareVersions(a, b) {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (const key of ["major", "minor", "patch"]) {
    if (pa[key] !== pb[key]) return pa[key] < pb[key] ? -1 : 1;
  }
  const x = pa.prerelease;
  const y = pb.prerelease;
  if (!x.length || !y.length) return x.length === y.length ? 0 : x.length ? -1 : 1;
  for (let i = 0; i < Math.min(x.length, y.length); i++) {
    const xn = /^\d+$/.test(x[i]);
    const yn = /^\d+$/.test(y[i]);
    if (xn && yn && x[i] !== y[i]) return Number(x[i]) < Number(y[i]) ? -1 : 1;
    // 数字段低于字母段；同形再按字典序
    if (xn !== yn) return xn ? -1 : 1;
    if (!xn && x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  }
  return x.length === y.length ? 0 : x.length < y.length ? -1 : 1;
}

// ---------- 从三份文件里读版本号 / 改版本号 ----------

/** `[name]` 段正文的起止下标（到下一个行首 `[` 为止）；找不到返回 null。 */
function tomlSectionRange(source, name) {
  const lines = source.split("\n");
  const start = lines.findIndex((line) => line.trim() === `[${name}]`);
  if (start === -1) return null;
  let end = lines.findIndex((line, i) => i > start && /^\s*\[/.test(line));
  if (end === -1) end = lines.length;
  const offset = (count) => lines.slice(0, count).reduce((n, line) => n + line.length + 1, 0);
  return { start: offset(start + 1), end: offset(end) };
}

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const VERSION_LINE = /^version\s*=\s*"([^"]*)"/m;
const lockEntry = (name) =>
  new RegExp(`^name\\s*=\\s*"${escapeRegExp(name)}"[ \\t]*\\r?\\nversion\\s*=\\s*"([^"]*)"`, "m");

/** 只允许恰好一处命中时替换；零处或多处都抛错，调用方据此保证「不改到一半」。 */
function replaceOnce(source, pattern, replacement, what) {
  const count =
    source.match(new RegExp(pattern.source, pattern.flags.replace(/[gy]/g, "") + "g"))?.length ?? 0;
  if (count !== 1) throw new Error(`${what}：应恰好一处，找到 ${count} 处`);
  return source.replace(pattern, replacement);
}

export function cargoTomlVersion(source) {
  const range = tomlSectionRange(source, "package");
  return range ? (source.slice(range.start, range.end).match(VERSION_LINE)?.[1] ?? null) : null;
}

export function withCargoTomlVersion(source, version) {
  const range = tomlSectionRange(source, "package");
  if (!range) throw new Error("src-tauri/Cargo.toml 找不到 [package] 段");
  const body = replaceOnce(
    source.slice(range.start, range.end),
    VERSION_LINE,
    `version = "${version}"`,
    "src-tauri/Cargo.toml 的 [package].version",
  );
  return source.slice(0, range.start) + body + source.slice(range.end);
}

export function packageJsonVersion(source) {
  try {
    const version = JSON.parse(source).version;
    return typeof version === "string" ? version : null;
  } catch {
    return null;
  }
}

export function withPackageJsonVersion(source, version) {
  const current = packageJsonVersion(source);
  if (!current) throw new Error("package.json 没有 version 字段或不是合法 JSON");
  return replaceOnce(
    source,
    new RegExp(`"version"\\s*:\\s*"${escapeRegExp(current)}"`),
    `"version": "${version}"`,
    "package.json 的 version",
  );
}

export function cargoLockVersion(source, name = LOCK_PACKAGE) {
  return lockEntry(name).exec(source)?.[1] ?? null;
}

export function withCargoLockVersion(source, version, name = LOCK_PACKAGE) {
  return replaceOnce(
    source,
    lockEntry(name),
    () => `name = "${name}"\nversion = "${version}"`,
    `Cargo.lock 里 ${name} 的 version`,
  );
}

/** 三处版本号各自读到什么、哪里不对（不是 X.Y.Z，或互不一致）。 */
export function inspectVersions(sources, name = LOCK_PACKAGE) {
  const versions = {
    [VERSION_FILES.cargoToml]: cargoTomlVersion(sources.cargoToml),
    [VERSION_FILES.packageJson]: packageJsonVersion(sources.packageJson),
    [VERSION_FILES.cargoLock]: cargoLockVersion(sources.cargoLock, name),
  };
  const errors = [];
  for (const [file, version] of Object.entries(versions)) {
    if (!parseVersion(version)) {
      errors.push(`${file} 的版本号不是 X.Y.Z（可带 -预发布）：${version ?? "找不到"}`);
    }
  }
  if (new Set(Object.values(versions)).size > 1) {
    const list = Object.entries(versions)
      .map(([file, version]) => `${file}=${version}`)
      .join("，");
    errors.push(`三处版本号不一致：${list}；用 pnpm release bump <版本> 一起改`);
  }
  return { versions, errors };
}

/** 把三份源码的版本号一起改成 version；任何一处对不上就抛错，调用方在成功后才落盘。 */
export function withVersions(sources, version, name = LOCK_PACKAGE) {
  return {
    cargoToml: withCargoTomlVersion(sources.cargoToml, version),
    packageJson: withPackageJsonVersion(sources.packageJson, version),
    cargoLock: withCargoLockVersion(sources.cargoLock, version, name),
  };
}

// ---------- 标签 ----------

export const TAG_PATTERN = /^v(\d+\.\d+\.\d+(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?)$/;

export function tagName(version) {
  const parsed = parseVersion(version);
  if (!parsed) throw new Error(`不是合法版本号：${version}`);
  const pre = parsed.prerelease.length ? `-${parsed.prerelease.join(".")}` : "";
  return `v${parsed.major}.${parsed.minor}.${parsed.patch}${pre}`;
}

/** "v0.2.0-rc.1" → "0.2.0-rc.1"；不是 vX.Y.Z 标签返回 null。 */
export function tagVersion(tag) {
  return TAG_PATTERN.exec(tag ?? "")?.[1] ?? null;
}

export function isPrerelease(tag) {
  return (parseVersion(tagVersion(tag))?.prerelease.length ?? 0) > 0;
}

export function releaseTitle(tag, productName) {
  return `${productName} ${tag}${isPrerelease(tag) ? "（预发布）" : ""}`;
}

/** 一组 v* 标签里版本最高的那个（不合法的忽略）；没有返回 null。 */
export function latestTag(tags) {
  return tags
    .filter((tag) => tagVersion(tag))
    .reduce(
      (best, tag) => (!best || compareVersions(tagVersion(tag), tagVersion(best)) > 0 ? tag : best),
      null,
    );
}

/** 远端地址 → "owner/repo"（GitHub 的 HTTPS 与 SSH 两种写法）；不是 GitHub 返回 null。 */
export function githubSlug(remote) {
  const text = (remote ?? "").trim();
  const ssh = /^git@github\.com:([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(text);
  const https = /^https?:\/\/github\.com\/([^/]+)\/(.+?)(?:\.git)?\/?$/.exec(text);
  const match = ssh ?? https;
  return match ? `${match[1]}/${match[2]}` : null;
}

/**
 * Actions 的运行是不是「没跑起来」：结论是被取消，且没有任何 job 执行过一步——job 一直排在队列里没被
 * runner 领走，到时限被 GitHub 取消（macOS arm64 runner 容量紧张时会这样）。重跑同一个运行即可，不用重推标签。
 */
export function neverStarted(conclusion, jobs) {
  return conclusion === "cancelled" && !(jobs ?? []).some((job) => (job.steps ?? []).length > 0);
}

// ---------- 发行说明 ----------

const COMMIT_TYPES = [
  "feat",
  "fix",
  "perf",
  "docs",
  "test",
  "chore",
  "refactor",
  "style",
  "build",
  "ci",
  "revert",
];
const COMMIT = new RegExp(`^(${COMMIT_TYPES.join("|")})(?:\\(([^)]*)\\))?(!)?:\\s*(.+)$`, "i");
/** 分组的顺序就是出现在说明里的顺序；feat!/fix! 这类带感叹号的归「破坏性变更」。 */
const SECTIONS = [
  ["breaking", "破坏性变更"],
  ["feat", "新增"],
  ["fix", "修复"],
  ["perf", "性能"],
  ["docs", "文档"],
  ["other", "其他"],
];
/** 提交类型里进自己分组的几种；test / chore / refactor 等其余都归「其他」。 */
const SECTIONED_TYPES = new Set(["feat", "fix", "perf", "docs"]);
/** `release --version` 自己提交的「chore: 发布 vX.Y.Z」不进说明。 */
const RELEASE_COMMIT = /^chore(?:\([^)]*\))?!?:\s*(?:发布|release)\s+v\d/i;

export function classifyCommit(subject) {
  const text = subject.trim();
  const m = COMMIT.exec(text);
  if (!m) return { section: "other", description: text };
  const description = m[4].trim();
  const type = m[1].toLowerCase();
  return {
    section: m[3] ? "breaking" : SECTIONED_TYPES.has(type) ? type : "other",
    description: m[2] ? `${m[2]}：${description}` : description,
  };
}

/**
 * 按提交标题生成分组的发行说明（Markdown）。subjects 是 git log --format=%s 的输出，
 * 顺序不限；超过 max 条只列前 max 条并注明余下的数量。
 */
export function releaseNotes({ previousTag = null, subjects = [], compareUrl = null, max = 300 }) {
  const listed = subjects.map((s) => s.trim()).filter((s) => s && !RELEASE_COMMIT.test(s));
  const groups = new Map(SECTIONS.map(([key]) => [key, []]));
  for (const subject of listed.slice(0, max)) {
    const { section, description } = classifyCommit(subject);
    groups.get(section).push(description);
  }
  const overflow = listed.length - Math.min(listed.length, max);
  const compare = compareUrl ? `（[完整对比](${compareUrl})）` : "";
  const parts = [
    previousTag ? `自 ${previousTag} 以来的变更${compare}。` : `首个发行版本${compare}。`,
  ];
  for (const [key, title] of SECTIONS) {
    const items = groups.get(key);
    if (items.length) parts.push(`### ${title}\n\n${items.map((item) => `- ${item}`).join("\n")}`);
  }
  if (!listed.length) parts.push("这一版没有可归类的提交。");
  if (overflow > 0) parts.push(`另有 ${overflow} 条更早的提交没有列出。`);
  return parts.join("\n\n") + "\n";
}

/** 注释标签的正文：首行「发布 vX.Y.Z」，空一行，接发行说明。 */
export function tagMessage(tag, notes) {
  return `发布 ${tag}\n\n${notes.trim()}\n`;
}

/** 从注释标签的正文取回发行说明（去掉首行的「发布 vX.Y.Z」）。 */
export function notesFromTag(contents, tag) {
  const lines = contents.trim().split("\n");
  if (lines[0]?.trim() === `发布 ${tag}`) lines.shift();
  return lines.join("\n").trim();
}

// ---------- 产物核对与发布命令 ----------

/** SHA256SUMS.txt 的内容：每行「哈希  文件名」，按文件名的码点排序（各平台结果一致；格式与 shasum -c 相同）。 */
export function checksumLines(entries) {
  const sorted = [...entries].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  const lines = sorted.map((entry) => `${entry.sha256}  ${entry.name}`);
  return lines.length ? lines.join("\n") + "\n" : "";
}

/**
 * 每个平台在 dist 里对应的产物目录、安装包后缀与对外叫法，以及应用内更新要用的那一对文件：
 * `bundle` 是更新器下载的包（CI 带 tauri.release.conf.json 构建时由 createUpdaterArtifacts 产出），
 * 它的 `.sig` 侧车写进清单；`key` 是 latest.json 里的平台键。目录名就是各构建 job 上传的 artifact 名。
 */
export const PLATFORMS = {
  "macos-aarch64": {
    artifact: "desktop-macos-aarch64",
    suffix: ".dmg",
    label: "macOS（Apple 芯片）",
    key: "darwin-aarch64",
    arch: "aarch64",
    bundle: ".app.tar.gz",
  },
  "macos-x86_64": {
    artifact: "desktop-macos-x86_64",
    suffix: ".dmg",
    label: "macOS（Intel）",
    key: "darwin-x86_64",
    arch: "x86_64",
    bundle: ".app.tar.gz",
  },
  "windows-x64": {
    artifact: "desktop-windows-x64",
    suffix: "-setup.exe",
    label: "Windows x64",
    key: "windows-x86_64",
    arch: "x64",
    bundle: "-setup.nsis.zip",
  },
};

/** Release 附件名只能 ASCII：GitHub 保存附件名时会剥掉全部非 ASCII 字符（连显式传编码后的
 *  name 参数也一样，实测），中文产品名上去就成了 `-aarch64.app.tar.gz` 这样的残名，更新清单
 *  还指着原名、应用内更新 404。磁盘上的文件随构建器命名（tauri 用中文产品名），发布时统一
 *  改名成这个词干开头的 ASCII 名；Release 标题不受影响，仍是中文产品名。 */
export const ASSET_STEM = "edrawMage";

/** 安装包的对外名：edrawMage_<版本>_<架构><后缀>（macOS 架构 aarch64 / x86_64，Windows x64）。
 *  由版本与架构推导、不看磁盘名——构建器怎么命名都不影响对外的样子。 */
export function installerUploadName(spec, version) {
  return `${ASSET_STEM}_${version}_${spec.arch}${spec.suffix}`;
}

/** 更新包的对外名：macOS 是 edrawMage-<架构>.app.tar.gz（磁盘上两个架构同名，靠这一步区分）；
 *  Windows 新 CLI 里安装程序本身就是更新包（对外名与安装包同一个），旧 CLI 的 `.nsis.zip`
 *  同样换成词干开头。 */
export function bundleUploadName(name, spec, version) {
  if (name.endsWith(spec.bundle)) {
    return spec.bundle === ".app.tar.gz"
      ? `${ASSET_STEM}-${spec.arch}.app.tar.gz`
      : `${ASSET_STEM}_${version}_${spec.arch}-setup.nsis.zip`;
  }
  return installerUploadName(spec, version);
}

/** 在一个产物目录里挑更新包。Windows 现在的 Tauri CLI 直接给安装程序签名，更新包就是 `-setup.exe` 旁边的
 *  `.sig`（旧版 CLI 出的 `-setup.nsis.zip` 也认，有就优先）；macOS 是 `<产品名>.app.tar.gz`，文件名不带版本号。 */
function pickBundle(names, spec, version) {
  const zipped = names.filter(
    (name) =>
      name.endsWith(spec.bundle) && (spec.bundle === ".app.tar.gz" || name.includes(version)),
  );
  if (zipped.length) return zipped;
  // 安装程序本身就是更新包（旁边有 .sig）
  return names.filter(
    (name) => name.endsWith(spec.suffix) && name.includes(version) && names.includes(`${name}.sig`),
  );
}

/**
 * 逐个平台核对产物目录：恰好一个带版本号的安装包，外加一对更新包与 .sig；上传后跨平台不重名。
 * dirs 是「产物目录名 → 目录里的文件名」；缺一个平台就不放行——那个平台的用户这次会拿不到包，
 * 装了旧版的也收不到更新。macOS 的更新包文件名不带版本号，按后缀认。上传一律用 edrawMage
 * 开头的对外 ASCII 名（磁盘名只在本地，见 ASSET_STEM）。
 */
export function collectAssets(dirs, { platforms = Object.keys(PLATFORMS), version }) {
  const files = [];
  const updates = [];
  const errors = [];
  for (const platform of platforms) {
    const spec = PLATFORMS[platform];
    if (!spec) {
      errors.push(`未知平台：${platform}`);
      continue;
    }
    const all = dirs[spec.artifact] ?? [];
    const names = all.filter((name) => name.endsWith(spec.suffix) && name.includes(version));
    if (names.length !== 1) {
      const missing = dirs[spec.artifact] ? "" : "（目录不存在）";
      errors.push(
        `${spec.label}（dist/${spec.artifact}/）：应恰好一个 *${spec.suffix} 且文件名含 ${version} 的安装包，找到 ${names.length} 个${missing}`,
      );
    } else {
      files.push({
        platform,
        dir: spec.artifact,
        name: names[0],
        uploadName: installerUploadName(spec, version),
      });
    }
    const bundles = pickBundle(all, spec, version);
    const bundle = bundles[0];
    if (bundles.length !== 1) {
      errors.push(
        `${spec.label}（dist/${spec.artifact}/）：应恰好一个 *${spec.bundle} 更新包，找到 ${bundles.length} 个——发版构建要带签名私钥（TAURI_SIGNING_PRIVATE_KEY）与 tauri.release.conf.json`,
      );
    } else if (!all.includes(`${bundle}.sig`)) {
      errors.push(`${spec.label}：更新包 ${bundle} 没有 ${bundle}.sig，更新器不认没签名的包`);
    } else {
      const uploadName = bundleUploadName(bundle, spec, version);
      updates.push({
        platform,
        key: spec.key,
        dir: spec.artifact,
        name: bundle,
        sig: `${bundle}.sig`,
        uploadName,
        // 安装程序本身就是更新包（带 .sig 的 -setup.exe）：只上传一次、校验和只记一条
        shared: files.some((file) => file.platform === platform && file.uploadName === uploadName),
      });
    }
  }
  const owner = new Map();
  const claim = (item, what) => {
    if (item.shared) return;
    const name = item.uploadName;
    const other = owner.get(name);
    if (other) {
      errors.push(`${name} 与${PLATFORMS[other.platform].label}的${other.what}重名`);
    } else {
      owner.set(name, { platform: item.platform, what });
    }
  };
  for (const file of files) claim(file, "安装包");
  for (const update of updates) claim(update, "更新包");
  return { files, updates, errors };
}

/** GitHub Release 附件的直链；文件名按段做百分号编码（中文文件名也能下）。 */
export function releaseAssetUrl(repo, tag, name) {
  const encoded = name.split("/").map(encodeURIComponent).join("/");
  return `https://github.com/${repo}/releases/download/${tag}/${encoded}`;
}

/** Tauri 更新器的静态清单：更新器按 `{{target}}` 取 `platforms` 里的下载地址与签名。 */
export function updaterManifest({ version, notes, pubDate, updates }) {
  return {
    version,
    notes,
    pub_date: pubDate,
    platforms: Object.fromEntries(
      updates.map((update) => [update.key, { signature: update.signature, url: update.url }]),
    ),
  };
}

/**
 * 清单文件名：正式版是 latest.json——tauri.conf.json 里的清单地址
 * `releases/latest/download/latest.json` 指向 GitHub 标为「最新」的那个 Release；
 * 预发布版另起名字，不进正式通道（预发布不会被标成「最新」，这里再挡一道）。
 */
export function manifestName(tag) {
  return isPrerelease(tag) ? "latest-rc.json" : "latest.json";
}

/** `gh release create` 的参数表；CI 执行的与 --dry-run 打印的是同一份。 */
export function publishCommand({
  tag,
  title,
  files,
  notesFile,
  draft = false,
  prerelease = false,
  repo = null,
}) {
  const args = [
    "release",
    "create",
    tag,
    ...files,
    "--title",
    title,
    "--notes-file",
    notesFile,
    "--verify-tag",
  ];
  if (draft) args.push("--draft");
  if (prerelease) args.push("--prerelease");
  if (repo) args.push("--repo", repo);
  return args;
}
