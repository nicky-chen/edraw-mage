import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const lang of ["zh", "en", "zh-TW"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json"));
    await withBridge(":memory:", async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "Flow" });
      const line = await run("connector_insert", {
        start: { x: 150, y: 260 },
        end: { x: 330, y: 260 },
        connector: "straight",
      });
      const page = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1454, height: 922 },
      });
      page.setDefaultTimeout(6000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const gpu = process.env.EM_NATIVE === "1"
        ? page.locator('canvas[data-native-canvas="gpu"][data-current="true"]')
        : null;
      const open = async () => {
        // 等选择或窗口变化后的原生帧落定，避免重载打断 WebKit 在途的绘图请求。
        if (page.url() !== "about:blank") await gpu?.waitFor();
        await page.goto(url);
        await page.locator('[data-doc-id="' + doc.id + '"]').click();
        await page.locator("[data-canvas-viewport]").waitFor();
        await gpu?.waitFor();
      };
      await open();
      const dialog = page.getByRole("dialog", { name: t.flowSettings.title });
      const choose = async (...values) => {
        for (const value of values)
          await dialog.locator('[data-flow-choice="' + value + '"]').click();
      };
      const press = (name) => dialog.getByRole("button", { name, exact: true }).click();
      const setup = page.locator("[data-selection-tools] [data-flow-settings]");
      const paths = page.locator('[data-canvas="related-paths"]');
      const heads = paths.locator("[data-flow-head]");
      const search = page.locator("[data-command-search]");
      await search.fill(t.flowSettings.title);
      await page.locator('[role=option][id$="view.flowSettings"]').click();
      await dialog.waitFor();
      await press(t.common.cancel);
      await setup.click();
      await choose("arrow", "medium", "reverse", "fast", "selection");
      await dialog.getByRole("checkbox", { name: t.flowSettings.enable }).check();
      await dialog.getByRole("checkbox", { name: t.flowSettings.startup }).check();
      await dialog.locator("[data-flow-color]").click();
      await dialog.getByRole("menuitem", { name: t.color.pickerTitle }).click();
      const picker = page.getByRole("dialog", { name: t.color.pickerTitle });
      await picker.waitFor();
      await page.keyboard.press("Escape");
      await picker.waitFor({ state: "detached" });
      await dialog.waitFor();
      const chip = dialog.locator("[data-palette-chip]").nth(4);
      const color = await chip.getAttribute("title");
      await chip.click();
      await press(t.common.confirm);
      await heads.first().waitFor();
      assert.equal(await heads.count(), 2);
      const head = heads.first();
      assert.equal(await head.locator("path").getAttribute("fill"), color);
      assert.equal(await head.locator("animateMotion").getAttribute("dur"), "0.8s");
      assert.equal(await head.locator("animateMotion").getAttribute("keyPoints"), "1;0");
      const check = await heads.evaluateAll(async (items) => {
        const frame = () =>
          items.map((el) => {
            const m = el.querySelector("path").getScreenCTM();
            return { x: m.e, dir: m.a };
          });
        const start = frame();
        await new Promise((r) => setTimeout(r, 90));
        return [start, frame()];
      });
      console.log(lang, check);
      assert(check[0].every((h) => h.dir < 0));
      assert(Math.abs(check[0][0].x - check[0][1].x) > 5);
      assert(check[1].some((h, i) => h.x < check[0][i].x));
      await setup.click();
      await choose("dot", "dense", "forward", "slow");
      await press(t.common.confirm);
      await paths.locator("circle").first().waitFor();
      assert.equal(await heads.count(), 4);
      assert.equal(await heads.first().locator("animateMotion").getAttribute("dur"), "3.2s");
      await setup.click();
      await choose("ants", "normal");
      await press(t.common.confirm);
      const ants = paths.locator(".flow-direction");
      await ants.waitFor({ state: "attached" });
      assert.equal(await heads.count(), 0);
      const motion = () => ants.evaluate((el) => getComputedStyle(el).strokeDashoffset);
      const start = await motion();
      await page.waitForTimeout(100);
      assert.notEqual(await motion(), start);
      await page.emulateMedia({ reducedMotion: "reduce" });
      assert.equal(
        await paths.locator(".flow-static").evaluate((el) => getComputedStyle(el).display),
        "inline",
      );
      assert.equal(await ants.evaluate((el) => getComputedStyle(el.parentElement).display), "none");
      await page.emulateMedia({ reducedMotion: "no-preference" });
      assert.deepEqual((await run("scene_get")).history, line.history);
      await page.keyboard.press("Escape");
      await paths.waitFor({ state: "detached" });
      await open();
      assert.equal(await paths.count(), 0);
      await page.keyboard.press(mod + "+a");
      await ants.waitFor({ state: "attached" });
      await page.getByRole("tab", { name: t.tabs.view, exact: true }).click();
      const view = page.locator(".view-more [data-flow-settings]");
      await view.click();
      await press(t.settings.reset);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await ants.count(), 1);
      await page.setViewportSize({ width: 594, height: 650 });
      await view.click();
      await press(t.settings.reset);
      await dialog.getByRole("checkbox", { name: t.flowSettings.enable }).check();
      await press(t.common.confirm);
      await heads.first().waitFor();
      assert.equal(await heads.count(), 1);
      assert.equal(await paths.locator(".flow-direction").count(), 1);
      await page.keyboard.press("Escape");
      await page.waitForTimeout(100);
      assert.equal(await heads.count(), 1);
      await open();
      assert.equal(await paths.count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }
} finally {
  await browser.close();
}
