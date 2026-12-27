// 记录本地资源响应体字节数和首次打开耗时，拒绝所有外站请求。
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(":memory:", async (call, url) => {
    await useSvgFixture(call);
    const before = await call("doc_new_from_template", { template: "order", zoom: 1 });
    for (const fail of [false, true]) {
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(9000);
      const errors = [];
      const reads = { renderChart: 0, renderFormula: 0 };
      const bytes = [];
      const assets = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.route("**/*", async (route) => {
        const u = new URL(route.request().url());
        if (u.origin !== url && /^https?:$/.test(u.protocol)) {
          errors.push(u.origin);
          return route.abort();
        }
        const key = u.pathname.match(/^\/assets\/(renderChart|renderFormula)-/)?.[1];
        if (key && ++reads[key] === 1 && fail) return route.abort();
        return route.continue();
      });
      p.on("response", (response) => {
        const path = new URL(response.url()).pathname;
        if (!path.startsWith("/assets/") || !response.ok()) return;
        assets.push(path);
        bytes.push(response.body().then((data) => data.length));
      });
      const button = (name) => p.getByRole("button", { name, exact: true });
      const close = async () => {
        await p.keyboard.press("Escape");
        await p.getByRole("dialog").waitFor({ state: "hidden" });
      };
      const measure = async (name, open) => {
        const start = performance.now();
        const index = bytes.length;
        await open();
        const ms = Math.round(performance.now() - start);
        const sizes = await Promise.all(bytes.slice(index));
        console.log(
          JSON.stringify({
            name,
            fail,
            ms,
            requests: sizes.length,
            bytes: sizes.reduce((a, b) => a + b, 0),
          }),
        );
      };
      await measure("home", async () => {
        await p.goto(url);
        await p.locator("[data-doc-id]").first().waitFor();
      });
      assert(!assets.some((path) => /\/(?:EditorView|editor-controls|editor-shared)-/.test(path)));
      await measure("editor", async () => {
        await p.locator("[data-doc-id]").first().click();
        await p.locator("[data-canvas=content] [data-element-id]").first().waitFor();
      });
      await p.getByRole("tab", { name: "插入", exact: true }).click();
      assert(
        !assets.some((path) =>
          /\/(?:FormulaDialog|formula-\w+|renderFormula|chart-graphics|renderChart|EChartForm|greek|cyrillic)-/.test(
            path,
          ),
        ),
      );
      const formula = async () => {
        await button("公式").click();
        await button("求根公式").locator("img").waitFor();
      };
      await measure("formula", formula);
      assert.equal(reads.renderChart, 0);
      await close();
      const chart = async () => {
        await button("图表更多选项").click();
        await p.getByRole("menuitem", { name: "Apache ECharts图表", exact: true }).click();
        // 22 种常规图和 6 种专用图都必须渲染成功，不能在部分缩略图加载时提前关闭。
        const samples = p.getByRole("dialog", { name: "Apache ECharts图表", exact: true })
          .getByRole("button").filter({ has: p.locator("img") });
        await samples.nth(27).waitFor();
        assert.equal(await samples.count(), 28);
        await samples.locator("img").evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
      };
      await measure("chart", chart);
      await close();
      assert.deepEqual(reads, { renderFormula: fail ? 2 : 1, renderChart: fail ? 2 : 1 });
      await formula();
      await close();
      await chart();
      await close();
      assert.deepEqual(reads, { renderFormula: fail ? 2 : 1, renderChart: fail ? 2 : 1 });
      const after = await call("scene_get", { zoom: 1 });
      assert.deepEqual(after.history, before.history);
      assert.deepEqual(after.items, before.items);
      assert.deepEqual(errors, []);
      await p.close();
    }
  });
} finally {
  await browser.close();
}
