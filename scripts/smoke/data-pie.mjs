// 数列饼图必须走普通原生元素、文档历史和持久化路径。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "data-pie-"));
const db = join(dir, "pie.db");
try {
  let saved;
  await withBridge(db, async (call) => {
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    await run("doc_new", { title: "Pie" });
    const insert = (values) => run("template_insert", {
      template: "chart_pie", at: { x: 315, y: 370 }, values,
    });
    for (const invalid of [[1], [0, 0], [-1, 2], Array(13).fill(3)]) {
      await assert.rejects(insert(invalid));
    }
    const scene = await insert([3, 0, 1]);
    assert.equal(scene.items.length, 8);
    assert.equal(scene.selection.ids.length, 8);
    assert.equal(scene.history.undo.length, 1);
    const labels = scene.items.filter((item) => item.kind === "text").map((i) => i.raw_text);
    assert.deepEqual(labels, ["1.  3  (75.0%)", "2.  0  (0.0%)", "3.  1  (25.0%)"]);
    assert.equal((await run("undo")).items.length, 0);
    assert.deepEqual((await run("redo")).items, scene.items);
    const svg = await run("export_svg", { page: 0, transparent: false });
    assert.match(svg.toString(), /75\.0%/);
    assert.equal((await run("export_pdf")).subarray(0, 4).toString(), "%PDF");
    saved = scene.items;
  });
  await withBridge(db, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    assert.deepEqual(scene.items, saved);
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
