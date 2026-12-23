import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const browser =
  process.env.EM_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const [lang, width, height] of [
    ["zh", 1440, 900],
    ["en", 595, 485],
    ["zh-TW", 960, 650],
  ]) {
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const r = t.replaceColors;
      const doc = await call("doc_new", { title: "Color test" });
      const color = "#abc765",
        to = "#017fff",
        other = "#da23ba";
      const shape = async (offset) => {
        const s = await call("element_insert", {
          shape: "rectangle",
          x: doc.page.width / 2 + offset - 30,
          y: doc.page.height / 2 - 20,
          width: 60,
          height: 40,
          exact: true,
          zoom: 1,
        });
        await call("element_style_set", {
          fill: { kind: "gradient", color, opacity: 0.65, gradient: { to: other, angle: 24 } },
          stroke: { width: 2, color },
          zoom: 1,
        });
        return s.selection.ids[0];
      };
      await shape(-100);
      await call("arrange", { action: { kind: "lock" }, zoom: 1 });
      await shape(100);
      const id = await shape(0);
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1440, height: 900 },
      });
      const errors = [];
      p.setDefaultTimeout(6500);
      p.on("pageerror", (e) => errors.push(e.message));
      const b = (name, parent = p) => parent.getByRole("button", { name, exact: true });
      const scene = () => call("scene_get", { zoom: 1 });
      const fire = async (cmd, action) => {
        const response = p.waitForResponse((res) => res.url().endsWith("/ipc/" + cmd));
        await action();
        return (await response).json();
      };
      const menu = async (name) => {
        await b(t.ribbon.moreOptionsNamed.replace("{{name}}", t.ribbon.oneClickBeautify)).click();
        await p.getByRole("menuitem", { name, exact: true }).click();
      };
      const dialog = p.getByRole("dialog", { name: r.title });
      const channel = (name) => dialog.getByRole("group", { name, exact: true });
      const undo = () => fire("undo", () => b(t.qat.undo).first().click());
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.locator('[data-canvas="content"] [data-element-id="' + id + '"]').click();
      await p.getByRole("tab", { name: t.tabs.design, exact: true }).click();
      const original = await scene();
      assert.deepEqual(original.selection.ids, [id]);
      await p.setViewportSize({ width, height });
      await menu(r.title);
      assert.equal(await b(r.selection, dialog).getAttribute("aria-pressed"), "true");
      await b(r.all, channel(r.fills)).click();
      await b(r.more, dialog).click();
      await p.getByRole("dialog", { name: r.more }).waitFor();
      await p.keyboard.press("Escape");
      await b(t.common.cancel, dialog).click();
      assert.deepEqual((await scene()).history, original.history);
      for (const page of [false, true]) {
        await menu(r.title);
        if (page) await b(r.page, dialog).click();
        assert(
          await dialog.evaluate((e) => {
            const box = e.getBoundingClientRect();
            return (
              box.left >= -1 &&
              box.right <= innerWidth + 1 &&
              box.top >= -1 &&
              box.bottom <= innerHeight + 1 &&
              e.scrollWidth <= e.clientWidth + 1
            );
          }),
        );
        const apply = b(t.common.apply, dialog);
        assert(await apply.isDisabled());
        await b(color, channel(r.fills)).click();
        await b(color, channel(r.target)).click();
        assert(await apply.isDisabled());
        await b(to, channel(r.target)).click();
        if (page) await dialog.getByRole("checkbox").check();
        const changed = await fire("element_style_set", () => apply.click());
        assert.equal(changed.history.undo.length, original.history.undo.length + 1);
        assert.deepEqual(
          changed.items.map((i) => i.fill),
          [color, page ? to : color, to],
        );
        assert.deepEqual(
          changed.items.map((i) => i.stroke),
          [color, page ? to : color, page ? to : color],
        );
        for (const item of changed.items) {
          assert.equal(item.fill_opacity, 0.65);
          assert.equal(item.gradient.to, other);
          assert.equal(item.gradient.angle, 24);
          assert.equal(item.stroke_width, 2);
        }
        assert.deepEqual((await undo()).items, original.items);
      }
      await fire("layout_preview", () => menu(r.layout));
      await p.keyboard.press("Escape");
      assert.deepEqual((await scene()).items, original.items);
      const tidy = await fire("arrange", () => menu(t.autoLayout.tidy));
      assert.notDeepEqual(tidy.items, original.items);
      assert.deepEqual((await undo()).items, original.items);
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, width, height, "换色范围、锁定、渐变、联动、取消、撤销和布局通过");
    });
  }
} finally {
  await browser.close();
}
