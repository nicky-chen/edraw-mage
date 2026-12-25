import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const widths = [1100, 1150, 1151, 1200, 1220, 1279, 1280, 1290, 1360, 1399, 1400,
  1430, 1440, 1454, 1500, 1599, 1600, 1840, 2000];
const tabs = ["home", "insert", "design", "view", "symbols", "advanced", "ai"];

function measure(bar) {
  const invalid = [];
  const buttons = bar.querySelectorAll('[class*="compact-"] button');
  for (const b of buttons) {
    const label = b.getAttribute("aria-label");
    if (!b.offsetWidth || !b.offsetHeight) invalid.push(label || b.outerHTML.slice(0, 100));
    const span = b.querySelector(":scope > span.whitespace-nowrap");
    if (span && !span.offsetWidth && (!label || !(b.title || b.getAttribute("aria-description")) ||
        !b.querySelector("svg")?.getBoundingClientRect().width)) invalid.push(b.outerHTML.slice(0, 100));
  }
  return {
    overflow: [bar.scrollWidth - bar.clientWidth, bar.scrollHeight - bar.clientHeight],
    widths: [...bar.children].map(g => g.offsetWidth),
    invalid,
    count: buttons.length,
  };
}

try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    await withBridge(":memory:", async (call, url) => {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      await useSvgFixture(call);
      const { doc } = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang, viewport: { width: 1100, height: 700 },
      });
      p.setDefaultTimeout(5000);
      const errors = [];
      p.on("pageerror", e => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      await p.locator('[data-ribbon-tab="home"]').waitFor();
      const tabList = p.getByRole("tablist", { name: t.qat.tabs });
      const home = tabList.getByRole("tab", { name: t.tabs.home, exact: true });
      const view = tabList.getByRole("tab", { name: t.tabs.view, exact: true });
      const collapse = p.locator("[data-ribbon-collapse]");
      const canvasTop = async () => (await p.locator("[data-canvas-viewport]").boundingBox()).y;
      const top = await canvasTop();
      await home.dblclick();
      assert.equal(await collapse.getAttribute("aria-expanded"), "false");
      const folded = await canvasTop();
      assert(folded < top);
      await view.click();
      await p.locator('[data-ribbon-tab="view"]').waitFor();
      assert.equal(await canvasTop(), folded);
      await p.keyboard.press("Escape");
      await p.locator('[data-ribbon-tab="view"]').waitFor({ state: "hidden" });
      await home.dblclick();
      assert.equal(await collapse.getAttribute("aria-expanded"), "true");
      assert.equal(await canvasTop(), top);
      const baseline = new Map();
      for (const mixed of [false, true]) {
        if (mixed) {
          await p.locator("[data-canvas-viewport]").focus();
          const [res] = await Promise.all([
            p.waitForResponse(r => r.url().endsWith("/ipc/selection_all")),
            p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
          ]);
          const { items, selection } = await res.json();
          for (const kind of ["shape", "connector"]) {
            assert(items.some(i => i.kind === kind && selection.ids.includes(i.id)), kind);
          }
        }
        for (const id of tabs) {
          const bar = p.locator('[data-ribbon-tab="' + id + '"]');
          if (!(await bar.isVisible())) await p.getByRole("tablist", { name: t.qat.tabs }).getByRole("tab", { name: t.tabs[id], exact: true }).click();
          await bar.waitFor();
          let count;
          for (const width of widths) {
            await p.setViewportSize({ width, height: 700 });
            const key = [lang, id, width].join("/");
            const data = await bar.evaluate(measure);
            assert.deepEqual(data.overflow, [0, 0], key);
            assert.deepEqual(data.invalid, [], key);
            count ??= data.count;
            assert.equal(data.count, count, key);
            if (mixed) assert.deepEqual(data.widths, baseline.get(key), key);
            else baseline.set(key, data.widths);
            if (lang === "zh" && width === 1454 && ["insert", "design", "advanced"].includes(id)) {
              const marks = await bar.evaluate(root => {
                const buttons = root.querySelectorAll('[data-big-command][aria-haspopup], .design-split > button[aria-haspopup]');
                return [...buttons].map(button => {
                  const arrow = button.querySelector(":scope > svg:last-child").getBoundingClientRect();
                  const body = button.closest(".design-split")?.firstElementChild ?? button;
                  const text = body.querySelector("span.whitespace-nowrap").getBoundingClientRect();
                  return { name: button.getAttribute("aria-label"), center: arrow.y + arrow.height / 2,
                    label: text.y + text.height / 2 };
                });
              });
              console.log(key, data.widths, marks);
              assert(marks.length > 0, key);
              for (const mark of marks) {
                assert(Math.abs(mark.center - 127) <= 1, mark.name);
                assert(Math.abs(mark.label - 116) <= 1, mark.name);
              }
              if (id === "insert") {
                let x = 0;
                data.widths.forEach((width, i) => {
                  x += width;
                  assert(Math.abs(x - [62, 119, 440, 537, 866, 1107][i]) <= 2, key + " boundary " + x);
                });
              }
            }
            if (id === "symbols") {
              const label = bar.locator('[data-big-command="penTool"] > span');
              if (width === 1100) {
                assert(!(await label.isVisible()));
                const dataButton = bar.locator('[data-big-command="symbolData"]');
                await dataButton.hover();
                const hint = p.getByRole("tooltip").filter({ hasText: t.ribbon.symbolData });
                await hint.waitFor();
                await p.keyboard.press("Escape");
                await hint.waitFor({ state: "hidden" });
              }
              if (width >= (lang === "en" ? 1840 : 1440)) assert(await label.isVisible());
              assert(await bar.locator('[data-big-command="saveSymbol"]').isDisabled());
            }
            if (width === 1100 && id === "insert") {
              const link = bar.getByRole("button", { name: t.ribbon.hyperlink, exact: true });
              assert.equal(await link.isEnabled(), mixed);
              if (mixed) {
                const arrow = link.locator('..').locator('[aria-haspopup="menu"]');
                await arrow.click();
                const menu = p.getByRole("menu").first();
                await menu.waitFor();
                const box = await menu.boundingBox();
                assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= 700);
                await p.keyboard.press("Escape");
                await menu.waitFor({ state: "hidden" });
              }
            }
          }
        }
      }
      assert.deepEqual(errors, []);
      console.log(lang, tabs.length, "个功能区 ×", widths.length, "档宽度，空选、图线混选和下拉通过");
      await p.close();
    }, undefined, 120000);
  }
} finally {
  await browser.close();
}
