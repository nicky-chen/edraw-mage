import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    for (const gpu of [false, true])
      await withBridge(":memory:", async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
        const doc = await run("doc_new", { title: "Arrange" });
        const x = doc.page.width / 2,
          y = doc.page.height / 2;
        for (const n of [-1, 0, 1])
          await run("element_insert", {
            shape: "rectangle",
            x: x - 35 + n * 100,
            y: y - 20 + n * 80,
            width: 70,
            height: 40,
            exact: true,
          });
        const original = await run("selection_set", { ids: [] });
        const p = await browser.newPage({
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
          locale: lang === "zh" ? "zh-CN" : lang,
        });
        p.setDefaultTimeout(6000);
        const errors = [],
          requests = [];
        p.on("pageerror", (e) => errors.push(e.message));
        p.on("request", (r) => {
          if (r.url().endsWith("/ipc/arrange")) requests.push(r.postDataJSON().req.action);
        });
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        const canvas = p.locator("[data-canvas-viewport]");
        await canvas.waitFor();
        if (gpu) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
        const field = p.locator("[data-command-search]");
        const menu = (id) => p.locator('[data-menu-id="' + id + '"]');
        const option = (id) => p.locator('[role=option][id$="-home.' + id + '"]');
        const button = (name, parent = p) =>
          parent.getByRole("button", { name, exact: true }).first();
        const preview = p.waitForResponse((r) => r.url().endsWith("/ipc/layout_preview"));
        await button(t.autoLayout.title).click();
        const layout = p.getByRole("dialog", { name: t.autoLayout.title });
        await layout.waitFor();
        assert((await preview).ok());
        await button(t.common.cancel, layout).click();
        await layout.waitFor({ state: "detached" });
        assert.equal(requests.length, 0);
        assert.deepEqual((await run("scene_get")).items, original.items);
        const keys = (combo) => async () => {
          await canvas.focus();
          await p.keyboard.press(mod + "+" + combo);
        };
        const act = async (cmd, fn) => {
          const [r] = await Promise.all([
            p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
            fn(),
          ]);
          assert(r.ok(), await r.text());
          await p.evaluate(
            () =>
              new Promise((done) =>
                requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
              ),
          );
          return r.json();
        };
        const search = async (id, label = t.ribbon.menu[id]) => {
          await field.fill(label);
          await option(id).waitFor();
          if (id !== "replaceShape") assert.equal(await option(id).locator("kbd").count(), 1);
          await option(id).click();
        };
        const clickMiddle = async (right = false) => {
          const pt = await p.locator("[data-canvas=page]").evaluate(
            (el, xy) => {
              const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
              return [pt.x, pt.y];
            },
            [x, y],
          );
          await p.mouse.click(...pt, { button: right ? "right" : "left" });
        };
        const all = () => act("selection_all", keys("a"));
        const panel = p.locator('[data-ribbon-tab="home"]');
        let expected;
        for (const [source, fn] of [
          ["search", () => search("alignLeft")],
          ["key", keys("Shift+ArrowLeft")],
          [
            "toolbar",
            async () => {
              await button(t.ribbon.align, p.locator("[data-selection-tools]")).click();
              const popup = p.getByRole("menu", { name: t.ribbon.align, exact: true });
              assert.equal(await popup.getByRole("menuitem").count(), 14);
              await popup.getByRole("menuitem", { name: t.ribbon.menu.alignLeft, exact: true }).click();
            },
          ],
          [
            "ribbon",
            async () => {
              await button(t.ribbon.align, panel).click();
              await p.getByRole("menuitem", { name: t.ribbon.menu.alignLeft, exact: true }).click();
            },
          ],
          [
            "context",
            async () => {
              await clickMiddle(true);
              await menu("align").hover();
              await menu("align-left").click();
            },
          ],
        ]) {
          const before = await all();
          const n = requests.length;
          const after = await act("arrange", fn);
          assert.equal(requests.length, n + 1, source);
          assert.deepEqual(requests[n], { kind: "align", alignment: "left", target: "selection" });
          assert.equal(after.history.undo.length, before.history.undo.length + 1);
          assert.equal(new Set(after.items.map((i) => i.x)).size, 1);
          expected ??= after.items;
          assert.deepEqual(after.items, expected, source);
          assert.deepEqual((await act("undo", keys("z"))).items, original.items);
        }
        await all();
        const grouped = await act("arrange", keys("g"));
        const n = requests.length;
        await keys("Shift+d")();
        await clickMiddle(true);
        assert(await menu("align").isEnabled());
        await p.keyboard.press("Escape");
        await p.locator("[data-context-menu]").waitFor({ state: "detached" });
        assert.equal(requests.length, n);
        assert.deepEqual((await run("scene_get")).history, grouped.history);
        for (const fn of [keys("Shift+ArrowLeft"), () => search("alignLeft")]) {
          const aligned = await act("arrange", fn);
          assert.deepEqual(requests.at(-1).target.page_margins_mm, { left: 10, right: 10, top: 10, bottom: 10 });
          aligned.items.forEach((item, index) =>
            assert(Math.abs(item.x - (720 / 25.4 + 100 * index)) < 1e-6),
          );
          assert.deepEqual(aligned.items.map(i => i.y), grouped.items.map(i => i.y));
          assert.deepEqual((await act("undo", keys("z"))).items, grouped.items);
        }
        await act("undo", keys("z"));
        await all();
        await act("selection_set", async () => {
          await canvas.focus();
          await p.keyboard.press("Escape");
        });
        const picked = await act("selection_pick", () => clickMiddle());
        // Shift + 方括号在不同内核中可能产生花括号。验证真实键盘事件和图层内的顺序。
        for (const [combo, order, expectedOrder] of [
          ["Shift+BracketRight", "to_front", [0, 2, 1]],
          ["Shift+BracketLeft", "to_back", [1, 0, 2]],
          ["BracketRight", "forward", [0, 2, 1]],
          ["BracketLeft", "backward", [1, 0, 2]],
        ]) {
          const moved = await act("arrange", keys(combo));
          assert.deepEqual(requests.at(-1), { kind: "reorder", order });
          assert.deepEqual(moved.items, expectedOrder.map(i => original.items[i]));
          assert.deepEqual(moved.selection.ids, picked.selection.ids);
          assert.equal(moved.history.undo.length, picked.history.undo.length + 1);
          assert.deepEqual((await act("undo", keys("z"))).items, original.items);
        }
        await p.locator("[data-ribbon-collapse]").click();
        await search("replaceShape", t.ribbon.replaceShape);
        const picker = p.locator("[data-picker-group]").first();
        await picker.waitFor();
        await p.keyboard.press("Escape");
        await picker.waitFor({ state: "hidden" });
        assert.deepEqual((await run("scene_get")).items, original.items);
        await field.fill(t.ribbon.replaceShape);
        await option("replaceShape").waitFor();
        await field.press("Enter");
        const changed = await act("arrange", () => button(t.shape.ellipse, picker).click());
        assert.equal(changed.items[1].shape, "ellipse");
        assert.equal(changed.history.undo.length, original.history.undo.length + 1);
        assert.deepEqual((await act("undo", keys("z"))).items, original.items);
        assert.deepEqual((await act("redo", keys("Shift+z"))).items, changed.items);
        const chooseTarget = async (name) => {
          await p.locator('[data-symbol-id="diamond"]').first().click({ button: "right" });
          await p.getByRole("menuitem", {name, exact:true}).click();
        };
        const pick = async () => {
          const active = (await run("scene_get")).selection;
          if (active?.ids.length) {
            await act("selection_set", async () => {
              await canvas.focus();
              await p.keyboard.press("Escape");
            });
          }
          const selected = await act("selection_pick", () => clickMiddle());
          assert.deepEqual(selected.selection.ids, [original.items[1].id]);
        };
        await pick();
        const single = await act("arrange", () => chooseTarget(t.localLibrary.replace));
        assert.deepEqual(single.items.map((item) => item.shape), ["rectangle","diamond","rectangle"]);
        await act("undo", keys("z"));
        const before = await act("undo", keys("z"));
        assert.deepEqual(before.items, original.items);
        await pick();
        await chooseTarget(t.localLibrary.matching);
        const prompt = p.getByRole("dialog", {name:t.localLibrary.matching});
        await prompt.waitFor();
        await p.keyboard.press("Escape");
        await prompt.waitFor({state:"hidden"});
        assert.deepEqual((await run("scene_get")).history, before.history);
        await chooseTarget(t.localLibrary.matching);
        const batch = await act("arrange", () => button(t.common.confirm, prompt).click());
        assert(batch.items.every((item) => item.shape === "diamond"));
        assert.deepEqual(batch.items.map((item) => item.id), original.items.map((item) => item.id));
        assert.deepEqual(batch.selection.ids, [original.items[1].id]);
        assert.equal(batch.history.undo.length, before.history.undo.length + 1);
        const undone = await act("undo", keys("z"));
        assert.deepEqual(undone.items, original.items);
        assert.deepEqual(undone.selection.ids, batch.selection.ids);
        const redone = await act("redo", keys("Shift+z"));
        assert.deepEqual(redone.items, batch.items);
        assert.deepEqual(redone.selection.ids, batch.selection.ids);
        assert.deepEqual(errors, []);
        console.log(lang, gpu ? "GPU" : "SVG", "五入口对齐、单组相对页面、折叠选形、图库单选换形、同类替换与撤销重做通过");
        await p.close();
      });
  }
} finally {
  await browser.close();
}
