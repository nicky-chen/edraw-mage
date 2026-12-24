import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-path-"));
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
    const anchors = p.locator('[data-part="anchor"]');
    const waitN = async (n) => {
      await p.waitForFunction(
        (n) => document.querySelectorAll("[data-part=anchor]").length === n,
        n,
        { timeout: 4000 },
      );
    };
    const pos = async (loc) => {
      const b = await loc.boundingBox();
      return [b.x + b.width / 2, b.y + b.height / 2];
    };
    const drag = async (x, y, dx, dy) => {
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + dx, y + dy, { steps: 6 });
      await p.mouse.up();
    };
    const commit = async (fn) => {
      const result = p.waitForResponse(
        (r) => r.url().endsWith("/path_edit") && r.request().postDataJSON().req.commit,
      );
      const load = p.waitForResponse((r) => r.url().endsWith("/scene_get"));
      await fn();
      assert((await result).ok());
      assert((await load).ok());
      return (await scene()).items;
    };
    await button("钢笔工具").click();
    await p.mouse.click(510, 410);
    await drag(640, 320, 60, 20);
    await p.mouse.click(800, 410);
    await p.mouse.click(680, 560);
    await waitN(4);
    await p.keyboard.press("Backspace");
    await waitN(3);
    assert.equal((await scene()).items.length, 0);
    const [original] = await commit(() => anchors.first().click());
    assert(original.path.includes("C") && original.path.includes("Z"));
    await button("添加锚点").click();
    await waitN(3);
    const [added] = await commit(() => p.mouse.click(650, 410));
    await waitN(4);
    assert.notEqual(added.path, original.path);
    await button("转换锚点类型").click();
    await waitN(4);
    const [smooth] = await commit(() => anchors.nth(3).click());
    assert.notEqual(smooth.path, added.path);
    await button("移动锚点").click();
    await waitN(4);
    const [moved] = await commit(async () => drag(...(await pos(anchors.nth(3))), 10, 140));
    assert.notEqual(moved.path, smooth.path);
    await snap("path122");
    const [curved] = await commit(async () =>
      drag(...(await pos(p.locator('[data-part=outgoing][data-index="3"]'))), 20, -30),
    );
    assert.notEqual(curved.path, moved.path);
    await button("删除锚点").click();
    await waitN(4);
    await commit(() => anchors.nth(3).click());
    await waitN(3);
    for (const prior of [curved, moved, smooth, added, original]) {
      const back = p.waitForResponse((r) => r.url().endsWith("/undo"));
      await button("撤销").click();
      assert((await back).ok());
      assert.equal((await scene()).items[0].path, prior.path);
    }
    final = original.path;
    await button("钢笔工具").click();
    await p.mouse.click(610, 640);
    await p.mouse.click(790, 610);
    await waitN(2);
    const open = await commit(() => p.keyboard.press("Enter"));
    assert.equal(open.length, 2);
    assert(!open[1].path.includes("Z"));
    assert(!open[1].fill);
    await button("钢笔工具").click();
    await p.mouse.click(500, 500);
    await p.mouse.click(720, 530);
    await waitN(2);
    assert(await p.locator("[data-canvas-viewport]").evaluate(el => el === document.activeElement));
    await p.keyboard.press("Escape");
    await waitN(0);
    assert.equal(await p.locator("[data-path-tool]").count(), 0);
    assert.equal((await scene()).items.length, 2);
    await button("钢笔工具").click();
    await p.mouse.click(600, 680);
    const double = await commit(() => p.mouse.dblclick(740, 690));
    assert.equal(double.length, 3);
    assert.equal(double[2].path.split("L").length, 2);
    assert.deepEqual(errors, []);
    console.log("钢笔闭合与开放、退格、Esc、双击、四种锚点与曲柄、连续撤销通过");
  });
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
    await p.locator("[data-canvas=page] g[data-element-id]").first().waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).items[0].path, final);
    console.log("重启回读钢笔路径通过");
  });
} catch (error) {
  await snap("path-error");
  throw error;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
