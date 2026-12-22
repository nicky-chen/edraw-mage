import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-boolean-"));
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
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    await p.route(
      "**/ipc/doc_new",
      async (route) => {
        await gate;
        await route.continue();
      },
      { times: 1 },
    );
    await button("新建").click();
    await p.getByText("正在准备画布…").waitFor();
    assert.equal(await p.locator("[data-canvas=page]").count(), 0);
    await p.getByRole("tab", { name: "符号", exact: true }).click();
    await p.locator("[data-symbol-tools] button").first().click();
    release();
    await p.locator("[data-canvas=page]").waitFor();
    assert.equal(
      await p.locator("[data-symbol-tools] button").first().getAttribute("aria-pressed"),
      "true",
    );
    await p.getByRole("tab", { name: "未命名文档", exact: true }).waitFor();
    const figures = p.locator("[data-canvas=page] g[data-element-id]");
    await p.getByRole("tab", { name: "符号", exact: true }).click();
    const scene = () => call("scene_get", { zoom: 1 });
    const act = async (name, cmd) => {
      const response = p.waitForResponse((r) => r.url().endsWith("/" + cmd));
      await button(name).click();
      assert((await response).ok());
      return scene();
    };
    const draw = async (index, x, y, w, h) => {
      if (index !== 0) await p.locator("[data-symbol-tools] button").nth(index).click();
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + w, y + h, { steps: 8 });
      await p.locator("[data-canvas=draw-preview]").waitFor();
      const saved = p.waitForResponse((r) => r.url().endsWith("/element_insert"));
      await p.mouse.up();
      assert((await saved).ok());
    };
    await draw(0, 550, 350, 170, 170);
    await figures.first().waitFor();
    assert(await button("联合").isDisabled());
    await draw(5, 590, 370, 170, 170);
    await figures.nth(1).waitFor();
    const before = await scene();
    const all = async () => {
      const pressed = p.waitForResponse((r) => r.url().endsWith("/selection_all"));
      await p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
      assert((await pressed).ok());
    };
    for (const [name, count] of [
      ["联合", 1],
      ["相交", 1],
      ["剪裁顶层", 1],
      ["剪除底层", 1],
      ["拆分", 3],
      ["合并", 1],
    ]) {
      await all();
      const result = await act(name, "arrange");
      assert.equal(result.items.length, count, name);
      assert.equal(result.selection.ids.length, count, name);
      assert(
        result.items.every(
          (el) => el.kind === "shape" && !el.shape && !el.stencil && el.path.includes("Z"),
        ),
        name,
      );
      if (name === "拆分") await snap("split120");
      if (name === "合并") {
        await snap("xor120");
        final = result.items[0].path;
        assert.equal(final.split("M").length, 3);
      }
      const back = await act("撤销", "undo");
      assert.deepEqual(back.items, before.items);
    }
    const redone = await act("重做", "redo");
    assert.equal(redone.items[0].path, final);
    assert.equal(errors.length, 0);
    console.log("六种路径运算、选中结果、逐项撤销与重做通过");
  });
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
    await p.locator("[data-canvas=page] g[data-element-id]").first().waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).items[0].path, final);
    console.log("重启回读复合路径通过");
  });
} catch (error) {
  await snap("boolean-error");
  throw error;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
