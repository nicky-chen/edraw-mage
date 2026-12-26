import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const [lang, width, height] of [
    ["zh", 1440, 900],
    ["zh-TW", 960, 620],
    ["en", 595, 485],
  ]) {
    await withBridge(":memory:", async (call, url) => {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      await useSvgFixture(call);
      const original = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width, height },
      });
      const errors = [];
      p.on("pageerror", (error) => errors.push(error.message));
      p.setDefaultTimeout(5000);
      const panel = p.locator("[data-page-inspector]");
      const button = (name, scope = panel) => scope.getByRole("button", { name, exact: true });
      const menu = p.locator('.ribbon-popup[role="menu"]');
      const radio = (name) => menu.getByRole("menuitemradio", { name, exact: true });
      const scene = () => call("scene_get", { zoom: 1 });
      const change = async (action, command = "page") => {
        const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + command));
        await action();
        assert((await response).ok());
        return scene();
      };
      const undo = () => change(() => button(t.qat.undo, p).first().click(), "undo");
      const inside = async (item) => {
        await item.waitFor();
        const b = await item.boundingBox();
        assert(
          b.x >= -1 && b.y >= -1 && b.x + b.width <= width + 1 && b.y + b.height <= height + 1,
          JSON.stringify(b),
        );
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + original.doc.id + '"]').click();
      const style = button(
        t.panel.style,
        p.getByRole("navigation").filter({ has: button(t.rail.manageRight, p) }),
      );
      if ((await style.getAttribute("aria-pressed")) !== "true") await style.click();
      await panel.waitFor();
      assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      assert.equal(await panel.locator("[data-search-command]").count(), 0);
      for (const key of ["bgImage", "watermark", "pageNumber", "date"]) {
        const trigger = button(t.ribbon[key]);
        await trigger.click();
        await inside(menu);
        await p.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        assert(await trigger.evaluate((el) => el === document.activeElement), key);
      }
      await button(t.studio.tryTheme).click();
      const theme = p.getByRole("dialog", { name: t.studio.tryTheme });
      await theme.waitFor();
      await p.keyboard.press("Escape");
      await theme.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).history, original.history);
      const clear = button(t.ribbon.menu.noBackground);
      const color = panel.locator('input[type="color"]');
      const painted = await change(() => color.fill("#345678"));
      assert.equal(painted.page.background.toLowerCase(), "#345678");
      assert.equal((await change(() => clear.click())).page.background, null);
      assert(await clear.isDisabled());
      await undo();
      await undo();
      await button(t.ribbon.bgImage).click();
      const chooser = p.waitForEvent("filechooser");
      await menu.getByRole("menuitem", { name: t.ribbon.backgroundImage.pick }).click();
      const selected = await chooser;
      const added = await change(() =>
        selected.setFiles({
          name: "paper.svg",
          mimeType: "image/svg+xml",
          buffer: Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="25" height="25"><rect width="25" height="25"/></svg>',
          ),
        }),
      );
      assert.equal(added.page.background_image.fit, "stretch");
      await button(t.ribbon.bgImage).click();
      const tiled = await change(() => radio(t.ribbon.backgroundImage.tile).click());
      assert.equal(tiled.page.background_image.fit, "tile");
      await button(t.ribbon.bgImage).click();
      const cleared = await change(() =>
        menu.getByRole("menuitem", { name: t.ribbon.backgroundImage.remove }).click(),
      );
      assert(!cleared.page.background_image);
      assert.deepEqual((await undo()).page.background_image, tiled.page.background_image);
      await undo();
      await undo();
      await button(t.ribbon.watermark).click();
      const draft = t.ribbon.watermarkMenu.presets.draft;
      assert.equal((await change(() => radio(draft).click())).page.watermark.text, draft);
      await undo();
      for (const [key, field, label, value] of [
        ["pageNumber", "number", "1/1", "total"],
        ["date", "date", t.fields.created, "created"],
      ]) {
        await button(t.ribbon[key]).click();
        const row = menu.getByRole("menuitem", { name: t.fields[field], exact: true });
        await row.press("ArrowRight");
        const item = radio(label);
        await inside(item);
        const result = await change(() => item.click());
        assert.equal(result.page.fields[field], value);
        await undo();
      }
      const restored = await scene();
      assert.deepEqual(restored.page, original.page);
      assert.deepEqual(restored.items, original.items);
      assert.deepEqual(restored.history.undo, original.history.undo);
      await p.locator("[data-canvas-viewport]").focus();
      await p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
      await panel.waitFor({ state: "hidden" });
      await p.keyboard.press("Escape");
      await panel.waitFor();
      const guide = p.locator('[data-editor-panel="guide"]');
      const right = p.getByRole("navigation").filter({ has: button(t.rail.manageRight, p) });
      await button(t.panel.guide, right).click();
      await guide.waitFor();
      const home = button(t.panel.home, guide);
      if (original.doc.workspace) await home.click();
      const search = guide.getByRole("searchbox");
      await search.fill(t.ribbon.watermark);
      await button(t.ribbon.groups.pageSetup, guide).click();
      const topics = t.guide.pages;
      const list = guide.locator("li > button");
      assert.deepEqual(
        await list.allTextContents(),
        Object.values(topics).map((topic) => topic.title),
      );
      await search.fill(t.ribbon.watermark);
      assert.equal(await list.count(), 1);
      await search.fill("");
      await button(topics.manage.title, guide).click();
      const preview = button(t.ribbon.pagePreview, guide);
      await preview.click();
      assert.equal(await preview.getAttribute("aria-pressed"), "true");
      await preview.click();
      await button(topics.layout.title, guide).click();
      await button(t.tabs.design, guide).click();
      await p.locator('[data-ribbon-tab="design"]').waitFor();
      for (const [key, title] of [
        ["view", t.ribbon.view.gridAndMargins],
        ["layers", t.layer.title],
        ["watermark", t.editor.watermarkDialog.title],
      ]) {
        await button(topics[key].title, guide).click();
        await guide.locator("li div button").click();
        const settings = p.getByRole("dialog", { name: title, exact: true });
        await settings.waitFor();
        // 图层是非模态浮窗，只有焦点在窗内时才接管 Esc。
        if (key === "layers") await button(t.common.close, settings).focus();
        await p.keyboard.press("Escape");
        await settings.waitFor({ state: "hidden" });
      }
      await home.click();
      await button(t.ribbon.groups.pageSetup, guide).waitFor();
      assert.deepEqual((await scene()).history, restored.history);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, width, "侧栏页面、背景、主题、水印、页码、日期、焦点与撤销通过");
    });
  }
} finally {
  await browser.close();
}
