import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-sheet-"));
const db = join(dir, "test.db");
const browser = await chromium.launch({
  channel: process.env.EM_BROWSER ?? "chrome",
  headless: true,
});
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(4500);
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
    console.log("重启回读符号数据通过");
  });
} catch (error) {
  await snap("sheet-error");
  throw error;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
