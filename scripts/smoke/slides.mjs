import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-slides-"));
const db = join(dir, "slides.db");
try {
  await withBridge(db, async (call, url) => {
    const browser = await launchSmokeBrowser();
    try {
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(5000);
      p.on("pageerror", (err) => {
        throw err;
      });
      const role = (role, name) => p.getByRole(role, { name, exact: true });
      const click = (name) => role("button", name).click();
      const snap = async (name) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
      };
      const scene = () => call("scene_get", { zoom: 1 });
      await p.goto(url);
      await click("订单处理流程");
      await role("tab", "视图").click();
      await click("打开幻灯片面板");
      const panel = role("region", "幻灯片");
      const play = role("button", "播放幻灯片");
      await panel.waitFor();
      assert(await play.isDisabled());
      const before = await scene();
      await snap("slides-empty");
      await click("手动创建幻灯片");
      await p.keyboard.press("Escape");
      await role("button", "手动创建幻灯片").waitFor();
      assert(await play.isDisabled());
      await click("自动创建幻灯片");
      const count = before.pages.length;
      const remove = panel.getByRole("button", { name: "删除幻灯片" });
      await remove.nth(count - 1).waitFor();
      const paper = p.locator('[data-canvas="page"]');
      const frame = async (from, to, index) => {
        const box = await paper.boundingBox();
        await click("手动创建幻灯片");
        await p.locator("[data-slide-capture]").waitFor();
        await p.mouse.move(box.x + box.width * from, box.y + box.height * from);
        await p.mouse.down();
        await p.mouse.move(box.x + box.width * to, box.y + box.height * to, { steps: 5 });
        await snap("slides-capture");
        await p.mouse.up();
        await remove.nth(index).waitFor();
      };
      await frame(0.72, 0.28, count);
      await role("combobox", "纵横比").selectOption("3:2");
      await frame(0.2, 0.65, count + 1);
      const after = await scene();
      const plan = after.slideshows.find((s) => s.regions);
      assert.equal(plan.pages.length, count + 2);
      assert.equal(after.history.undo.length, before.history.undo.length);
      assert.equal(after.items.length, before.items.length);
      const [a, b] = plan.regions.slice(-2);
      assert(Math.abs(a.width / a.height - 16 / 9) < 1e-6);
      assert(Math.abs(b.width / b.height - 1.5) < 1e-6);
      await panel.getByRole("button", { name: "上移幻灯片" }).last().click();
      await p.waitForFunction(() =>
        document.querySelector(
          'section[aria-label="幻灯片"] button[title="上移幻灯片"]:not(:disabled)',
        ),
      );
      assert.equal((await scene()).slideshows.find((s) => s.regions).regions.at(-1).wide, true);
      await snap("slides-filled");
      await play.click();
      const slide = p.locator('[data-canvas="slide"]');
      await slide.waitFor();
      for (let n = 0; n < count; n++) await p.keyboard.press("ArrowRight");
      await p.waitForFunction(
        (w) =>
          Math.abs(
            Number(document.querySelector('[data-canvas="slide"]').viewBox.baseVal.width) - w,
          ) < 0.001,
        b.width,
      );
      const settle = async (width) => p.waitForFunction((w) => {
        const view = document.querySelector('[data-canvas="slide"]').viewBox;
        return [view.animVal.width, view.baseVal.width].every((v) => Math.abs(v - w) < 0.001);
      }, width);
      await settle(b.width);
      const advance = async (key, target) => {
        await p.keyboard.press(key);
        await p.waitForFunction((w) =>
          Math.abs(document.querySelector('[data-canvas="slide"]').viewBox.baseVal.width - w) < 0.001,
        target);
      };
      await advance("ArrowRight", a.width);
      await p.waitForFunction(([a, b]) => {
        const w = document.querySelector('[data-canvas="slide"]').viewBox.animVal.width;
        return w > Math.min(a, b) + 0.001 && w < Math.max(a, b) - 0.001;
      }, [a.width, b.width]);
      await settle(a.width);
      await advance("ArrowLeft", b.width);
      await advance("ArrowRight", a.width);
      await settle(a.width);
      await p.emulateMedia({ reducedMotion: "reduce" });
      await advance("ArrowLeft", b.width);
      assert.equal(await slide.locator("animate[attributeName=viewBox][from]").count(), 0);
      await settle(b.width);
      await advance("ArrowRight", a.width);
      await settle(a.width);
      await p.emulateMedia({ reducedMotion: "no-preference" });
      await snap("slides-show");
      const controls = p.locator("[data-slideshow-toolbar]");
      const tool = (name) => controls.getByRole("button", { name, exact:true });
      const width = (await slide.boundingBox()).width;
      await tool("放大").click();
      assert((await slide.boundingBox()).width > width);
      await tool("适应视图").click();
      await tool("循环播放").click();
      await controls.getByRole("combobox", { name:"间隔" }).selectOption("1");
      await tool("自动播放").click();
      await controls.getByText("1 / " + (count + 2), { exact: true }).waitFor();
      await tool("自动播放").click();
      await p.keyboard.press("Escape");
      await slide.waitFor({ state: "detached" });
      const returned = await scene();
      assert.deepEqual(returned.items, before.items);
      assert.deepEqual(returned.selection, before.selection);
      assert.deepEqual(returned.history, before.history);
      assert.deepEqual(returned.page, before.page);
      const download = p.waitForEvent("download", { timeout: 15000 });
      await click("导出PPT");
      const file = await download;
      assert(file.suggestedFilename().endsWith(".pptx"));
      const dest = join(process.env.EM_SHOTS ?? dir, "slides.pptx");
      await file.saveAs(dest);
      const bytes = readFileSync(dest);
      assert.equal(bytes.subarray(0, 2).toString(), "PK");
      assert(bytes.includes(Buffer.from("ppt/slides/slide" + (count + 2) + ".xml")));
      await remove.first().click();
      await remove.nth(count + 1).waitFor({ state: "detached" });
      console.log("侧栏、框选取消、正反向裁剪、排序、播放、导出、删除通过", bytes.length);
    } finally {
      await browser.close();
    }
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", { zoom: 1 });
    const plan = restored.slideshows.find((s) => s.regions);
    assert.deepEqual(
      plan.regions.slice(-2).map((r) => r.wide),
      [false, true],
    );
    console.log("SQLite 重启后保留区域和顺序");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
