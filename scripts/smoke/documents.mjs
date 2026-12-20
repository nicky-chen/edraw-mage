// 先 cargo build，再 node scripts/smoke/documents.mjs。只启动临时库，绝不访问桌面应用数据。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-smoke-"));
const db = join(dir, "test.db");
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
  await withBridge(db, async (call) => {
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
  await withBridge(db, async (call) => {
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
