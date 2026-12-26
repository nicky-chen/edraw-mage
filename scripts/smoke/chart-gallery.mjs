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
          const positions = [
            "hidden",
            "topLeft",
            "topCenter",
            "topRight",
            "middleLeft",
            "middleRight",
            "bottomLeft",
            "bottomCenter",
            "bottomRight",
          ];
          const chosen = positions[i % positions.length];
          if (type === "gauge") {
            assert.equal(await legend.count(), 0);
          } else {
            await legend.click();
            assert.deepEqual(
              await position.getByRole("option").allTextContents(),
              positions.map((id) => t.chartPosition[id]),
            );
            await position.selectOption(chosen);
            await legend.click();
          }
          const c = t.chartEdit;
          const setting = (name) => dialog.getByRole("button", { name, exact: true });
          const num = (name) => dialog.getByRole("textbox", { name, exact: true });
          const number = async (name, value) => {
            await num(name).fill(String(value));
            await num(name).press("Enter");
            assert.equal(await num(name).inputValue(), String(value));
          };
          await setting(c.heading).click();
          await num(c.heading).fill(type + " ABC");
          await dialog.getByLabel(c.titleColor, { exact: true }).fill("#234567");
          const bg = dialog.getByLabel(c.background, { exact: true });
          await bg.fill("#f0fcff");
          const clear = dialog.getByRole("checkbox", { name: c.transparent, exact: true });
          assert(!(await clear.isChecked()));
          const axes = !["pie", "rose", "ring", "funnel"].includes(type);
          const slice = ["pie", "rose", "ring"].includes(type);
          const line = [
            "line",
            "smooth",
            "percentLine",
            "area",
            "stepArea",
            "step",
            "radar",
            "outlineRadar",
            "percentRadar",
          ].includes(type);
          if (axes) {
            await setting(c.axes).click();
            if (!type.startsWith("percent")) {
              await number(c.minimum, 3);
              await number(c.maximum, 90);
            } else assert.equal(await num(c.minimum).count(), 0);
            await number(c.splits, 6);
            if (type !== "gauge" && !/radar/i.test(type)) {
              const tick = dialog.getByRole("checkbox", { name: c.ticks, exact: true });
              await dialog.getByRole("checkbox", { name: c.axisLine, exact: true }).uncheck();
              assert(await tick.isChecked());
              await tick.uncheck();
            }
          } else if (slice) {
            await setting(c.labels).click();
            await dialog
              .getByRole("combobox", { name: t.chartPosition.labelPosition })
              .selectOption("inside");
            await dialog.getByRole("combobox", { name: c.sliceLabel }).selectOption("nameValue");
          }
          const combo = (name) => dialog.getByRole("combobox", { name, exact: true });
          if (type === "rose") {
            await setting(c.series).click();
            await combo(c.roseType).selectOption("radius");
          }
          if (type === "stacked") {
            await setting(c.series).click();
            await combo(c.series).selectOption("1");
            await combo(c.seriesType).selectOption("line");
            await combo(c.axisSide).selectOption("right");
            await setting(c.axes).click();
            await num(c.unit).fill("kg");
            await num(c.rightTitle).fill("Rate");
            await num(c.rightUnit).fill("%");
            await number(c.rightMinimum, 1);
            await number(c.rightMaximum, 100);
            const original = p.viewportSize();
            for (const [width, height] of [
              [820, 366],
              [595, 460],
              [390, 590],
            ]) {
              await p.setViewportSize({ width, height });
              const panel = dialog.getByRole("group", { name: c.axes, exact: true });
              await p.evaluate(
                () =>
                  new Promise((resolve) =>
                    requestAnimationFrame(() => requestAnimationFrame(resolve)),
                  ),
              );
              const box = await panel.boundingBox();
              assert(
                box.x >= 0 && box.x + box.width <= width && box.y + box.height <= height,
                lang + width,
              );
              assert(
                await dialog.evaluate(
                  (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
                ),
              );
              const last = panel.getByRole("checkbox").last();
              await last.click();
              await last.click();
            }
            await p.setViewportSize(original);
            await setting(c.heading).click();
            await setting(c.series).click();
            assert.equal(await combo(c.series).inputValue(), "1");
            assert.equal(await combo(c.axisSide).inputValue(), "right");
          }
          if (line || type === "bar") {
            await setting(c.series).click();
            if (line) {
              await dialog.getByRole("combobox", { name: c.lineStyle }).selectOption("dashed");
              await number(c.lineWidth, 5);
            } else {
              await number(c.categoryGap, 42);
              assert(await num(c.seriesGap).isDisabled());
            }
          }
          await p.keyboard.press("Escape");
          await button(t.chartEdit.sheet).click();
          const grid = get("dialog", t.chartEdit.sheet);
          const cell = (row, col) =>
            grid.getByRole("textbox", {
              name: t.chartEdit.cell.replace("{{row}}", row).replace("{{col}}", col),
              exact: true,
            });
          const action = (name) => grid.getByRole("button", { name, exact: true });
          const focused = async (r, col) =>
            assert(await cell(r, col).evaluate((el) => el === document.activeElement));
          if (type === "stacked" || type === "pie" || type === "gauge") {
            const original = p.viewportSize();
            await p.setViewportSize({ width: 390, height: 590 });
            assert(
              await grid.evaluate(
                (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
              ),
            );
            await action(c.addCategory).click();
            await action(c.dropCategory).click();
            await p.setViewportSize(original);
            await cell(2, 2).click();
            if (type !== "gauge") {
              await p.keyboard.press("Enter");
              await focused(3, 2);
              await p.keyboard.press("Shift+Enter");
              await focused(2, 2);
              await p.keyboard.press("ArrowDown");
              await focused(3, 2);
              await action(c.categoryUp).click();
              await focused(2, 2);
              assert.equal(await cell(2, 2).inputValue(), "25");
              await p.keyboard.press("Control+z");
              assert.equal(await cell(2, 2).inputValue(), "12");
              await p.keyboard.press("Control+Shift+z");
              assert.equal(await cell(2, 2).inputValue(), "25");
              await action(c.categoryDown).click();
            }
            await cell(2, 2).fill("123");
            await action(c.sampleData).click();
            assert.equal(await cell(2, 2).inputValue(), type === "gauge" ? "72" : "12");
            await action(t.qat.undo).click();
            assert.equal(await cell(2, 2).inputValue(), "123");
            await action(t.qat.redo).click();
            if (type === "stacked") {
              const seriesColor = (n) => grid.getByLabel(c.color + " " + n, { exact: true });
              await seriesColor(2).fill("#a70b23");
              await cell(2, 3).click();
              await action(c.seriesLeft).click();
              await focused(2, 2);
              assert.equal(await seriesColor(1).inputValue(), "#a70b23");
              assert.equal(await cell(2, 2).inputValue(), "15");
              await action(t.common.apply).click();
              await setting(c.series).click();
              await combo(c.series).selectOption("0");
              assert.equal(await combo(c.axisSide).inputValue(), "right");
              assert.equal(await combo(c.seriesType).inputValue(), "line");
              await p.keyboard.press("Escape");
              await setting(c.sheet).click();
              await cell(2, 2).click();
              await action(c.seriesRight).click();
              await action(c.dropSeries).click();
              await action(c.addSeries).click();
              assert.equal(await cell(2, 3).inputValue(), "0");
              await action(t.qat.undo).click();
              await action(t.qat.undo).click();
              assert.equal(await seriesColor(2).inputValue(), "#a70b23");
            } else {
              assert.equal(await action(c.addSeries).count(), 0);
              const category = grid.getByLabel(c.categoryColor + " 1", { exact: true });
              await category.fill("#b905aa");
              assert.equal(await category.inputValue(), "#b905aa");
            }
            assert.equal((await call("scene_get", { zoom: 1 })).history.undo.length, 0);
          }
          await cell(2, 1).fill("A,B");
          await cell(2, 2).fill("12.50");
          await button(t.common.apply).click();
          const raw = await values.inputValue();
          assert(raw.startsWith("12.50"));
          if (type === "stacked") {
            const upload = dialog.locator('input[type="file"]');
            const names = [1, 2].map((i) => c.name.replace("{{index}}", i));
            const categories = ["A,B", "2", "3", "4", "5", "6"];
            const rows = raw.split("\n").map((line) => line.split(" "));
            const load = async (file, sep, order) => {
              const table = [
                ["", ...order.map((i) => names[i])],
                ...categories.map((label, r) => [label, ...order.map((i) => rows[i][r])]),
              ];
              const text = table
                .map((line) =>
                  line.map((value) => '"' + value.replaceAll('"', '""') + '"').join(sep),
                )
                .join("\r\n");
              await upload.setInputFiles({
                name: file,
                mimeType: "text/plain",
                buffer: Buffer.from("\uFEFF" + text),
              });
              await dialog.getByRole("status").filter({ hasText: file }).waitFor();
            };
            await load("reverse.txt", "\t", [1, 0]);
            assert.equal(await values.inputValue(), rows[1].join(" ") + "\n" + rows[0].join(" "));
            await setting(c.series).click();
            await combo(c.series).selectOption("0");
            assert.equal(await combo(c.axisSide).inputValue(), "right");
            assert.equal(await combo(c.seriesType).inputValue(), "line");
            await p.keyboard.press("Escape");
            assert.equal(
              await dialog.getByLabel(c.color + " 1", { exact: true }).inputValue(),
              "#a70b23",
            );
            await load("restore.TXT", ",", [0, 1]);
            assert.equal(await values.inputValue(), raw);
            assert.equal(
              await dialog.getByLabel(c.color + " 2", { exact: true }).inputValue(),
              "#a70b23",
            );
            await upload.setInputFiles({
              name: "invalid.txt",
              mimeType: "text/plain",
              buffer: Buffer.from("x,y\nA,5\nB,=3+4"),
            });
            await dialog.getByRole("alert").waitFor();
            assert.equal(await values.inputValue(), raw);
          }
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
          const toolbar = get("toolbar", c.type);
          const quick = (name) => toolbar.getByRole("button", { name, exact: true });
          if (type === "bar" || type === "line") assert.equal(await quick(c[type]).count(), 0);
          if (type === "gauge") {
            assert.equal(await quick(c.line).count(), 0);
            assert.equal(await quick(c.bar).count(), 0);
          }
          const target =
            line || type === "bar" ? c.series : axes ? c.axes : slice ? c.labels : c.heading;
          await quick(target).click();
          const expanded = setting(target);
          await dialog.locator("button[aria-expanded=true]").waitFor();
          assert.equal(await expanded.getAttribute("aria-expanded"), "true");
          assert(await dialog.locator("[role=group] :focus").count());
          if (line) {
            assert.equal(await num(c.lineWidth).inputValue(), "5");
            assert.equal(
              await dialog.getByRole("combobox", { name: c.lineStyle }).inputValue(),
              "dashed",
            );
          } else if (type === "bar") assert.equal(await num(c.categoryGap).inputValue(), "42");
          else if (axes) assert.equal(await num(c.splits).inputValue(), "6");
          else if (slice)
            assert.equal(
              await dialog.getByRole("combobox", { name: c.sliceLabel }).inputValue(),
              "nameValue",
            );
          if (type === "stacked") {
            assert.equal(await num(c.rightMinimum).inputValue(), "1");
            assert.equal(await num(c.rightMaximum).inputValue(), "100");
            assert.equal(await num(c.rightTitle).inputValue(), "Rate");
            await dialog.getByRole("button", { name: /A,B 15%/ }).waitFor();
            await dialog.getByRole("button", { name: /A,B 12.5kg/ }).waitFor();
          }
          await p.keyboard.press("Escape");
          assert(await expanded.evaluate((el) => el === document.activeElement));
          await setting(c.heading).click();
          assert.equal(await num(c.heading).inputValue(), type + " ABC");
          assert.equal(
            await dialog.getByLabel(c.titleColor, { exact: true }).inputValue(),
            "#234567",
          );
          assert.equal(await bg.inputValue(), "#f0fcff");
          await clear.check();
          await num(c.heading).fill(type + " XYZ");
          if (type === "rose") {
            await setting(c.series).click();
            assert.equal(await combo(c.roseType).inputValue(), "radius");
          }
          await p.keyboard.press("Escape");
          await setting(c.update).click();
          await dialog.waitFor({ state: "hidden" });
          const saved = await call("scene_get", { zoom: 1 });
          assert.equal(saved.history.undo.length, 2);
          await button(t.qat.undo).click();
          await quick(c.heading).click();
          assert.equal(await num(c.heading).inputValue(), type + " ABC");
          await p.keyboard.press("Escape");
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
        console.log(lang, "22 种图表逐一修改数据与样式、插入、双击核对、浮栏更新与两步撤销通过");
        await p.close();
      },
      undefined,
      180000,
    );
  }
} finally {
  await browser.close();
}
