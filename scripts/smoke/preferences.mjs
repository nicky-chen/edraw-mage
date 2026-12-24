import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-preferences-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
try {
  for (const first of [true, false]) {
    await withBridge(db, async (call, url) => {
      const page = await browser.newPage({ locale: "zh-CN" });
      try {
        if (first) {
          await page.addInitScript(() => {
            localStorage.setItem("start.favoriteTemplates", JSON.stringify(["order"]));
            localStorage.setItem("start.recentTemplates", JSON.stringify(["leave", "order"]));
            localStorage.setItem("language", "en");
            localStorage.setItem("editor.rulerUnit", "cm");
            localStorage.setItem("editor.otherWindow", "untouched");
          });
        }
        await page.goto(url);
        await page.locator('html[lang="en"] #root > *').first().waitFor({ state: "attached" });
        const rows = new Map(await call("view_preferences", { edits: [] }));
        assert.deepEqual(JSON.parse(rows.get("start.favoriteTemplates")), first ? ["order"] : []);
        assert.deepEqual(
          JSON.parse(rows.get("start.recentTemplates")),
          first ? ["leave", "order"] : ["order", "leave"],
        );
        assert.equal(rows.get("language"), "en");
        assert.equal(rows.get("editor.rulerUnit"), "cm");
        assert(!rows.has("editor.otherWindow"));
        assert.deepEqual(
          await page.evaluate(() => [
            localStorage.getItem("language"),
            localStorage.getItem("editor.rulerUnit"),
            localStorage.getItem("editor.otherWindow"),
          ]),
          [null, null, first ? "untouched" : null],
        );
        if (first) {
          const order = page.locator('button[data-template="order"]').first();
          await order.hover();
          const write = async (key, action) => {
            const pending = page.waitForResponse(
              (r) =>
                r.url().endsWith("/ipc/view_preferences") &&
                r
                  .request()
                  .postDataJSON()
                  .req.edits.some(([name]) => name === key),
            );
            await action();
            assert((await pending).ok(), key);
          };
          await write("start.favoriteTemplates", () =>
            order.locator("..").locator("[data-star]").click(),
          );
          await write("start.recentTemplates", () => order.click());
          await page.locator("[data-canvas=page]").waitFor();
        }
      } finally {
        await page.close();
      }
    });
  }
  console.log("旧版偏好迁移、无关键隔离、重启联调桥与新浏览器上下文读取 SQLite 通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
