import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(
      ":memory:",
      async (call, url) => {
        await useSvgFixture(call);
        const { doc } = await call("doc_new", { zoom: 1, title: "Chart" });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width: lang === "zh" ? 1454 : 1100, height: lang === "zh" ? 902 : 760 },
        });
        p.setDefaultTimeout(8000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        const get = (role, name) => p.getByRole(role, { name, exact: true });
        const button = (name) => get("button", name);
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.id + '"]').click();
        const tab = get("navigation", t.rail.nav).getByRole("button", {
          name: t.rail.chart,
          exact: true,
        });
        await tab.click();
        const pane = p.locator('aside[data-pane="chart"]');
        await pane.getByRole("button", { name: "ECharts", exact: true }).click();
        const dialog = get("dialog", t.insertMenu.echarts);
        const values = get("textbox", t.insertMenu.values);
        const chart = p.locator("[data-canvas=page] g[data-element-id] image").first();
        const reopen = async (type, raw) => {
          // 等待 IPC 返回的图元和异步解码的资源都已替换，再发出双击。
          await p.waitForFunction(
            ({ type, raw }) => {
              const href = document
                .querySelector("[data-canvas=page] g[data-element-id] image")
                ?.getAttribute("href");
              if (!href) return false;
              const meta = atob(href.split(",")[1]).match(
                /<metadata id="local-chart-v1">([^<]+)</,
              )?.[1];
              if (!meta) return false;
              const spec = JSON.parse(atob(meta));
              return spec.kind === type && spec.data === raw;
            },
            { type, raw },
            { timeout: 5000 },
          );
          const box = await chart.boundingBox();
          await p.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
          assert.equal(await get("combobox", t.chartEdit.type).inputValue(), type);
          assert.equal(await values.inputValue(), raw);
        };
        const scene = () => call("scene_get", { zoom: 1 });
        const special = ["boxplot", "candlestick", "heatmap", "sankey", "sunburst", "waterfall"];
        const all = await pane
          .locator("[data-chart-kind]")
          .evaluateAll((nodes) => nodes.map((node) => node.dataset.chartKind));
        assert.equal(all.length, 28);
        assert.equal(new Set(all).size, 28);
        for (const type of all.filter((type) => !special.includes(type))) {
          await pane.locator('[data-chart-kind="' + type + '"]').click();
          const dock = p.locator('aside[data-editor-panel="chart"]');
          await dock.getByRole("table").waitFor();
          assert.equal(await dialog.count(), 0);
          const meta = await chart.evaluate((el) =>
            JSON.parse(
              atob(
                atob(el.getAttribute("href").split(",")[1]).match(
                  /<metadata id="local-chart-v1">([^<]+)</,
                )[1],
              ),
            ),
          );
          assert.equal(meta.kind, type);
          assert.equal(
            await dock.locator("tr").count(),
            1 + meta.data.split("\n")[0].split(" ").length,
          );
          await button(t.qat.undo).click();
          await dock.waitFor({ state: "hidden" });
          await chart.waitFor({ state: "hidden" });
          assert.equal((await scene()).items.length, 0);
        }
        console.log(lang, "常规22图逐种验证左栏直插、数据行数与撤销通过");
        for (const type of special) {
          await pane.locator('[data-chart-kind="' + type + '"]').click();
          await p.locator('aside[data-editor-panel="chart"]').waitFor();
          const raw = await chart.evaluate(
            (el) =>
              JSON.parse(
                atob(
                  atob(el.getAttribute("href").split(",")[1]).match(
                    /<metadata id="local-chart-v1">([^<]+)</,
                  )[1],
                ),
              ).data,
          );
          await reopen(type, raw);
          const preview = get("img", t.insertMenu.preview);
          await preview.evaluate((img) => img.decode());
          if (process.env.EM_SHOTS && lang === "zh")
            await preview.screenshot({ path: process.env.EM_SHOTS + "/" + type + ".png" });
          await values.fill("0 0");
          await dialog.getByRole("alert").waitFor();
          assert(await button(t.chartEdit.update).isDisabled());
          const next = raw.replace(/^\d+/, (n) => String(Number(n) + 1));
          await values.fill(next);
          await button(t.chartEdit.update).click();
          await dialog.waitFor({ state: "hidden" });
          assert.equal((await scene()).history.undo.length, 2);
          await reopen(type, next);
          await p.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await button(t.qat.undo).click();
          await reopen(type, raw);
          await p.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await button(t.qat.undo).click();
          await chart.waitFor({ state: "hidden" });
          const after = await scene();
          assert.equal(after.history.undo.length, 0);
          assert.equal(after.items.length, 0);
          console.log(lang, type, "左栏直达、拒绝无效数据、插入、双击修改、回读和两步撤销通过");
        }
        assert.deepEqual(errors, []);
        await p.close();
      },
      undefined,
      150000,
    );
  }
} finally {
  await browser.close();
}
