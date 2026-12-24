import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "em-layer-import-"));
const db = join(dir, "test.db");
const check = (scene) => {
  assert.deepEqual(scene.page.layers.map((l) => [l.name, l.visible, l.locked, l.active]), [
    ["", true, false, false], ["框架", true, true, false],
    ["流程", true, false, true], ["注释", false, false, false],
  ]);
  assert.equal(scene.items.length, 4);
  const [panel, badge, line, task] = scene.items;
  assert.equal(panel.raw_text, "面板");
  assert.equal(task.raw_text, "任务");
  assert(panel.group_id && panel.group_id === badge.group_id);
  assert.deepEqual([badge.x, badge.y], [219, 99]);
  assert.deepEqual(line.ends, [{ x: 231, y: 105 }, { x: 300, y: 87 }]);
};
try {
  await withBridge(db, async (call, url) => {
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    const btn = (name) => p.getByRole("button", { name, exact: true }).first();
    const action = async (name, cmd) => {
      const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await btn(name).click();
      const result = await response;
      assert(result.ok(), await result.text());
      return result.json();
    };
    await p.goto(url);
    const chooser = p.waitForEvent("filechooser");
    await btn("导入").click();
    await (await chooser).setFiles("src-tauri/src/engine/drawio/fixtures/layers.drawio");
    await p.locator("[data-canvas=page]").waitFor();
    const first = await call("scene_get", { zoom: 1 });
    check(first);
    await btn("图层").click();
    await p.getByRole("dialog", { name: "图层" }).waitFor();
    const shown = await action("显示图层「注释」", "layer_set");
    assert.equal(shown.items.length, 6);
    assert.equal(shown.items[4].raw_text, "稍后检查");
    assert.equal(shown.items[5].kind, "connector");
    const unlocked = await action("解锁图层「框架」", "layer_set");
    assert.equal(unlocked.page.layers[1].locked, false);
    await action("撤销", "undo");
    check(await action("撤销", "undo"));
    assert.deepEqual(errors, []);
    await p.close();
    const archive = await call("project", { kind: "export", id: first.doc.id });
    const { scene } = await call("project", { kind: "import", data: archive.data });
    check(scene);
    assert.notEqual(scene.page.layers[1].id, first.page.layers[1].id);
    assert.equal((await call("selection_all", { zoom: 1 })).selection.ids.length, 2);
  });
  await withBridge(db, async (call) => {
    const s = await call("doc_restore", { zoom: 1 });
    check(s);
    const revealed = await call("layer_set", { id: s.page.layers[3].id, visible: true, zoom: 1 });
    assert.equal(revealed.items.length, 6);
    assert.equal(revealed.items[4].raw_text, "稍后检查");
    console.log(process.env.EM_BROWSER, "图层导入、相对连接点、跨层连线、显示、解锁、撤销、工程往返与重启通过");
  });
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
