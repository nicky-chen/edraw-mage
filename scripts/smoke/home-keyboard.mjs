import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const l = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    for (const width of [594, 820, 1100, 1440]) {
      await withBridge(":memory:", async (call, url) => {
        await call("doc_new_from_template", { template: "order", title: "个人模板样本", zoom: 1 });
        await call("project", { kind: "store", owner: null, name: "Sample" });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width, height: 700 },
        });
        const errors = [],
          created = [];
        p.on("pageerror", (e) => errors.push(e.message));
        p.on("request", (r) => {
          if (r.url().endsWith("/ipc/doc_new_from_template"))
            created.push(r.postDataJSON().req.template);
        });
        p.setDefaultTimeout(6000);
        await p.goto(url);
        await p.locator('button[data-template="order"]').first().waitFor();
        // macOS WebKit 默认 Tab 跳过按钮。Option+Tab 遍历所有可聚焦控件。
        const fullTab = process.platform === "darwin" && browser.browserType().name() === "webkit";
        const press = (key) => p.keyboard.press(fullTab && key.endsWith("Tab") ? "Alt+" + key : key);
        const focused = (locator) => locator.evaluate((e) => e === document.activeElement);
        const waitFocus = async (locator) => {
          await locator.waitFor();
          await p.waitForFunction(
            (el) => document.activeElement === el,
            await locator.elementHandle(),
          );
        };
        const tabTo = async (locator, limit = 14) => {
          for (let i = 0; i < limit; i++) {
            if (await focused(locator)) return;
            await press("Tab");
          }
          assert.fail(lang + " " + width + " Tab 未到达 " + locator);
        };
        const search = p.getByRole("searchbox");
        await tabTo(search, 48);
        const button = (name) => p.getByRole("button", { name, exact: true });
        const category = p.locator(".start-categories button").first();
        await tabTo(category);
        await press("End");
        assert(await focused(p.locator(".start-categories button").last()));
        await press("Tab");
        assert(await focused(p.locator(".start-categories select")));
        await press("Tab");
        await press("End");
        assert(await focused(p.locator(".start-sub").last()));
        const personal = button(l.start.personalTemplates);
        await tabTo(personal);
        await press("Enter");
        const back = button(l.start.back);
        await waitFocus(back);
        assert(await focused(back));
        const rename = button(l.project.rename);
        await tabTo(rename);
        await press("Enter");
        const name = p.getByRole("textbox", { name: l.project.name, exact: true });
        assert(await focused(name));
        await p.keyboard.insertText("Cancel");
        await press("Escape");
        assert(await focused(rename));
        await press("Enter");
        assert.equal(await name.inputValue(), "Sample");
        await p.keyboard.insertText("Edited");
        await press("Enter");
        await p.getByRole("button", { name: /Edited/ }).waitFor();
        assert(await focused(rename));
        await press("Shift+Tab");
        await press("Shift+Tab");
        assert(await focused(back));
        await press("Enter");
        await waitFocus(personal);
        assert(await focused(personal));
        for (let i = 0; i < 45 && !(await focused(search)); i++) await press("Shift+Tab");
        assert(await focused(search));
        await p.keyboard.insertText(l.start.category.flowchart);
        await press("ArrowDown");
        const cards = p.locator("button[data-template]");
        const first = cards.first();
        assert(await focused(first));
        const ids = await cards.evaluateAll((rows) => rows.map((e) => e.dataset.template));
        assert(ids.length > 2);
        const dialog = p.getByRole("dialog");
        const show = (id) => p.getByRole("dialog", { name: l.template[id], exact: true }).waitFor();
        const use = dialog.getByRole("button", { name: l.start.useTemplate, exact: true });
        await press("Space");
        await show(ids[0]);
        await press("Shift+Tab");
        assert(await focused(use));
        await press("Tab");
        assert(await focused(dialog.getByRole("button", { name: l.common.close, exact: true })));
        await press("End");
        await show(ids.at(-1));
        await press("Home");
        await show(ids[0]);
        await tabTo(dialog.getByRole("button", { name: l.studio.magnify, exact: true }));
        await press("Enter");
        const image = dialog.getByRole("region");
        await tabTo(image);
        await press("ArrowRight");
        await show(ids[0]);
        await p.waitForFunction(() => document.activeElement?.scrollLeft > 0);
        await press("ArrowDown");
        assert(await image.evaluate(el => el.scrollTop > 0));
        await press("ArrowLeft");
        await press("ArrowUp");
        assert(await image.evaluate(el => el.scrollTop === 0 && el.scrollLeft === 0));
        await tabTo(dialog.getByRole("button", { name: l.studio.compare, exact: true }));
        await press("Enter");
        await show(ids[1]);
        await press("End");
        await show(ids.at(-1));
        await press("Home");
        await show(ids[1]);
        assert(
          await dialog.evaluate(
            (el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight,
          ),
        );
        await press("Escape");
        await p.waitForFunction(() => document.activeElement?.hasAttribute("data-template"));
        assert(await focused(first));
        assert.deepEqual(created, []);
        await press("ArrowRight");
        await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve())));
        assert(await focused(cards.nth(1)));
        await press("Space");
        await show(ids[1]);
        await press("Shift+Tab");
        assert(await focused(use));
        const ready = p.waitForResponse((r) => r.url().endsWith("/ipc/doc_new_from_template"));
        await press("Enter");
        assert((await ready).ok());
        assert.deepEqual(created, [ids[1]]);
        assert.deepEqual(errors, []);
        console.log(lang, width, "搜索、预览、滚动、对照、首尾跳转、焦点循环与创建通过");
        await p.close();
      });
    }
  }
} finally {
  await browser.close();
}
