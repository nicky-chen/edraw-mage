import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      const { categories } = await call("template_catalog", { zoom: 136 / 595 });
      const expected = categories.map((c) => ({
        id: c.id,
        subs: c.subcategories.map((s) => ({ id: s.id, templates: s.templates.map((t) => t.id) })),
      }));
      const ids = new Set(expected.flatMap((c) => c.subs.flatMap((s) => s.templates)));
      for (const lang of ["zh", "zh-TW", "en"]) {
        const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
        const p = await browser.newPage({ locale: lang === "zh" ? "zh-CN" : lang });
        p.setDefaultTimeout(5000);
        const failures = [];
        p.on("pageerror", (e) => failures.push(e.message));
        p.on("request", (r) => {
          if (r.url().includes("/ipc/doc_new")) failures.push(r.url());
        });
        await p.goto(url);
        await p.locator('[data-template="order"]').first().waitFor();
        const bar = p.locator(".start-categories");
        const more = bar.locator("select");
        const buttons = bar.locator("button");
        for (const width of [594, 820, 1100, 1440]) {
          await p.setViewportSize({ width, height: 700 });
          const label = lang + " " + width;
          const visible = await bar.evaluate((el) => {
            const box = el.parentElement.getBoundingClientRect();
            const buttons = [...el.children].map((e) => e.getBoundingClientRect());
            const issues = [];
            for (const [i, b] of buttons.entries()) {
              if (b.left < box.left - 1 || b.right > box.right + 1 || b.bottom > box.bottom + 1)
                issues.push(i);
            }
            const tools = document.querySelector("[data-view=start] main").firstElementChild;
            const search = el.parentElement.querySelector("form").getBoundingClientRect();
            const row = tools.getBoundingClientRect();
            return {
              layout: [
                row.height,
                box.top - row.bottom,
                box.height,
                search.top - box.top,
                search.width,
                search.height,
              ],
              issues,
              overflow: tools.scrollWidth > tools.clientWidth + 1,
              rows: new Set(buttons.map((b) => b.y)).size,
            };
          });
          assert.deepEqual(visible.issues, [], label);
          assert(!visible.overflow, label + " 工具行越界");
          if (width >= 1100) assert.deepEqual(visible.layout, [55, 0, 216, 32, 750, 40], label);
          const tool = (name) =>
            p
              .locator("[data-view=start] main > .h-start-gap")
              .getByRole("button", { name, exact: true });
          for (const name of [t.studio.saved, t.studio.recent]) {
            await tool(name).press("Enter");
            await p.getByRole("heading", { name }).waitFor();
            assert.equal(await tool(name).getAttribute("aria-current"), "page");
            await tool(name).press("Enter");
          }
          await tool(t.start.settingsShortcut).press("Enter");
          const dialog = p.getByRole("dialog");
          await dialog.waitFor();
          await p.keyboard.press("Escape");
          await dialog.waitFor({ state: "hidden" });
          await tool(t.ai.task.agent).press("Enter");
          await p.locator("[data-local-ai] textarea").waitFor();
          assert.equal(await bar.count(), 0);
          await p
            .locator(".start-nav")
            .getByRole("button", { name: t.start.home, exact: true })
            .press("Enter");
          await bar.waitFor();
          const count = await buttons.count();
          await buttons.nth(visible.rows === 2 ? 4 : count - 1).focus();
          await p.keyboard.press(visible.rows === 2 ? "ArrowDown" : "ArrowRight");
          assert(await more.evaluate((e) => document.activeElement === e), label + " 更多不可达");
          let checked = 0;
          for (const { id, subs } of expected) {
            const name = t.start.category[id];
            const category = bar.getByRole("button", { name, exact: true });
            await category.press("Enter");
            assert.equal(await more.inputValue(), id);
            assert.equal(await category.getAttribute("aria-pressed"), "true");
            const choices = p.locator(".start-sub");
            assert.equal(await choices.count(), subs.length);
            for (const [index, sub] of subs.entries()) {
              const key = label + " " + id + "/" + sub.id;
              const choice = choices.nth(index);
              assert.equal(await choice.getAttribute("title"), t.start.sub[sub.id], key);
              await choice.press("Enter");
              assert.equal(await choice.getAttribute("aria-pressed"), "true", key);
              assert(
                await choice.evaluate(
                  (b) =>
                    b === document.activeElement &&
                    b.scrollWidth <= b.clientWidth + 1 &&
                    b.scrollHeight <= b.clientHeight + 1,
                ),
                key + " 子类焦点或内容越界",
              );
              const actual = await p
                .locator("button[data-template]")
                .evaluateAll((es) => es.map((e) => e.dataset.template));
              assert.deepEqual(actual, sub.templates, key);
              checked++;
            }
          }
          await more.selectOption("flowchart");
          assert.equal(
            await bar.locator("button[aria-pressed=true]").innerText(),
            t.start.category.flowchart,
          );
          assert.deepEqual(failures, []);
          console.log(
            label,
            expected.length,
            "分类",
            checked,
            "含全部的子分类入口",
            ids.size,
            "模板通过",
          );
        }
        await p.close();
      }
    },
    undefined,
    180000,
  );
} finally {
  await browser.close();
}
