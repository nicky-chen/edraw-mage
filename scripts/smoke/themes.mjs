import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const [lang, width] of [
    ["zh", 1454],
    ["zh-TW", 960],
    ["en", 595],
  ]) {
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const doc = await call("doc_new_from_template", { template: "mind_tree", zoom: 1 });
      const labels = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width, height: 800 },
      });
      p.setDefaultTimeout(6000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const b = (name, parent = p) => parent.getByRole("button", { name, exact: true });
      const popup = p.getByRole("dialog", { name: labels.studio.tryTheme });
      const scene = () => call("scene_get", { zoom: 1 });
      const response = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.getByRole("tab", { name: labels.tabs.design, exact: true }).click();
      const open = () => b(labels.studio.tryTheme).click();
      const settle = () => popup.locator('[aria-busy="false"]').waitFor();
      const choose = async (id) => {
        await popup.locator('[data-theme-choice="' + id + '"]').click();
        await settle();
      };
      await open();
      await choose("business");
      await b(labels.studio.keepTheme, popup).click();
      await popup.locator('[data-theme-choice="business"]').focus();
      await p.keyboard.press("ArrowDown");
      await settle();
      assert.equal(
        await popup.locator('[data-theme-choice="fresh"]').getAttribute("aria-pressed"),
        "true",
      );
      const papers = popup.locator("[data-color-paper] > svg");
      assert.equal(await papers.count(), 2);
      assert(
        await popup.evaluate(
          (el) => el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        ),
      );
      assert(
        await papers.evaluateAll((els) =>
          els.every((el) => {
            const r = el.getBoundingClientRect();
            return (
              r.width > 100 && r.height > 90 && r.right <= innerWidth && r.bottom <= innerHeight
            );
          }),
        ),
      );
      if (process.env.EM_SHOTS)
        await p.screenshot({
          animations: "disabled",
          path: join(process.env.EM_SHOTS, "theme-" + lang + ".png"),
        });
      await b(labels.studio.restorePaper, popup).click();
      await p.keyboard.press("Escape");
      await popup.waitFor({ state: "hidden" });
      const original = await scene();
      assert.deepEqual(original.items, doc.items);
      assert.deepEqual(original.history, doc.history);
      const command = p.getByRole("searchbox", { name: labels.qat.searchPlaceholder });
      await command.fill(labels.studio.tryTheme);
      await p.getByRole("option").filter({ hasText: labels.studio.tryTheme }).first().waitFor();
      await command.press("Enter");
      await choose("violet");
      const prepared = response("theme_preview");
      await popup.getByRole("combobox").selectOption("1");
      const preview = await (await prepared).json();
      await settle();
      const applied = response("theme_apply");
      await b(labels.common.apply, popup).click();
      const next = await (await applied).json();
      assert.deepEqual(next.items, preview.items);
      assert.equal(next.history.undo.length, (original.history?.undo.length ?? 0) + 1);
      const undone = response("undo");
      await b(labels.qat.undo).first().click();
      assert.deepEqual((await (await undone).json()).items, doc.items);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, width, "主题试色、对照、关闭、应用和撤销通过");
    });
  }
} finally {
  await browser.close();
}
