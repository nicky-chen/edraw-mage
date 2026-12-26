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
        await get("tab", t.tabs.insert).click();
        const dialog = get("dialog", t.insertMenu.echarts);
        const kind = get("combobox", t.chartEdit.type);
        const values = get("textbox", t.insertMenu.values);
        const chart = p.locator("[data-canvas=page] g[data-element-id] image").first();
        const tested = new Set();
        for (let i = 0; i < 22; i++) {
          await button(t.ribbon.moreOptionsNamed.replace("{{name}}", t.ribbon.chart)).click();
          await get("menuitem", t.insertMenu.echarts).click();
          const samples = dialog.getByRole("button").filter({ has: p.locator("img") });
          await samples.nth(21).waitFor();
          assert.equal(await samples.count(), 22);
          await samples.nth(i).click();
          const type = await kind.inputValue();
          tested.add(type);
          const legend = dialog.getByRole("button", { name: t.chartEdit.legend, exact: true });
          const position = dialog.getByRole("combobox", { name: t.chartPosition.legendPosition });
          const positions = ["hidden", "topLeft", "topCenter", "topRight", "middleLeft",
            "middleRight", "bottomLeft", "bottomCenter", "bottomRight"];
          const chosen = positions[i % positions.length];
          if (type === "gauge") {
            assert.equal(await legend.count(), 0);
          } else {
            await legend.click();
            assert.deepEqual(await position.getByRole("option").allTextContents(),
              positions.map((id) => t.chartPosition[id]));
            await position.selectOption(chosen);
            await legend.click();
          }
          await button(t.chartEdit.sheet).click();
          const grid = get("dialog", t.chartEdit.sheet);
          const cell = (row, col) =>
            grid.getByRole("textbox", {
              name: t.chartEdit.cell.replace("{{row}}", row).replace("{{col}}", col),
              exact: true,
            });
          await cell(2, 1).fill("A,B");
          await cell(2, 2).fill("12.50");
          await button(t.common.apply).click();
          const raw = await values.inputValue();
          assert(raw.startsWith("12.50"));
          await button(t.chartEdit.apply).click();
          await chart.waitFor();
          const box = await chart.boundingBox();
          await p.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2);
          assert.equal(await kind.inputValue(), type);
          if (type !== "gauge") {
            await legend.click();
            assert.equal(await position.inputValue(), chosen);
            await legend.click();
          }
          assert.equal(await values.inputValue(), raw);
          assert.match(await get("textbox", t.chartEdit.categories).inputValue(), /^"A,B"/);
          await p.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await button(t.qat.undo).click();
          await chart.waitFor({ state: "hidden" });
          const after = await call("scene_get", { zoom: 1 });
          assert.equal(after.items.length, 0);
          assert.equal(after.history.undo.length, 0);
        }
        assert.equal(tested.size, 22);
        assert.deepEqual(errors, []);
        console.log(lang, "22 种图表逐一修改数据、插入、双击核对源值和类别、取消并撤销通过");
        await p.close();
      },
      undefined,
      180000,
    );
  }
} finally {
  await browser.close();
}
