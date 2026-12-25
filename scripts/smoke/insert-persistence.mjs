// 竖排、字段、附件与评论的写入与同库读回。独立于功能区弹窗的位置。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "insert-persistence-"));
const db = join(dir, "insert.db");
const data = Buffer.from([0, 10, 255, 18, 27, 0]).toString("base64");
try {
  let saved, thread;
  await withBridge(db, async (call) => {
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const page = (action) => run("page", { action });
    const { doc } = await run("doc_new", { title: "字段与图形" });
    const element = await run("element_insert", {
      shape: "rectangle",
      x: 50,
      y: 50,
      width: 90,
      height: 120,
      exact: true,
    });
    const id = element.items[0].id;
    await run("text_commit", { id, content: "形状" });
    await run("text_insert", {
      x: 210,
      y: 50,
      width: 90,
      height: 120,
      auto_fit: "none",
      content: "文字",
    });
    await run("selection_all");
    const vertical = await run("text_style_set", { style: { writing_mode: "vertical_rl" } });
    assert.deepEqual(
      vertical.items.map((i) => i.kind),
      ["shape", "text"],
    );
    for (const item of vertical.items) {
      assert.equal(item.text_style.writing_mode, "vertical_rl");
      assert(item.text[0].y < item.text[1].y);
    }
    await run("element_attachments_set", {
      id,
      files: [{ name: "材料", file_name: "ref.bin", data }],
    });
    await page({ kind: "add" });
    await page({
      kind: "set_page_fields",
      fields: {
        number: "total",
        date: "created",
        align: "center",
        format: 2,
        position: "bottom_center",
      },
    });
    await page({ kind: "move", index: 0, to: 1 });
    await page({ kind: "switch", index: 1 });
    saved = await run("scene_get");
    for (const [i, sheet] of saved.pages.entries()) {
      assert.deepEqual(
        sheet.decorations[0].lines.map((l) => l.content),
        [`${i + 1}/2`, saved.date_labels[2]],
      );
    }
    const comments = (action) => call("doc_comments", { document: doc.id, action });
    const [note] = await comments({ kind: "add", content: "核对", parent: null });
    await comments({ kind: "add", content: "已核对", parent: note.id });
    thread = await comments({ kind: "resolve", id: note.id, resolved: true });
    assert.equal(thread.length, 2);
    assert(thread.some((c) => c.id === note.id && c.resolved));
    assert(thread.some((c) => c.parent === note.id && c.content === "已核对"));
    assert.deepEqual((await run("scene_get")).history, saved.history);
  });
  await withBridge(db, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    assert.deepEqual(scene.items, saved.items);
    assert.deepEqual(scene.pages, saved.pages);
    const attachment = scene.items[0].attachments[0];
    const asset = await call("asset_get", { id: attachment.asset_id });
    assert.equal(asset.data_url.split(",")[1], data);
    assert.deepEqual(
      await call("doc_comments", { document: scene.doc.id, action: { kind: "list" } }),
      thread,
    );
    console.log("图形与文本框竖排、页码、日期、附件字节、评论回复和解决状态重启回读通过");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
