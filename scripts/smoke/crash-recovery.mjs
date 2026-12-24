// 隔离库中断两次，分别覆盖尚未收尾的手势和已经确认的手势。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-crash-"));
const db = join(root, "test.db");
const zoom = 1;
const data_url =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
function checkDatabase() {
  const result = execFileSync(
    "sqlite3",
    [db, "PRAGMA integrity_check; PRAGMA foreign_key_check;"],
    {
      encoding: "utf8",
    },
  );
  assert.equal(result.trim(), "ok");
}
async function move(call, item, commit) {
  const { x, y, id } = item;
  await call("selection_set", { ids: [id], zoom });
  await call("gesture_begin", { kind: { kind: "move" }, x, y, zoom });
  const point = { x: x + 31, y: y + 18, zoom, snap: false, shift: false };
  const preview = await call("gesture_update", point);
  const moved = preview.items.find((i) => i.id === id);
  assert(Math.abs(moved.x - x - 31) < 0.001 && Math.abs(moved.y - y - 18) < 0.001);
  if (!commit) return;
  const after = await call("gesture_end", point);
  assert.deepEqual(after.items, preview.items);
  return after;
}
async function verifyRestored(call, expected, tabs, asset) {
  const scene = await call("doc_restore", { zoom });
  assert.deepEqual(scene.doc, { ...expected.doc, can_undo: false, can_redo: false });
  assert.deepEqual(scene.pages, expected.pages);
  assert.deepEqual(scene.page, expected.page);
  assert.deepEqual(scene.items, expected.items);
  assert.equal(scene.selection, null);
  assert.deepEqual(scene.history.undo, []);
  assert.deepEqual(scene.history.redo, []);
  assert.deepEqual(await call("doc_list"), tabs);
  assert.equal((await call("asset_get", { id: asset })).data_url, data_url);
  return scene;
}
try {
  const saved = await withBridge(db, async (call, _url, crash) => {
    const first = await call("doc_new_from_template", {
      template: "order",
      title: "保留的标签",
      zoom,
    });
    await call("doc_new_from_template", { template: "order", title: "异常恢复", zoom });
    const asset = await call("asset_upload", { data_url });
    await call("page", {
      action: {
        kind: "set_background_image",
        image: { asset_id: asset.id, fit: "center", width: 60, height: 45 },
      },
      zoom,
    });
    const copy = await call("page", { action: { kind: "duplicate", index: 0 }, zoom });
    const item = copy.items.find((i) => i.raw_text === "在线支付");
    const scene = await call("text_commit", { id: item.id, content: "已入库", zoom });
    assert.equal(scene.pages.length, 2);
    assert.equal(scene.items.find((i) => i.id === item.id).raw_text, "已入库");
    const tabs = await call("doc_list");
    await move(call, item, false);
    await crash();
    return { first, scene, tabs, asset: asset.id };
  });
  checkDatabase();
  const committed = await withBridge(db, async (call, _url, crash) => {
    const restored = await verifyRestored(call, saved.scene, saved.tabs, saved.asset);
    const target = restored.items.find((i) => i.raw_text === "已入库");
    const scene = await move(call, target, true);
    assert.equal(scene.history.undo.length, 1);
    await crash();
    return scene;
  });
  checkDatabase();
  await withBridge(db, async (call) => {
    const docs = await call("doc_list");
    const tabs = (rows) =>
      rows.map(({ id, title, open, page_count }) => ({ id, title, open, page_count }));
    assert.deepEqual(tabs(docs), tabs(saved.tabs));
    const restored = await verifyRestored(call, committed, docs, saved.asset);
    const id = restored.doc.id;
    const recovery = await call("project", { kind: "recovery_list" });
    assert.equal(recovery.docs.filter((d) => d.id === id).length, 1);
    const { scene } = await call("project", { kind: "recover", id, name: "恢复后编辑" });
    assert.notEqual(scene.doc.id, id);
    assert.equal(scene.pages.length, 2);
    const item = scene.items.find((i) => i.raw_text === "已入库");
    assert.equal(item.x, restored.items.find((i) => i.raw_text === "已入库").x);
    assert(!restored.items.some((i) => i.id === item.id));
    await call("text_commit", { id: item.id, content: "仅在副本", zoom });
    assert.deepEqual((await call("doc_open", { id, zoom })).scene.items, restored.items);
    assert.deepEqual(
      (await call("doc_open", { id: saved.first.doc.id, zoom })).scene.items,
      saved.first.items,
    );
  });
  checkDatabase();
  console.log(
    "两次异常退出后未提交拖动丢弃、已提交拖动保留，多页、背景、连线、标签、恢复副本隔离和库完整性通过",
  );
} finally {
  rmSync(root, { recursive: true, force: true });
}
