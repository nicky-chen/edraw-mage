#!/usr/bin/env node
// 从已构建的 .app 创建带品牌背景和 Finder 窗口布局的 DMG。
//
// 用法：
//   pnpm build:dmg                          # 默认：host 架构（target/release/bundle/）
//   node scripts/create-dmg.mjs --target aarch64-apple-darwin   # 指定 target（双架构发版）
//
// 前置：先跑 `pnpm tauri build [--target <triple>]` 产出 .app（bundle.targets 只有 app，Tauri 自己不出 DMG：
// 它的 DMG 排版靠 AppleScript，CI 上只能得到没有背景与图标定位的普通镜像）。
// 依赖：sharp（devDep，渲 SVG 背景）、ds-store / bplist-creator / macos-alias（devDep，写 Finder 布局）。
//
// 流程：
//   1. sharp 渲 SVG → @2x PNG 背景（Retina 屏 1px = 1 物理像素）
//   2. 拼 staging（.app + .background/ + Applications 符号链接）
//   3. hdiutil create -srcfolder → UDRW → remount 获得读写
//   4. 挂载点写 .DS_Store（bwsp / icvp / Iloc，alias 用挂载点路径）→ detach → UDZO

import { execSync } from "node:child_process";
import { createRequire } from "node:module";
import {
  existsSync,
  readdirSync,
  statSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { ASSET_STEM } from "./lib/release-plan.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const TAURI_ROOT = join(ROOT, "src-tauri");
const BG_SVG = join(TAURI_ROOT, "resources", "dmg", "background.svg");
/** DMG 卷名必须用英文：macos-alias 对中文卷名创建的 alias 在 Finder 里不解析。 */
const DEFAULT_VOLNAME = "EdrawMage";

// ── ds-store / bplist / alias 依赖 ─────────────────
const Entry = (await import("ds-store/lib/entry.js")).default;
const DSStore = (await import("ds-store/lib/ds-store.js")).default;
const bplistCreator = (await import("bplist-creator/bplistCreator.js")).default;
// macos-alias 的原生模块（volume.node）没有安装脚本，pnpm 不会替它编译（CI 的 runner 每次都是新机器）：
// 缺了就在它的包目录里 node-gyp rebuild 一次——要 Xcode 命令行工具与 Python 3，macOS runner 上都有
const aliasRequire = createRequire(import.meta.url);
const aliasPackage = dirname(aliasRequire.resolve("macos-alias/package.json"));
if (!existsSync(join(aliasPackage, "build", "Release", "volume.node"))) {
  console.log(`[build:dmg] 编译 macos-alias 的原生模块…`);
  execSync("npx --yes node-gyp rebuild", { cwd: aliasPackage, stdio: "ignore" });
}
const aliasNs = (await import("macos-alias")).default;
const aliasCreate = typeof aliasNs === "function" ? aliasNs : aliasNs.create;

// ── 解析 --target 参数 ──────────────────────────────
const args = process.argv.slice(2);
let targetTriple = null;
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--target" && args[i + 1]) {
    targetTriple = args[i + 1];
    break;
  }
}

// ── 确定 bundle 目录 + 架构后缀（Cargo workspace 在仓库根，target/ 也在根下）──
const targetDir = targetTriple
  ? join(ROOT, `target/${targetTriple}/release/bundle`)
  : join(ROOT, "target/release/bundle");

const MACOS_DIR = join(targetDir, "macos");
const DMG_DIR = join(targetDir, "dmg");

const archSuffix = targetTriple
  ? targetTriple.split("-")[0]
  : execSync("uname -m", { encoding: "utf-8" }).trim();

// ── 找 .app ────────────────────────────────────────
if (!existsSync(MACOS_DIR)) {
  console.error(`[build:dmg] 找不到 .app 目录: ${MACOS_DIR}`);
  console.error(
    targetTriple
      ? `先跑 \`pnpm tauri build --target ${targetTriple}\` 构建应用。`
      : `先跑 \`pnpm tauri build\` 构建应用。`,
  );
  process.exit(1);
}

const apps = readdirSync(MACOS_DIR).filter((f) => f.endsWith(".app"));
if (apps.length === 0) {
  console.error(`[build:dmg] ${MACOS_DIR} 下没有 .app 文件`);
  process.exit(1);
}
if (apps.length > 1) {
  console.warn(`[build:dmg] 警告: 找到多个 .app，使用第一个: ${apps[0]}`);
}

const appName = apps[0];
const appPath = join(MACOS_DIR, appName);
const volName = process.env.VOLNAME || DEFAULT_VOLNAME;

// ── 读版本号 ────────────────────────────────────────
const version = execSync(
  `/usr/bin/defaults read "${appPath}/Contents/Info" CFBundleShortVersionString`,
  { encoding: "utf-8" },
).trim();
console.log(`[build:dmg] 应用: ${appName}  版本: ${version}  架构: ${archSuffix}`);

// ── 输出 DMG 路径 ───────────────────────────────────
if (!existsSync(DMG_DIR)) {
  mkdirSync(DMG_DIR, { recursive: true });
}
// 附件名只能 ASCII（GitHub 会剥掉 Release 附件名里的非 ASCII），词干与发版脚本共用
const dmgName = `${ASSET_STEM}_${version}_${archSuffix}.dmg`;
const finalDmgPath = join(DMG_DIR, dmgName);

if (existsSync(finalDmgPath)) rmSync(finalDmgPath);

// ── 临时镜像 / 暂存目录（放 DMG_DIR 下的点文件，不进上传清单）──
const tmpDmg = join(DMG_DIR, ".tmp-rw.dmg");
const stagingDir = join(DMG_DIR, ".staging");
if (existsSync(tmpDmg)) rmSync(tmpDmg);
if (existsSync(stagingDir)) rmSync(stagingDir, { recursive: true });
mkdirSync(stagingDir, { recursive: true });

// ── 准备 staging 目录 ───────────────────────────────
// 复制 .app
execSync(`cp -R "${appPath}" "${stagingDir}/"`);

// Applications 符号链接（Finder 图标视图右侧的拖放目标）
symlinkSync("/Applications", join(stagingDir, "Applications"));

// 卷图标：在挂载点创建（不放 staging，避免 hdiutil 给它加 hidden 标记）
const volIconSrc = join(appPath, "Contents", "Resources", "VolumeIcon.icns");
const volIconFallback = join(appPath, "Contents", "Resources", "icon.icns");
const volIconAlt = join(TAURI_ROOT, "icons", "icon.icns");
const volIconFile = existsSync(volIconSrc)
  ? volIconSrc
  : existsSync(volIconFallback)
    ? volIconFallback
    : existsSync(volIconAlt)
      ? volIconAlt
      : null;
if (volIconFile) console.log(`[build:dmg] 卷图标源: ${volIconFile}`);

// ── 渲染 SVG → PNG 背景（@2x）────────────────────────
let backgroundApplied = false;
if (existsSync(BG_SVG)) {
  try {
    console.log(`[build:dmg] 渲染品牌背景 ${BG_SVG} → background.png`);
    const sharp = (await import("sharp")).default;
    const bgDir = join(stagingDir, ".background");
    mkdirSync(bgDir, { recursive: true });
    // Finder 在 Retina 屏上按 1px = 1 物理像素渲染背景。density 144 把 584×348 的 SVG 渲成
    // 1168×696px，在 2x 屏上就是 584×348pt，与窗口 WindowBounds 同尺寸。
    // 模板里的 {{VERSION}} 换成 CFBundleShortVersionString，底部副标题的版本号随发版自动更新。
    const svgSource = readFileSync(BG_SVG, "utf-8").replace(/\{\{VERSION\}\}/g, version);
    const bg2x = await sharp(Buffer.from(svgSource, "utf-8"), { density: 144 }).png().toBuffer();
    writeFileSync(join(bgDir, "background.png"), bg2x);
    backgroundApplied = true;
  } catch (e) {
    console.warn(`[build:dmg] 背景图渲染失败（${e.message}），将生成无背景的纯 DMG`);
  }
} else {
  console.warn(`[build:dmg] 未找到 ${BG_SVG}，将生成无背景的纯 DMG`);
}

// ── 创建 UDRW 镜像（srcfolder + 挂载后 remount 获得读写）──
console.log(`[build:dmg] 创建 UDRW 镜像...`);
execSync(
  `hdiutil create -format UDRW -fs HFS+ -volname "${volName}" -srcfolder "${stagingDir}" "${tmpDmg}"`,
  { stdio: "inherit" },
);

/** 挂载镜像并返回挂载点。 */
function attach(flags) {
  const output = execSync(`hdiutil attach "${tmpDmg}" ${flags} -nobrowse`, {
    encoding: "utf-8",
  });
  const match = output.match(/\/Volumes\/[^\n\r]+/);
  if (!match) {
    console.error(`[build:dmg] 无法挂载临时镜像，输出: ${output}`);
    rmSync(tmpDmg, { force: true });
    process.exit(1);
  }
  return match[0].trim();
}

// 先挂载一次再立即卸载：srcfolder 建出来的卷首次挂载是只读的
const mountPoint1 = attach("");
execSync(`hdiutil detach "${mountPoint1}"`, { stdio: "ignore" });

// 第二次挂载 → 读写
console.log(`[build:dmg] 重新挂载（读写）...`);
const mountPoint = attach("-readwrite");
console.log(`[build:dmg] 已挂载到 ${mountPoint}`);
if (!existsSync(mountPoint)) {
  console.error(`[build:dmg] 挂载点不存在: ${mountPoint}`);
  process.exit(1);
}

// 隐藏系统元数据
for (const hiddenDir of [".background", ".fseventsd", ".Trashes"]) {
  const p = `${mountPoint}/${hiddenDir}`;
  if (!existsSync(p)) continue;
  if (hiddenDir === ".background" && !backgroundApplied) continue;
  try {
    execSync(`chflags hidden "${p}"`);
    console.log(`[build:dmg] ${hiddenDir} 已隐藏`);
  } catch {
    console.warn(`[build:dmg] chflags hidden 失败: ${hiddenDir}（非致命）`);
  }
}

// 卷图标：拷到挂载点根目录并给卷打自定义图标标记
if (volIconFile) {
  try {
    execSync(`cp "${volIconFile}" "${mountPoint}/.VolumeIcon.icns"`);
    execSync(`SetFile -a C "${mountPoint}"`);
    console.log(`[build:dmg] 卷图标已设置`);
  } catch (e) {
    console.warn(`[build:dmg] 卷图标设置失败（${e.message}）`);
  }
}

// ── 写 .DS_Store 到挂载点（UDRW 可写，alias 用挂载点路径） ──
try {
  const dsPath = join(mountPoint, ".DS_Store");
  const bgPngPath = join(mountPoint, ".background", "background.png");

  // bwsp：Finder 窗口的位置与尺寸（与背景图同尺寸，不带侧栏 / 工具栏 / 路径栏 / 标签栏）
  const bwsp = bplistCreator({
    ContainerShowSidebar: 0,
    ContainerShowTabBar: 0,
    ContainerTabBar: 0,
    ContainerToolbar: 0,
    ContainerStatusbar: 0,
    ContainerWindow: 1,
    ContainerShowPathbar: 0,
    ShowNavigationBar: 0,
    ShowPathbar: 0,
    ShowSidebar: 0,
    ShowStatusBar: 0,
    ShowTabBar: 0,
    ShowTabView: 0,
    ShowToolbar: 0,
    SidebarWidth: 0,
    WindowBounds: "{{100, 100}, {584, 348}}",
  });

  // icvp：图标视图的选项——背景图、96pt 图标、文字在下方
  const plistObj = {
    backgroundType: 1,
    backgroundColorRed: new bplistCreator.Real(1),
    backgroundColorGreen: new bplistCreator.Real(1),
    backgroundColorBlue: new bplistCreator.Real(1),
    showIconPreview: true,
    showItemInfo: false,
    textSize: new bplistCreator.Real(12),
    iconSize: new bplistCreator.Real(96),
    viewOptionsVersion: 1,
    gridSpacing: new bplistCreator.Real(36),
    gridOffsetX: new bplistCreator.Real(0),
    gridOffsetY: new bplistCreator.Real(0),
    labelOnBottom: true,
    arrangeBy: "none",
  };
  if (backgroundApplied && existsSync(bgPngPath)) {
    plistObj.backgroundType = 2;
    plistObj.backgroundImageAlias = aliasCreate(bgPngPath);
  }
  const icvp = bplistCreator(plistObj);

  function makeBplistEntry(filename, structureId, plistBuf) {
    const blob = Buffer.alloc(plistBuf.length + 4);
    blob.writeUInt32BE(plistBuf.length, 0);
    plistBuf.copy(blob, 4);
    return new Entry(filename, structureId, "blob", blob);
  }
  function makeIlocEntry(filename, x, y) {
    const blob = Buffer.alloc(20);
    blob.writeUInt32BE(16, 0);
    blob.writeUInt32BE(x, 4);
    blob.writeUInt32BE(y, 8);
    blob.write("FFFFFF00", 12, "hex");
    return new Entry(filename, "Iloc", "blob", blob);
  }
  function makeVSrnEntry(filename, value) {
    const blob = Buffer.alloc(4);
    blob.writeUInt32LE(value, 0);
    return new Entry(filename, "vSrn", "long", blob);
  }

  const ds = new DSStore();
  ds.push(makeBplistEntry(".", "bwsp", bwsp));
  ds.push(makeBplistEntry(".", "icvp", icvp));
  // 应用在左、「应用程序」在右，正对背景图上的箭头两端
  ds.push(makeIlocEntry(appName, 170, 145));
  ds.push(makeIlocEntry("Applications", 417, 145));
  // 隐藏文件挪到窗口外（896, 896）：用户看不到它们，Finder 却会因此显示滚动条，暗示这块区域可拖放
  if (backgroundApplied) ds.push(makeIlocEntry(".background", 896, 896));
  if (volIconFile) ds.push(makeIlocEntry(".VolumeIcon.icns", 896, 896));
  ds.push(makeVSrnEntry(".", 1));

  await new Promise((resolve, reject) => {
    ds.write(dsPath, (err) => (err ? reject(err) : resolve()));
  });
  console.log(`[build:dmg] .DS_Store 已写入（bwsp + icvp + Iloc）`);
} catch (e) {
  console.warn(`[build:dmg] .DS_Store 写入失败（${e.message}），Finder 窗口布局将不可控`);
}

// ── 卸载 → 转成 UDZO 压缩只读镜像 ────────────────────
console.log(`[build:dmg] 卸载 ${mountPoint}...`);
execSync(`hdiutil detach "${mountPoint}"`, { stdio: "inherit" });

console.log(`[build:dmg] 转换为 UDZO 压缩格式...`);
execSync(`hdiutil convert "${tmpDmg}" -format UDZO -imagekey zlib-level=9 -o "${finalDmgPath}"`, {
  stdio: "inherit",
});

// ── 清理 ─────────────────────────────────────────────
rmSync(tmpDmg, { force: true });
rmSync(stagingDir, { recursive: true, force: true });

console.log(`[build:dmg] ✅ DMG 创建成功:`);
console.log(`  ${finalDmgPath}`);
console.log(`  大小: ${(statSync(finalDmgPath).size / 1024 / 1024).toFixed(1)} MB`);
if (!backgroundApplied) {
  console.log(`  注: 本次未应用 Finder 窗口背景（背景渲染失败）`);
}
