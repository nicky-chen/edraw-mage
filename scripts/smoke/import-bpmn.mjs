import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "em-bpmn-import-"));
const db = join(dir, "shapes.db");
const check = (scene) => {
  assert.deepEqual(scene.items.slice(1).map((i) => i.shape), [
    "bpmn_start", "bpmn_user", "bpmn_parallel", "bpmn_service",
    "bpmn_exclusive", "bpmn_intermediate", "bpmn_end",
  ]);
  assert.deepEqual(scene.custom_ports.map(({ x, y }) => [x, y]), [
    [180, 90], [112.5, 135], [234, 99], [252, 99],
  ]);
  assert.deepEqual(scene.items[0].ends, [{ x: 180, y: 90 }, { x: 234, y: 99 }]);
};
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    await p.goto(url);
    const chooser = p.waitForEvent("filechooser");
    await p.getByRole("button", { name: "导入", exact: true }).first().click();
    const opened = p.waitForResponse((r) => r.url().endsWith("/ipc/project"));
    await (await chooser).setFiles("src-tauri/src/engine/drawio/fixtures/bpmn.drawio");
    const reply = await (await opened).json();
    assert.deepEqual(reply.warnings, []);
    const { scene } = reply;
    check(scene);
    const paper = p.locator("[data-canvas=page]");
    await paper.waitFor();
    const box = await paper.boundingBox();
    const user = scene.items[2];
    await p.mouse.move(box.x + (user.x + user.width / 2) * box.width / scene.page.width,
      box.y + (user.y + user.height / 2) * box.height / scene.page.height);
    const handles = p.locator('[data-glue][data-for="' + user.id + '"]');
    await handles.nth(5).waitFor();
    assert.equal(await handles.count(), 6);
    assert.deepEqual(errors, []);
    await p.close();
    const archive = await call("project", { kind: "export", id: scene.doc.id });
    check((await call("project", { kind: "import", data: archive.data })).scene);
  });
  await withBridge(db, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    check(scene);
    for (const [side, item] of [[0, 2], [1, 3]]) {
      const edit = (kind) => call("ports_edit", { zoom: 1,
        action: { kind, id: scene.items[item].id, index: 0,
          ...(kind === "move" ? { point: { x: 180, y: 120 } } : {}) },
      });
      const moved = await edit("move");
      const end = moved.items[0].ends[side];
      assert.notDeepEqual(end, scene.items[0].ends[side]);
      const dot = moved.custom_ports.find((p) => p.element === scene.items[item].id && p.index === 0);
      assert.deepEqual(end, { x: dot.x, y: dot.y });
      const removed = await edit("remove");
      assert.equal(removed.custom_ports.length, 3);
      assert.deepEqual(removed.items[0].ends, moved.items[0].ends);
      await call("undo", { zoom: 1 });
      check(await call("undo", { zoom: 1 }));
    }
    const input = '<mxGraphModel><root><mxCell id="a" vertex="1" style="shape=mxgraph.bpmn.task2;taskMarker=manual;points=[[2,1,0],[0,0.3,0],null];"><mxGeometry width="80" height="40"/></mxCell></root></mxGraphModel>';
    const fallback = await call("project", { kind: "import", data: Buffer.from(input).toString("base64") });
    assert.deepEqual(fallback.warnings, ["drawio:style"]);
    assert.equal(fallback.scene.custom_ports.length, 1);
    assert.equal(fallback.scene.items[0].shape, "rounded_rectangle");
    console.log(process.env.EM_BROWSER, "BPMN 七种标记、胶点去重、偏移与投影、重启、两端改点、删点、撤销和降级通过");
  });
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
