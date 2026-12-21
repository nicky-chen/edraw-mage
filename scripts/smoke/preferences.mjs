import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-preferences-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const first of [true, false]) {
    await withBridge(db, async (call, url) => {
      const page = await browser.newPage({ locale: "zh-CN" });
      try {
        if (first) {
          await page.addInitScript(() => {
            localStorage.setItem("language", "en");
            localStorage.setItem("editor.rulerUnit", "cm");
            localStorage.setItem("editor.otherWindow", "untouched");
          });
        }
        await page.goto(url);
        await page.locator('html[lang="en"] #root > *').first().waitFor({ state: "attached" });
        const rows = new Map(await call("view_preferences", { edits: [] }));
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
