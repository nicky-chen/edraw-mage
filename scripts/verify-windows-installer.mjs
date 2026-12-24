// 无参数时只检查完整性。安装与重装仅在一次性的 Windows 托管运行器执行。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { withBridge } from "./smoke/bridge.mjs";

const app = "edraw-mage.exe";
const loader = "WebView2Loader.dll";
const target = process.platform === "win32" ? "msvc" : "gnu";
const release = resolve(
  process.env.CARGO_TARGET_DIR || "target",
  "x86_64-pc-windows-" + target,
  "release",
);
const work = mkdtempSync(join(tmpdir(), "edraw-nsis-"));

function verifyPayload(dir) {
  const exe = readFileSync(join(dir, app));
  // Tauri 在打包时写入 NSIS 标记，完成后把 release 下的原件恢复为 UNK。
  const expected = readFileSync(join(release, app));
  const tag = "__TAURI_BUNDLE_TYPE_VAR_UNK";
  const pos = expected.indexOf(tag);
  if (pos !== -1) expected.write("NSS", pos + tag.length - 3);
  assert(exe.equals(expected), "Installer contains a different executable");
  const pe = exe.readUInt32LE(0x3c);
  assert.equal(exe.readUInt32LE(pe), 0x4550, "Missing PE header");
  assert.equal(exe.readUInt16LE(pe + 4), 0x8664, "Expected x64");
  const optional = pe + 24;
  assert.equal(exe.readUInt16LE(optional), 0x20b, "Expected PE32+");
  assert.equal(exe.readUInt16LE(optional + 68), 2, "Expected GUI subsystem");
  assert(exe.readBigUInt64LE(optional + 72) >= 33554432n, "Expected 32 MiB stack reserve");
  // GNU 动态加载，MSVC 通常静态链接。只要构建目录提供 DLL 就核对内容。
  if (target === "gnu" || existsSync(join(release, loader))) {
    const dll = readFileSync(join(dir, loader));
    assert(
      dll.length && dll.equals(readFileSync(join(release, loader))),
      "WebView2 loader mismatch",
    );
  }
}

async function installAndReopen(setup) {
  const { EM_RUNNER_ENVIRONMENT, GITHUB_ACTIONS, LOCALAPPDATA, APPDATA } = process.env;
  assert(
    process.platform === "win32" &&
      GITHUB_ACTIONS === "true" &&
      EM_RUNNER_ENVIRONMENT === "github-hosted",
    "Installation requires a disposable hosted Windows runner",
  );
  const config = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
  const installed = join(LOCALAPPDATA, config.productName);
  for (const path of [
    installed,
    join(APPDATA, config.identifier),
    join(LOCALAPPDATA, config.identifier),
  ]) {
    assert(!existsSync(path), "Expected a clean runner, already present: " + path);
  }
  const install = (args) => {
    execFileSync(setup, ["/S", ...args], { timeout: 120000 });
    verifyPayload(installed);
    assert(existsSync(join(installed, "uninstall.exe")));
  };
  install([]);
  process.env.EM_BIN = join(installed, app);
  // 仅在经过上述空目录检查的托管运行器上使用系统应用目录，覆盖升级误删数据的情况。
  const db = join(APPDATA, config.identifier, "edraw-mage.db");
  await checkRestart(db, () => install(["/UPDATE"]));
}

// 使用安装后的程序和新建的独立库。检查的是引擎重启，不代表 WebView2 的可见窗口通过。
async function checkRestart(db, between) {
  const { DatabaseSync } = await import("node:sqlite");
  const storedPages = () => {
    const sqlite = new DatabaseSync(db, { readOnly: true });
    try {
      assert.equal(sqlite.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.equal(sqlite.prepare("PRAGMA foreign_key_check").all().length, 0);
      return sqlite.prepare("SELECT * FROM pages ORDER BY position").all();
    } finally {
      sqlite.close();
    }
  };
  const zoom = 1;
  const before = await withBridge(db, async (call) => {
    await call("doc_new_from_template", { template: "order", title: "安装测试", zoom });
    const copy = await call("page", { action: { kind: "duplicate", index: 0 }, zoom });
    assert.equal(copy.pages.length, 2);
    const item = copy.items.find((i) => i.raw_text === "在线支付");
    return call("text_commit", { id: item.id, content: "安装后编辑", zoom });
  });
  assert(before.items.some((i) => i.raw_text === "安装后编辑"));
  const pages = storedPages();
  assert.equal(pages.length, 2);
  between();
  assert.deepEqual(storedPages(), pages);
  await withBridge(db, async (call) => {
    const after = await call("doc_restore", { zoom });
    assert.equal(after.doc.id, before.doc.id);
    assert.deepEqual(after.pages, before.pages);
    assert.deepEqual(after.items, before.items);
    assert.deepEqual(after.history.undo, []);
  });
  console.log("Two-page document reopened with saved content and a fresh undo stack");
}

try {
  const mode = process.argv[2];
  if (mode === "--restart-only") {
    assert(process.env.EM_BIN, "Provide an existing EM_BIN");
    await checkRestart(join(work, "升级测试.db"), () => {});
  } else {
    assert(!mode || mode === "--install");
    const folder = join(release, "bundle", "nsis");
    const installers = readdirSync(folder).filter((filename) => filename.endsWith("-setup.exe"));
    assert.equal(installers.length, 1, "Expected one x64 NSIS installer in " + folder);
    const setup = join(folder, installers[0]);
    execFileSync("7z", ["x", "-o" + work, setup, app, loader], { timeout: 60000 });
    verifyPayload(work);
    console.log("NSIS x64 payload verified:", setup);
    if (mode === "--install") await installAndReopen(setup);
  }
} finally {
  rmSync(work, { recursive: true, force: true, maxRetries: 5 });
}
