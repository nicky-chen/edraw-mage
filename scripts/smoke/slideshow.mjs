import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-deck-"));
const db = join(dir, "slides.db");
const browser = await launchSmokeBrowser();
try {
  await withBridge(
    db,
    async (call, url) => {
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      await useSvgFixture(call);
      const { doc } = await run("doc_new", { title: "放映回归" });
      for (const [index, name] of ["甲", "乙", "丙"].entries()) {
        if (index) await run("page", { action: { kind: "add" } });
        await run("page", { action: { kind: "rename", index, name } });
        await run("element_insert", {
          shape: "rectangle",
          x: 350,
          y: 250,
          width: 80,
          height: 60,
          exact: true,
        });
      }
      await run("page", { action: { kind: "switch", index: 1 } });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 800 } });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(7000);
      const button = (name, root = p) => root.getByRole("button", { name, exact: true });
      const show = p.locator("[data-slideshow]");
      const stage = p.locator("[data-slideshow-stage]");
      const slide = p.locator('[data-canvas="slide"]');
      const bar = p.locator("[data-slideshow-toolbar]");
      const check = async (name, count) => {
        await bar.getByText(name, { exact: true }).waitFor();
        assert.equal(await bar.locator("[data-slideshow-counter]").textContent(), count);
        const box = await bar.boundingBox();
        assert(box.x >= 0 && box.x + box.width <= 1101);
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      await p.locator('[data-canvas="content"] [data-element-id]').first().click();
      await p.getByRole("tab", { name: "视图", exact: true }).click();
      const before = await run("scene_get");
      assert.equal(before.page.index, 1);
      assert.equal(before.selection.ids.length, 1);
      const zoom = await p.locator("input.status-zoom").inputValue();
      const exit = async () => {
        await p.keyboard.press("Escape");
        await show.waitFor({ state: "detached" });
        const after = await run("scene_get");
        assert.deepEqual(after.items, before.items);
        assert.deepEqual(after.selection, before.selection);
        assert.deepEqual(after.history, before.history);
        assert.deepEqual(after.page, before.page);
        assert.equal(await p.locator("input.status-zoom").inputValue(), zoom);
      };
      const exported = [];
      p.on("request", (r) => {
        if (r.url().endsWith("/ipc/export_svg")) exported.push(r.postDataJSON().req.page);
      });
      const download = async (pages) => {
        exported.length = 0;
        const ready = p.waitForEvent("download", { timeout: 15000 });
        await button("导出PPT", bar).click();
        const file = await ready;
        const dest = join(dir, "deck.pptx");
        await file.saveAs(dest);
        const zip = await JSZip.loadAsync(readFileSync(dest));
        assert.equal(zip.file(/^ppt\/slides\/slide\d+\.xml$/).length, pages.length);
        assert.deepEqual(exported, pages);
      };
      await button("从首页开始").click();
      await check("甲", "1 / 3");
      const initial = await slide.boundingBox();
      await button("缩小", bar).click();
      assert((await slide.boundingBox()).width < initial.width);
      await button("适应视图", bar).click();
      for (let i = 0; i < 3; i++) await button("放大", bar).click();
      assert((await slide.boundingBox()).width > initial.width * 1.9);
      const top = await stage.evaluate((el) => el.scrollTop);
      assert(top > 30);
      await p.mouse.move(500, 300);
      await p.mouse.down();
      await p.mouse.move(500, 350, { steps: 5 });
      await p.mouse.up();
      assert((await stage.evaluate((el) => el.scrollTop)) < top - 30);
      await check("甲", "1 / 3");
      await button("循环播放", bar).click();
      await button("上一页", bar).click();
      await check("丙", "3 / 3");
      assert.equal(await slide.locator("animate[attributeName=viewBox][from]").count(), 0);
      assert(await slide.evaluate((el) => el.viewBox.animVal.width === el.viewBox.baseVal.width));
      assert.equal((await slide.boundingBox()).width, initial.width);
      await bar.getByRole("combobox", { name: "间隔" }).selectOption("1");
      await button("自动播放", bar).click();
      await check("甲", "1 / 3");
      await button("自动播放", bar).click();
      await download([0, 1, 2]);
      await exit();
      await button("从当前页开始").click();
      await check("乙", "1 / 2");
      await p.keyboard.press("ArrowRight");
      await check("丙", "2 / 2");
      await download([1, 2]);
      await exit();
      await button("自定义幻灯片").click();
      const dialog = p.getByRole("dialog", { name: "自定义幻灯片" });
      await dialog.getByRole("textbox").fill("丙甲");
      await dialog.getByRole("checkbox").nth(1).uncheck();
      await button("上移 丙", dialog).click();
      await button("上移 丙", dialog).click();
      await button("保存", dialog).click();
      await button("放映 丙甲", dialog).click();
      await check("丙", "1 / 2");
      await download([2, 0]);
      await button("下一页", bar).click();
      await check("甲", "2 / 2");
      await exit();
      assert.deepEqual(errors, []);
      await p.close();
    },
    undefined,
    90000,
  );
  await withBridge(db, async (call) => {
    const loaded = await call("doc_restore", { zoom: 1 });
    assert.equal(loaded.page.index, 1);
    assert.deepEqual(loaded.slideshows.find((plan) => plan.name === "丙甲").pages, [2, 0]);
  });
  console.log("首页、当前页、自定义放映顺序、循环、缩放拖动、图片幻灯片导出、退出与重启通过");
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
