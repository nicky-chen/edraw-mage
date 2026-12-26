import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const browser = await launchSmokeBrowser();
try {
  for (const [lang, width] of [
    ["zh", 1454],
    ["zh-TW", 960],
    ["en", 595],
  ]) {
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const doc = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const z = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width, height: 850 },
      });
      p.setDefaultTimeout(6500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const b = (name, parent = p) => parent.getByRole("button", { name, exact: true });
      const snap = async (id) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({
            animations: "disabled",
            path: join(process.env.EM_SHOTS, "gallery-" + lang + "-" + id + ".png"),
          });
      };
      const scene = () => call("scene_get", { zoom: 1 });
      const scope = (key) => p.locator('[data-symbol-scope="' + key + '"]').click();
      const field = p.getByRole("searchbox", { name: z.library.search });
      const symbols = p.locator("aside button[data-symbol-id]");
      const status = () => p.locator("aside").getByRole("status");
      let release;
      const pending = new Promise(resolve => { release = resolve; });
      let reads = 0;
      await p.route("**/ipc/symbol_catalog", async route => {
        if (++reads === 1) {
          await pending;
          return route.abort();
        }
        await route.continue();
      });
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await field.waitFor();
      await b(z.studio.filter).click();
      assert(
        await p
          .locator(".symbol-filters")
          .evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth + 1 &&
              Array.from(el.children).every(
                (c) => c.scrollWidth <= c.clientWidth + 1 && c.scrollHeight <= c.clientHeight + 1,
              ),
          ),
      );
      await scope("used");
      await status().filter({ hasText: z.rail.loading }).waitFor();
      assert.equal(await p.getByText(z.studio.emptyUsed).count(), 0);
      release();
      const failed = p.locator("aside").getByRole("alert").filter({ hasText: z.library.catalogFailed });
      await b(z.start.retry, failed).click();
      await symbols.first().waitFor();
      assert.equal(reads, 2);
      assert.deepEqual((await scene()).history, doc.history);
      const expected = [
        ...new Set(doc.items.filter((i) => i.kind === "shape").map((i) => i.stencil ?? i.shape)),
      ];
      assert.deepEqual(
        await symbols.evaluateAll((els) => els.map((e) => e.dataset.symbolId)),
        expected,
      );
      await b(z.studio.showNames).click();
      await snap("page");
      await field.fill("K8s");
      await status().waitFor();
      await b(z.studio.allResults).click();
      assert.equal(await field.inputValue(), "K8s");
      const cluster = p.locator('aside button[data-symbol-id="container_cluster"]');
      await cluster.hover();
      await b(z.explore.pin).waitFor();
      await snap("pin");
      await b(z.explore.pin).click();
      await scope("pinned");
      await cluster.waitFor();
      assert.equal(await symbols.count(), 1);
      await cluster.press("p");
      await status().waitFor();
      assert.equal(await symbols.count(), 0);
      assert.deepEqual((await scene()).history, doc.history);
      await b(z.studio.allResults).click();
      await cluster.press("p");
      const done = p.waitForResponse((r) => r.url().endsWith("/element_insert"));
      await cluster.click();
      assert((await done).ok());
      await scope("latest");
      await cluster.waitFor();
      await scope("used");
      await cluster.waitFor();
      await field.fill("");
      assert.equal(await symbols.count(), expected.length + 1);
      await snap("used");
      await b(z.qat.undo).first().click();
      await cluster.waitFor({ state: "detached" });
      assert.deepEqual((await scene()).items, doc.items);
      await scope("pinned");
      await cluster.waitFor();
      await p.reload();
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await b(z.studio.filter).click();
      await scope("pinned");
      await cluster.waitFor();
      assert.equal(await b(z.studio.showNames).getAttribute("aria-pressed"), "true");
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, width, "图库筛选、固定、名称、插入、撤销、重开通过");
    });
  }
} finally {
  await browser.close();
}
