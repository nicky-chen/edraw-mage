import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "em-symbol-import-"));
const db = join(dir, "test.db");
const { stencils } = JSON.parse(readFileSync("design/stencils/flowchart.json", "utf8"));
const cells = stencils.map(({ name }, i) => {
  const key = name.replaceAll(" ", "_");
  const x = 70 + (i % 6) * 110, y = 40 + Math.floor(i / 6) * 80;
  return `<mxCell id="${i}" vertex="1" style="shape=mxgraph.flowchart.${key};"><mxGeometry x="${x}" y="${y}" width="80" height="50"/></mxCell>`;
});
const data = Buffer.from(`<mxGraphModel pageWidth="800" pageHeight="540"><root>${cells.join("")}</root></mxGraphModel>`);
const manual = stencils.findIndex((s) => s.name === "Manual Input");
const verify = async (call, scene) => {
  assert.equal(scene.items.length, stencils.length);
  let count = 0;
  for (const [i, symbol] of stencils.entries()) {
    const item = scene.items[i];
    assert.equal(item.stencil, "flowchart/" + symbol.id);
    const selection = await call("selection_set", { ids: [item.id], zoom: 1 });
    assert.equal(selection.glue_points.length, symbol.connections.length, symbol.name);
    for (const [j, port] of symbol.connections.entries()) {
      const point = selection.glue_points[j];
      assert(point && Number.isFinite(point.x) && Number.isFinite(point.y));
      if (!port.perimeter && symbol.aspect === "variable") {
        assert(Math.abs(point.x - item.x - item.width * port.x) < 1e-6, symbol.name);
        assert(Math.abs(point.y - item.y - item.height * port.y) < 1e-6, symbol.name);
      }
      count++;
    }
  }
  return count;
};

try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 1060 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    await p.goto(url);
    const chooser = p.waitForEvent("filechooser");
    await p.getByRole("button", { name: "导入", exact: true }).first().click();
    await (await chooser).setFiles({ name: "symbols.drawio", mimeType: "application/xml", buffer: data });
    const paper = p.locator("[data-canvas=page]");
    await paper.waitFor();
    const scene = await call("scene_get", { zoom: 1 });
    const box = await paper.boundingBox();
    const at = (i) => [
      box.x + (scene.items[i].x + scene.items[i].width / 2) * box.width / scene.page.width,
      box.y + (scene.items[i].y + scene.items[i].height / 2) * box.height / scene.page.height,
    ];
    await p.mouse.move(...at(manual));
    const ports = p.locator('[data-glue][data-for="' + scene.items[manual].id + '"]');
    await ports.nth(6).waitFor();
    assert.equal(await ports.count(), 7);
    const target = stencils.findIndex((s) => s.name === "Decision");
    const source = await ports.nth(3).boundingBox();
    const end = p.waitForResponse((r) => r.url().endsWith("/gesture_end"));
    await p.mouse.move(source.x + source.width / 2, source.y + source.height / 2);
    await p.mouse.down();
    await p.mouse.move(...at(target), { steps: 14 });
    await p.mouse.up();
    await end;
    const wired = await call("scene_get", { zoom: 1 });
    assert.equal(wired.items.length, stencils.length + 1);
    const wire = wired.items.find((i) => i.kind === "connector");
    assert(wire);
    const start = wire.ends[0];
    const owner = scene.items[manual];
    await call("selection_set", { ids: [owner.id], zoom: 1 });
    const shifted = await call("arrange", { action: { kind: "nudge", dx: 12, dy: 5 }, zoom: 1 });
    const moved = shifted.items.find((i) => i.id === wire.id);
    assert.deepEqual(moved.ends[0], { x: start.x + 12, y: start.y + 5 });
    await call("undo", { zoom: 1 });
    const back = await call("undo", { zoom: 1 });
    assert.deepEqual(back.items, scene.items);
    assert.deepEqual(errors, []);
    await p.close();
    await verify(call, back);
    const file = await call("project", { kind: "export", id: scene.doc.id });
    const copy = await call("project", { kind: "import", data: file.data });
    assert.deepEqual(copy.warnings, []);
    await verify(call, copy.scene);
  }, "design/stencils");
  await withBridge(db, async (call) => {
    const ports = await verify(call, await call("doc_restore", { zoom: 1 }));
    console.log(process.env.EM_BROWSER, stencils.length, "个符号", ports, "个连接点，拉线、移动、撤销、工程及重启通过");
  }, "design/stencils");
  await withBridge(db, async (call, url) => {
    const fallback = await call("doc_restore", { zoom: 1 });
    const archive = await call("project", { kind: "export", id: fallback.doc.id });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 700 } });
    p.setDefaultTimeout(8000);
    await p.goto(url);
    const chooser = p.waitForEvent("filechooser");
    await p.getByRole("button", { name: "导入", exact: true }).first().click();
    const opening = p.waitForResponse((r) => r.url().endsWith("/ipc/project") && r.request().postDataJSON().req.kind === "import");
    await (await chooser).setFiles({ name: "missing.emage", mimeType: "application/octet-stream", buffer: Buffer.from(archive.data, "base64") });
    const result = await (await opening).json();
    assert.deepEqual(result.warnings, [...new Set(fallback.items.map((i) => i.stencil))].sort());
    const message = await p.getByRole("alert").innerText();
    assert(message.includes("缺少 1 个符号包（flowchart）") && !message.includes("flowchart/"), message);
    assert.deepEqual(result.scene.items.map((i) => i.stencil), fallback.items.map((i) => i.stencil));
    await p.close();
    const direct = await call("project", { kind: "import", data: data.toString("base64") });
    assert.equal(direct.scene.items[manual].shape, "manual_input");
    assert.equal(fallback.items[manual].path, direct.scene.items[manual].path);
    assert.deepEqual(fallback.items.map((i) => [i.path, i.detail_path]),
      direct.scene.items.map((i) => [i.path, i.detail_path]));
    assert.equal(fallback.items[manual].stencil, "flowchart/flowchart_manual_input");
  });
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
