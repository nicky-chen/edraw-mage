import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { withBridge } from "./bridge.mjs";
const browser =
  process.env.EM_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const [lang, width, height] of [
    ["zh", 1440, 900],
    ["zh-TW", 960, 620],
    ["en", 595, 485],
  ]) {
    await withBridge(":memory:", async (call, url) => {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const original = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width, height },
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(5000);
      const button = (name, scope = p) => scope.getByRole("button", { name, exact: true });
      const left = p.getByRole("navigation", { name: t.rail.nav });
      const right = p.getByRole("navigation").filter({ has: button(t.rail.manageRight) });
      const open = async (name) => {
        await button(name).click();
        const dialog = p.getByRole("dialog", { name });
        await dialog.waitFor();
        assert(
          await dialog.evaluate((el) => {
            const b = el.getBoundingClientRect();
            return (
              b.left >= -1 &&
              b.top >= -1 &&
              b.right <= innerWidth + 1 &&
              b.bottom <= innerHeight + 1 &&
              el.scrollWidth <= el.clientWidth + 1
            );
          }),
        );
        return dialog;
      };
      const toggle = async (dialog, label) =>
        dialog.getByRole("checkbox", { name: label, exact: true }).click();
      const confirm = async (dialog) => {
        const saved = p.waitForResponse(
          (r) =>
            r.url().endsWith("/ipc/view_preferences") &&
            r.request().postData()?.includes("editor.railVisibility"),
        );
        await button(t.common.confirm, dialog).click();
        assert((await saved).ok());
      };
      const tab = p.locator('[data-doc-id="' + original.doc.id + '"]');
      await p.goto(url);
      await tab.click();
      const preview = button(t.status.togglePreview);
      const choose = button(t.status.pagesMenu);
      const strip = p.getByRole("region", { name: t.ribbon.pagePreview, exact: true });
      for (const control of [preview, choose, button(t.status.addPage)]) {
        assert(await control.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.width >= 24 && el.contains(document.elementFromPoint(r.x+r.width/2, r.y+r.height/2));
        }), await control.getAttribute("aria-label"));
      }
      await choose.click();
      await p.getByRole("menu", { name: t.status.pagesMenu }).waitFor();
      assert.equal(await preview.getAttribute("aria-pressed"), "false");
      await p.keyboard.press("Escape");
      const style = button(t.panel.style, right);
      const wasOpen = await style.getAttribute("aria-pressed") === "true";
      if (!wasOpen) await style.click();
      const pane = p.locator('[data-editor-panel="style"]');
      await pane.waitFor();
      const tabs = pane.getByRole("tab");
      assert.equal(await tabs.count(), 3);
      await tabs.first().focus();
      for (const key of ["fill", "line", "shadow"]) {
        const group = pane.locator('[data-style-tab="' + key + '"]');
        await group.waitFor();
        assert(await group.locator(":disabled").count() > 0, key);
        assert(await button(t.interaction.size, pane).isEnabled());
        await p.keyboard.press("ArrowRight");
      }
      await pane.locator('[data-style-tab="fill"]').waitFor();
      const originalPane = await pane.boundingBox();
      await preview.click();
      await strip.waitFor();
      const box = await strip.boundingBox();
      assert.deepEqual(await pane.boundingBox(), originalPane);
      assert.equal(box.x + box.width, originalPane.x);
      await preview.click();
      if (!wasOpen) await style.click();
      let dialog = await open(t.rail.manageLeft);
      const boxes = dialog.getByRole("checkbox");
      assert.equal(await boxes.count(), 8);
      for (const checkbox of await boxes.all()) await checkbox.uncheck();
      assert(await button(t.common.confirm, dialog).isDisabled());
      await button(t.common.cancel, dialog).click();
      assert.equal(await left.locator("button[aria-pressed]").count(), 8);
      dialog = await open(t.rail.manageLeft);
      await toggle(dialog, t.rail.symbols);
      await toggle(dialog, t.rail.chart);
      await confirm(dialog);
      assert.equal(await left.locator("button[aria-pressed]").count(), 6);
      assert.equal(await button(t.rail.template, left).getAttribute("aria-pressed"), "true");
      dialog = await open(t.rail.manageRight);
      assert.equal(await dialog.getByRole("checkbox").count(), 5);
      await toggle(dialog, t.panel.guide);
      assert(
        await dialog.getByRole("checkbox", { name: t.panel.properties, exact: true }).isChecked(),
      );
      await toggle(dialog, t.panel.properties);
      await toggle(dialog, t.project.versions);
      await confirm(dialog);
      await button(t.project.versions, right).click();
      const versions = p.getByRole("dialog", { name: t.project.versions });
      await versions.waitFor();
      await p.keyboard.press("Escape");
      await versions.waitFor({ state: "hidden" });
      await p.reload();
      await tab.click();
      await button(t.rail.manageLeft).waitFor();
      assert.equal(await button(t.rail.symbols, left).count(), 0);
      assert.equal(await button(t.panel.guide, right).count(), 0);
      assert.equal(await button(t.panel.properties, right).count(), 0);
      await button(t.project.versions, right).waitFor();
      await button(t.panel.expand, right).click();
      assert.equal(await button(t.panel.style, right).getAttribute("aria-pressed"), "true");
      await button(t.panel.style, right).press("End");
      assert(await button(t.rail.manageRight).evaluate((el) => el === document.activeElement));
      for (const side of [t.rail.manageRight, t.rail.manageLeft]) {
        const d = await open(side);
        await button(t.rail.restore, d).click();
        await confirm(d);
      }
      assert.equal(await left.locator("button[aria-pressed]").count(), 8);
      assert.equal(await button(t.project.versions, right).count(), 0);
      assert.equal(await button(t.panel.guide, right).count(), 1);
      await button(t.panel.properties, right).waitFor();
      const prefs = new Map(await call("view_preferences", { edits: [] }));
      assert(!prefs.has("editor.railVisibility"));
      const after = await call("scene_get", { zoom: 1 });
      assert.deepEqual(after.history, original.history);
      assert.deepEqual(after.items, original.items);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, width, height, "两侧面板设置、取消、重载、键盘跳转、版本和默认值通过");
    });
  }
} finally {
  await browser.close();
}
