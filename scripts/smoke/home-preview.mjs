import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(":memory:", async (_call, url) => {
    for (const [language, width] of [["zh", 1440], ["en", 1100], ["zh-TW", 820]]) {
      const labels = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
      const p = await browser.newPage({ locale: language === "zh" ? "zh-CN" : language, viewport: { width, height: 800 } });
      p.setDefaultTimeout(6000);
      const created = [];
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("request", (r) => {
        if (r.url().endsWith("/ipc/doc_new_from_template")) created.push(r.postDataJSON().req.template);
      });
      await p.goto(url);
      const cards = p.locator("button[data-template]");
      await p.locator('button[data-template="order"]').first().waitFor();
      const first = cards.first();
      await first.hover();
      await p.locator("[data-preview]").first().click();
      const popup = p.getByRole("dialog");
      await popup.waitFor();
      const confirm = popup.getByRole("button", { name: labels.start.useTemplate, exact: true });
      await confirm.waitFor();
      assert(await popup.evaluate((n) => {
        const r = n.getBoundingClientRect();
        return r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight;
      }));
      await p.keyboard.press("ArrowRight");
      const next = await cards.nth(1).getAttribute("data-template");
      await p.getByRole("dialog", { name: labels.template[next], exact: true }).waitFor();
      if (process.env.EM_SHOTS) await p.screenshot({path:join(process.env.EM_SHOTS, "home-"+language+".png")});
      await p.keyboard.press("Escape");
      await p.waitForFunction(() => document.activeElement?.hasAttribute("data-template"));
      await p.keyboard.press("ArrowRight");
      await p.keyboard.press("Space");
      await p.getByRole("dialog", { name: labels.template[next], exact: true }).waitFor();
      assert.deepEqual(created, []);
      const opening = p.waitForResponse((r) => r.url().endsWith("/ipc/doc_new_from_template"));
      await confirm.click();
      assert((await opening).ok());
      assert.deepEqual(created, [next]);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(language, width, "模板预览与键盘通过");
    }
  });
} finally {
  await browser.close();
}
