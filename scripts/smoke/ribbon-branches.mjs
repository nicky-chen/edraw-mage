import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const safari = process.env.EM_BROWSER === "webkit";
const browser = safari
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });

try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    await withBridge(":memory:", async (call, url) => {
      const { doc } = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1100, height: 780 },
      });
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      p.setDefaultTimeout(4500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const key = (code) => p.keyboard.press(code);
      const settle = () =>
        p.evaluate(
          () =>
            new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      const viewport = p.locator("[data-canvas-viewport]");
      await viewport.focus();
      const [res] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/selection_all")),
        key(process.platform === "darwin" ? "Meta+a" : "Control+a"),
      ]);
      const before = await res.json();
      const branch = p.locator("[data-cascade]:visible");
      const menu = p.locator(".ribbon-popup:visible").first();
      const trigger = (name) => p.getByRole("button", { name, exact: true }).first();
      const line = trigger(t.ribbon.moreOptions.replace("{{label}}", t.ribbon.line));
      const checkFocus = async (tag) => {
        await settle();
        const state = await branch.evaluate((box) => {
          const b = box.getBoundingClientRect(),
            f = document.activeElement.getBoundingClientRect();
          return {
            focus: box.contains(document.activeElement),
            inside:
              b.top >= 7 && b.bottom <= innerHeight - 7 && b.left >= 7 && b.right <= innerWidth - 7,
            visible:
              f.top >= b.top - 1 &&
              f.bottom <= b.bottom + 1 &&
              f.x >= b.x - 1 &&
              f.right <= b.right + 1,
            range: [b.top, b.bottom, f.top, f.bottom],
          };
        });
        assert(state.focus && state.inside && state.visible, tag + " " + JSON.stringify(state));
      };
      await p.mouse.move(1, 1);
      await line.press("ArrowDown");
      const arrow = menu.getByRole("menuitem", { name: t.color.arrows, exact: true });
      await arrow.press("ArrowRight");
      await branch.waitFor();
      await checkFocus("打开箭头");
      await key("End");
      await checkFocus("末项");
      await p.setViewportSize({ width: 760, height: 380 });
      await checkFocus("缩小");
      const index = () =>
        branch.evaluate((el) =>
          Array.from(el.querySelectorAll("button")).indexOf(document.activeElement),
        );
      const last = await index();
      await key("PageUp");
      await checkFocus("向上翻页");
      assert((await index()) < last);
      await key("PageDown");
      await checkFocus("向下翻页");
      assert(
        await branch.evaluate(
          (el) =>
            document.activeElement.getBoundingClientRect().top ===
            Array.from(el.querySelectorAll("button")).at(-1).getBoundingClientRect().top,
        ),
      );
      const edge = await index();
      await key("PageDown");
      assert.equal(await index(), edge);
      await key("Escape");
      await branch.waitFor({ state: "hidden" });
      assert(await arrow.evaluate((el) => document.activeElement === el));
      await key("Escape");
      await menu.waitFor({ state: "hidden" });
      assert(await line.evaluate((el) => document.activeElement === el));
      const more = (name) => t.ribbon.moreOptionsNamed.replace("{{name}}", name);
      const tab = (name) =>
        p.getByRole("tablist", { name: t.qat.tabs }).getByRole("tab", { name, exact: true });
      let count = 0;
      async function checkBranches(button, expected) {
        await button.press("ArrowDown");
        await menu.waitFor();
        const rows = menu.locator("[data-branch] > button:enabled");
        assert.equal(await rows.count(), expected);
        for (const row of await rows.all()) {
          const name = await row.innerText();
          await row.press("ArrowRight");
          await branch.waitFor();
          await settle();
          const opts = branch.locator('button:enabled:not([aria-disabled="true"])');
          const n = await opts.count();
          if (n) {
            await checkFocus(name);
            await key("Home");
            await checkFocus(name + " first");
            await key("End");
            await checkFocus(name + " last");
          } else {
            assert((await branch.locator("button").count()) > 0);
            assert(await row.evaluate((el) => document.activeElement === el));
          }
          await key(n ? "ArrowLeft" : "Escape");
          if (await branch.count()) await key("Escape");
          await branch.waitFor({ state: "detached" });
          assert(await row.evaluate((el) => document.activeElement === el), name);
          count++;
        }
        await key("Escape");
        await menu.waitFor({ state: "hidden" });
        assert(await button.evaluate((el) => document.activeElement === el));
      }
      await checkBranches(trigger(t.qat.file), 2);
      await checkBranches(line, 3);
      await tab(t.tabs.insert).press("Enter");
      await checkBranches(trigger(t.ribbon.pageNumber), 2);
      await checkBranches(trigger(t.ribbon.date), 3);
      await checkBranches(trigger(more(t.ribbon.annotation)), 1);
      const after = await call("scene_get", { zoom: 1 });
      assert.deepEqual(after.selection.ids, before.selection.ids);
      assert.deepEqual(after.history, before.history);
      await p.setViewportSize({ width: 1100, height: 720 });
      await viewport.focus();
      const [one] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/selection_set")),
        key("Escape"),
      ]);
      await one.finished();
      const shape = after.items.find((s) => s.kind === "shape" && !s.locked);
      const at = await p.locator('[data-canvas="page"]').evaluate((el, s) => {
        const m = el.getScreenCTM();
        return { x: m.e + (s.x + s.width / 2) * m.a, y: m.f + (s.y + s.height / 2) * m.d };
      }, shape);
      await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/selection_pick")),
        p.mouse.click(at.x, at.y),
      ]);
      await p.mouse.move(1, 1);
      await tab(t.tabs.symbols).press("Enter");
      const ports = trigger(more(t.ribbon.portTool));
      await checkBranches(ports, 1);
      // 子菜单比父层长。慢速斜移途中有一段在菜单外，不能提前关掉。
      await p.setViewportSize({ width: 1454, height: 902 });
      await tab(t.tabs.home).press("Enter");
      await line.press("ArrowDown");
      const dash = menu.getByRole("menuitem", { name: t.ribbon.style.dash, exact: true });
      const anchor = await dash.boundingBox();
      const x = anchor.x + anchor.width / 2, y = anchor.y + anchor.height / 2;
      await p.mouse.move(x, y);
      const child = dash.locator("..").locator("[data-cascade]");
      await child.waitFor();
      const box = await child.boundingBox();
      const toX = box.x > x ? box.x + 12 : box.x + box.width - 12;
      const toY = box.y + box.height - 12;
      for (let step = 1; step <= 10; step++) {
        await p.mouse.move(x + ((toX-x)*step)/10, y + ((toY-y)*step)/10);
        await p.waitForTimeout(60);
      }
      assert(await child.isVisible(), "慢速斜移时虚线子菜单提前关闭");
      assert(await child.evaluate((el) => el.matches(":hover")));
      await key("Escape");
      await child.waitFor({state: "hidden"});
      await key("Escape");
      await menu.waitFor({state: "hidden"});
      const final = await call("scene_get", { zoom: 1 });
      assert.deepEqual(final.history, before.history);
      assert.deepEqual(final.selection.ids, [shape.id]);
      assert.deepEqual(errors, []);
      console.log(lang, count, "个子菜单、慢速斜移、箭头缩窗、翻页及历史通过");
      await p.close();
    });
  }
} finally {
  await browser.close();
}
