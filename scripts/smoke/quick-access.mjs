import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const dir = mkdtempSync(join(tmpdir(), "em-quick-"));
try {
  for (const language of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    const db = join(dir, language + ".db");
    for (const reopen of [false, true]) {
      await withBridge(db, async (call, url) => {
        const page = await browser.newPage({
          locale: language === "zh" ? "zh-CN" : language,
          viewport: { width: 1100, height: 700 },
        });
        page.setDefaultTimeout(8000);
        const before = await call(reopen ? "doc_restore" : "doc_new", {
          zoom: 1,
          title: "Toolbar",
        });
        const role = (kind, name, root = page) => root.getByRole(kind, { name, exact: true });
        const bar = role("group", t.qat.quick);
        const button = (name) => role("button", name, bar);
        const custom = button(t.qat.customizeQuick);
        const menu = role("menu", t.qat.customizeQuick);
        const check = async (name, checked) => {
          await custom.click();
          const entry = role("menuitemcheckbox", name, menu);
          assert.equal(await entry.getAttribute("aria-checked"), String(checked));
          const saved = page.waitForResponse((r) => r.url().endsWith("/view_preferences"));
          await entry.click();
          assert((await saved).ok());
          assert(await custom.evaluate((el) => el === document.activeElement));
        };
        await page.goto(url);
        await page.locator('[data-doc-id="' + before.doc.id + '"]').click();
        await custom.waitFor();
        if (!reopen) {
          const save = button(t.qat.save);
          await save.click({button:"right"});
          await menu.waitFor();
          await page.keyboard.press("Escape");
          await save.press("Shift+F10");
          await menu.waitFor();
          await page.keyboard.press("Escape");
          await custom.press("Enter");
          await menu.waitFor();
          await page.keyboard.press("Escape");
          assert(await custom.evaluate((el) => el === document.activeElement));
          for (const name of [
            t.qat.fileMenu.open,
            t.ribbon.historyVersions,
            t.ribbon.find,
            t.ribbon.slideshowFromCurrent,
            t.qat.fileMenu.new,
            t.qat.fileMenu.saveAs,
            t.qat.fileMenu.print,
          ]) {
            await check(name, false);
            assert(await button(name).isEnabled());
          }
          for (const width of [1454, 1280, 1200, 1100, 1024, 991, 960, 720, 640]) {
            await page.setViewportSize({ width, height: width === 1454 ? 902 : 700 });
            const bounds = await page
              .locator(".editor-commands")
              .evaluate((el) => [el.clientWidth, el.scrollWidth]);
            assert(bounds[1] <= bounds[0] + 1, JSON.stringify({ language, width, bounds }));
          }
          await check(t.qat.undo, true);
          await check(t.qat.save, true);
          await check(t.qat.belowRibbon, false);
          await role("button", t.qat.collapseRibbon).click();
        } else {
          for (const name of [t.qat.fileMenu.new, t.qat.fileMenu.saveAs, t.qat.fileMenu.print]) {
            assert(await button(name).isEnabled());
          }
          await button(t.ribbon.find).click();
          const dialog = role("dialog", t.ribbon.find);
          await dialog.waitFor();
          await role("button", t.common.close, dialog).click();
          await dialog.waitFor({ state: "hidden" });
        }
        assert.equal(await bar.getAttribute("data-quick-access"), "below");
        assert.equal(await button(t.qat.undo).count(), 0);
        assert.equal(await button(t.qat.moreSaveOptions).count(), 0);
        assert(await button(t.qat.redo).isDisabled());
        if (reopen) {
          await custom.click();
          await role("menuitem", t.qat.resetQuick, menu).click();
          assert(await custom.evaluate((el) => el === document.activeElement));
          assert.equal(await bar.getAttribute("data-quick-access"), "top");
          assert(await button(t.qat.save).isVisible());
          assert.equal(await button(t.ribbon.find).count(), 0);
          assert.equal(await button(t.qat.fileMenu.print).count(), 0);
        }
        const after = await call("scene_get", { zoom: 1 });
        assert.deepEqual(after.history, before.history);
        assert.deepEqual(after.items, before.items);
        await page.close();
      });
    }
    console.log(language, "快速访问设置、九档宽度、缩起、换行、重启、查找与还原通过");
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
