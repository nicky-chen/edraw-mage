import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const zh = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8"));
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
  p.setDefaultTimeout(4500);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await withBridge(":memory:", async (call, url) => {
    const { categories } = await call("template_catalog", { zoom: 1 });
    await useSvgFixture(call);
    await p.goto(url);
    const tips = new Map();
    let count = 0,
      total = 0;
    for (const category of categories.filter((c) => c.id !== "featured")) {
      for (const sub of category.subcategories.filter((s) => s.id !== "all")) {
        const chart = category.id === "chart" && sub.id !== "gantt";
        count++;
        for (const template of sub.templates) {
          await p
            .getByRole("button", { name: zh.start.category[category.id], exact: true })
            .first()
            .click();
          await p
            .getByRole("button", { name: new RegExp("^" + zh.start.sub[sub.id] + "( NEW)?$") })
            .first()
            .click();
          const response = p.waitForResponse((r) => r.url().endsWith("/doc_new_from_template"));
          await p
            .getByRole("button", { name: zh.template[template.id], exact: true })
            .last()
            .click();
          const scene = await (await response).json();
          assert.deepEqual(scene.doc.workspace, {
            category: category.id,
            subcategory: sub.id,
            template: template.id,
          });
          const guide = p.locator("[data-editor-panel=guide]");
          await guide.waitFor();
          assert.equal(
            await guide.locator("h3").textContent(),
            chart ? "常用图表" : zh.start.sub[sub.id],
          );
          assert(scene.items.length > 0);
          if (chart) {
            assert.equal(scene.items.filter((i) => i.kind === "image").length, 1);
            await p.locator("[data-element-id] image").waitFor();
            await guide.getByRole("button", { name: zh.start.sub[sub.id], exact: true }).waitFor();
          } else {
            const palette = p.locator('[data-library="workspace"] [draggable=true]');
            await palette.first().waitFor();
            assert.equal(await palette.count(), 8, sub.id);
            await guide.locator("li button").first().click();
            const text = await guide.locator("li p").first().textContent();
            assert(text.length > 12 && !text.includes("guide."), sub.id);
            assert(
              !tips.has(text) || tips.get(text) === sub.id,
              sub.id + " shares instructions with " + tips.get(text),
            );
            tips.set(text, sub.id);
            assert((await guide.locator("li div button").count()) > 0, sub.id);
            await guide.getByRole("searchbox").fill(text.slice(0, 6));
            assert.equal(
              await guide.locator("li button").first().textContent(),
              zh.start.sub[sub.id],
            );
            await guide.getByRole("searchbox").fill("");
          }
          total++;
          await p.getByRole("tab", { name: "首页", exact: true }).click();
        }
      }
      console.log(category.id, total);
    }
    assert.deepEqual(errors, []);
    assert.equal(tips.size, 36);
    console.log("catalog OK", count, "subcategories", total, "templates");
  });
} finally {
  await browser.close();
}
