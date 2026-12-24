import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-sheet-"));
const db = join(dir, "test.db");
const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(16000);
const button = (name) => p.getByRole("button", { name, exact: true }).first();
const snap = async (name) => {
  if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
};
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
let final;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    await button("订单处理流程").waitFor();
    await button("新建").click();
    await p.getByRole("tab", { name: "未命名文档", exact: true }).waitFor();
    await p.getByRole("tab", { name: "符号", exact: true }).click();
    const scene = () => call("scene_get", { zoom: 1 });
    await p.locator("[data-symbol-tools] button").first().click();
    await p.mouse.move(530, 350);
    await p.mouse.down();
    await p.mouse.move(700, 450, { steps: 6 });
    await p.mouse.up();
    await p.locator("[data-canvas=page] g[data-element-id]").first().waitFor();
    const [original] = (await scene()).items;
    await button("符号数据").click();
    const sheet = p.locator("[data-symbol-sheet]");
    const cell = (k) => sheet.locator('[data-cell="' + k + '"]');
    const edit = sheet.getByRole("textbox", { name: "编辑公式" });
    await cell("Width").waitFor();
    await snap("sheet123");
    assert.equal((await sheet.boundingBox()).height, 207);
    assert.equal(await cell("CPoints.Pt1.X").getAttribute("aria-readonly"), "true");
    const enter = async (key, raw) => {
      await cell(key).dblclick();
      await edit.fill(raw);
      const ready = p.waitForResponse(
        (r) => r.url().endsWith("/symbol_sheet") && !r.request().postDataJSON().req.edit,
      );
      await edit.press("Enter");
      assert((await ready).ok());
      await p.waitForFunction(
        () => document.querySelector("[data-symbol-sheet] input").value === "",
      );
      return (await scene()).items[0];
    };
    await cell("Width").dblclick();
    await edit.fill("Width/0");
    await edit.press("Enter");
    await sheet.getByRole("alert").waitFor();
    assert.deepEqual((await scene()).items[0], original);
    await edit.press("Escape");
    assert.equal(await edit.inputValue(), await cell("Width").textContent());
    const wide = await enter("Width", "Height*2");
    assert(Math.abs(wide.width - 2 * original.height) < 0.001);
    assert(Math.abs(wide.x + wide.width / 2 - original.x - original.width / 2) < 0.001);
    const turn = await enter("Angle", "15+30");
    assert.equal(turn.rotation, 45);
    const mirror = await enter("FlipX", "TRUE");
    assert(mirror.flip_h);
    const modified = await enter("Geometry1.1.Y", "Height/4");
    assert.notEqual(modified.path, mirror.path);
    assert.equal(await cell("Geometry1.1.Y").textContent(), "Height*0.25");
    final = modified.path;
    await snap("sheet123-geometry");
    await enter("LineColor", "#ff0011");
    const back = p.waitForResponse((r) => r.url().endsWith("/undo"));
    await button("撤销").click();
    assert((await back).ok());
    assert.deepEqual((await scene()).items[0], modified);
    await enter("Width", "=Height*2");
    await enter("Angle", "=LocPinX/2");
    const changed = await enter("Height", "72");
    assert.deepEqual([changed.width, changed.height, changed.rotation], [144, 72, 36]);
    assert.equal(await cell("Width").textContent(), "144");
    await cell("Width").click();
    assert.equal(await edit.inputValue(), "=Height*2");
    const beforeCycle = await scene();
    await cell("Height").dblclick();
    await edit.fill("=Width/2");
    await edit.press("Enter");
    await sheet.getByRole("alert").waitFor();
    assert.deepEqual((await scene()).history, beforeCycle.history);
    assert.deepEqual((await scene()).items[0], changed);
    await edit.press("Escape");
    assert.equal(await edit.inputValue(), "72");
    final = changed.path;
    await button("关闭符号数据").click();
    await sheet.waitFor({ state: "hidden" });
    assert.deepEqual(errors, []);
    console.log("底部工作表、无效值取消、公式、变换、路径、颜色与撤销通过");
  });
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
    await p.locator("[data-canvas=page] g[data-element-id]").first().waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).items[0].path, final);
    const saved = await call("scene_get", { zoom: 1 });
    const id = saved.items[0].id;
    const sheet = () => call("symbol_sheet", { id, page_id: saved.page.id, edit: null });
    assert.equal((await sheet()).transform[0].formula, "=Height*2");
    await call("selection_set", { ids: [id], zoom: 1 });
    const setSize = (values) => call("arrange", { action: { kind: "set_size", ...values }, zoom: 1 });
    const updated = await setSize({ height: 84 });
    assert.deepEqual([updated.items[0].width, updated.items[0].rotation], [168, 42]);
    await setSize({ width: 180, height: 84 });
    assert.equal((await sheet()).transform[0].formula, undefined);
    assert.equal((await sheet()).transform[6].value, "45");
    await call("undo", { zoom: 1 });
    assert.equal((await sheet()).transform[0].formula, "=Height*2");
    assert.deepEqual((await call("scene_get", { zoom: 1 })).items, updated.items);
    console.log("重启回读公式、多级联动、循环保护、手动覆盖与撤销通过");
  });
} catch (error) {
  await snap("sheet-error");
  throw error;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
