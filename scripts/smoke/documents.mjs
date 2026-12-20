// 先 cargo build，再 node scripts/smoke/documents.mjs。只启动临时库，绝不访问桌面应用数据。
import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:net";
import { createInterface } from "node:readline";

const dir = mkdtempSync(join(tmpdir(), "em-smoke-"));
const db = join(dir, "test.db");
async function withBridge(check) {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  const proc = spawn(
    process.env.EM_BIN || "target/debug/edraw-mage",
    ["--webui", String(port), "--db", db],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  const timeout = setTimeout(() => proc.kill(), 60000);
  try {
    for await (const line of createInterface({ input: proc.stdout })) {
      if (!line.includes("http://127.0.0.1:" + port)) continue;
      async function call(command, req) {
        const res = await fetch("http://127.0.0.1:" + port + "/ipc/" + command, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ req }),
        });
        if (!res.ok) throw Error(command + " " + (await res.text()));
        if (command.startsWith("export_")) return Buffer.from(await res.arrayBuffer());
        return res.json();
      }
      return await check(call);
    }
    throw Error("联调桥启动失败");
  } finally {
    clearTimeout(timeout);
    if (proc.exitCode === null && proc.signalCode === null) {
      const done = once(proc, "exit");
      proc.kill();
      await done;
    }
  }
}
const data_url =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const zoom = 1;
const records = [];
let asset;
const watermark = {
  text: "CHECK",
  color: "#000000",
  opacity: 30,
  font_size: 56,
  rotation: 0,
  layout: "center",
};
try {
  await withBridge(async (call) => {
    const empty = await call("doc_new", {});
    await call("doc_close", { id: empty.doc.id, zoom });
    assert.equal((await call("doc_list")).length, 0);
    for (const action of [
      { kind: "rename", index: 0, name: "改名" },
      { kind: "add" },
      { kind: "background", color: "#eeccdd" },
      { kind: "set_watermark", watermark },
      { kind: "set_background_image" },
    ]) {
      const {
        doc: { id },
      } = await call("doc_new", {});
      if (action.kind === "set_background_image") {
        asset = await call("asset_upload", { data_url });
        action.image = { asset_id: asset.id, fit: "center", width: 60, height: 45 };
      }
      const scene = await call("page", { action, zoom });
      await call("doc_close", { id, zoom });
      records.push([id, scene.pages]);
    }
    await call("doc_new", {});
    assert.equal((await call("asset_get", { id: asset.id })).data_url, data_url);
  });
  assert.equal(
    execFileSync("sqlite3", [db, "SELECT COUNT(*) FROM documents WHERE edited=1 AND open=0;"], {
      encoding: "utf8",
    }).trim(),
    "5",
  );
  await withBridge(async (call) => {
    await call("doc_restore");
    for (const [id, pages] of records) {
      const { scene } = await call("doc_open", { id, zoom });
      assert.deepEqual(scene.pages, pages);
    }
    assert.equal((await call("asset_get", { id: asset.id })).data_url, data_url);
    console.log("五类页面修改、背景资源、新建与重启验证通过");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
