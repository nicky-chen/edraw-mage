import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json"));
    const r = t.ribbon;
    await withBridge(":memory:", async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "Focus" });
      for (const x of [310, 450])
        await run("element_insert", {
          x,
          y: 260,
          width: 80,
          height: 45,
          shape: "rectangle",
          exact: true,
        });
      const before = await run("scene_get");
      const id = before.selection.ids[0];
      const page = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1454, height: 902 },
      });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.goto(url);
      await page.locator('[data-doc-id="' + doc.id + '"]').click();
      const role = (scope, role, name) => scope.getByRole(role, { name, exact: true });
      const enter = role(page, "button", t.status.focus);
      await enter.click();
      const bar = role(page, "toolbar", t.status.focus);
      await bar.waitFor();
      assert.equal(await role(page, "tablist", t.doc.tabs).count(), 0);
      assert.equal(await role(page, "group", t.library.colorStrip).count(), 0);
      const btn = (name) => role(bar, "button", name);
      const act = async (cmd, action) => {
        const [res] = await Promise.all([
          page.waitForResponse((res) => res.url().endsWith("/ipc/" + cmd)),
          action(),
        ]);
        assert(res.ok());
        return res.json();
      };
      const menu = bar.locator('[role="menu"]').first();
      const close = async () => {
        await page.keyboard.press("Escape");
        await menu.waitFor({ state: "hidden" });
        assert(await bar.isVisible());
      };
      const undo = async (selection = before.selection.ids) => {
        await page.locator("[data-canvas-viewport]").focus();
        const restored = await act("undo", () => page.keyboard.press(mod + "+z"));
        assert.deepEqual(restored.items, before.items);
        assert.deepEqual(restored.selection?.ids ?? [], selection);
      };
      const size = role(bar, "textbox", r.fontSize);
      for (const w of [1454, 594, 390, 640]) {
        await page.setViewportSize({ width: w, height: w === 390 ? 510 : w === 640 ? 380 : 740 });
        const hidden = await bar.evaluate((el) =>
          Array.from(el.querySelectorAll("input,button"))
            .filter((n) => {
              const b = n.getBoundingClientRect();
              return !n.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
            })
            .map((n) => n.getAttribute("aria-label")),
        );
        assert.deepEqual(hidden, []);
        for (const name of [
          t.status.quickShapes,
          r.fontSize,
          r.textAlign,
          r.moreOptions.replace("{{label}}", r.fontColor),
          t.color.fillTitle,
          t.color.lineTitle,
          r.position,
          r.align,
          r.size,
        ]) {
          await btn(name).click();
          await menu.waitFor();
          const rect = await menu.boundingBox();
          if (w >= 594)
            assert(rect.x >= (await bar.boundingBox()).x + (await bar.boundingBox()).width, name);
          assert(
            rect.x >= 0 &&
              rect.y >= 0 &&
              rect.x + rect.width <= w + 1 &&
              rect.y + rect.height <= page.viewportSize().height + 1,
            lang + " " + name + JSON.stringify(rect),
          );
          await close();
        }
        await btn(t.interaction.minimizeTools).click();
        assert.equal(await size.count(), 0);
        await btn(t.interaction.expandTools).click();
        await size.waitFor();
        console.log(lang, w, "menus OK");
      }
      await page.setViewportSize({ width: 1454, height: 902 });
      // 缩小后放大，等 ResizeObserver 的定位帧完成，再采集拖动起点。
      await page.waitForFunction(() => {
        const canvas = document.querySelector("[data-canvas-viewport]").getBoundingClientRect();
        const tools = document.querySelector("[data-focus-tools]").getBoundingClientRect();
        const scale = document.querySelector("[data-focus-zoom]").getBoundingClientRect();
        return Math.abs(scale.right - canvas.right + 4) < 1 &&
          Math.abs(tools.left - canvas.left - 4 - Math.min(72, canvas.width * 0.05)) < 1;
      });
      const zoom = role(page, "toolbar", t.status.zoom);
      for (const [panel, dx] of [
        [bar, 60],
        [zoom, -60],
      ]) {
        const grip = role(panel, "button", t.interaction.dragTools);
        const start = await grip.boundingBox();
        const x = start.x + start.width / 2;
        const y = start.y + start.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + dx, y, { steps: 6 });
        await page.mouse.up();
        const dragged = await grip.boundingBox();
        assert(Math.abs(dragged.x - start.x - dx) < 2, JSON.stringify({ lang, start, dx, dragged }));
        await grip.press("Shift+ArrowRight");
        const nudged = await grip.boundingBox();
        assert(Math.abs(nudged.x - start.x - dx - 10) < 2, JSON.stringify({ lang, start, dx, nudged }));
      }
      const percent = role(zoom, "button", t.status.zoom);
      const slider = role(zoom, "slider", t.status.zoom);
      const original = Number(await slider.inputValue());
      await role(zoom, "button", t.status.zoomIn).click();
      assert(Number(await slider.inputValue()) > original);
      await role(zoom, "button", t.status.zoomOut).click();
      await role(zoom, "button", t.status.fitWhole).click();
      const whole = Number(await slider.inputValue());
      await role(zoom, "button", r.fitWidth).click();
      assert(Number(await slider.inputValue()) >= whole);
      await percent.click();
      await role(page, "menuitem", t.status.actualSize).click();
      assert.equal(await slider.inputValue(), "100");
      await btn(r.textAlign).click();
      await role(menu, "menuitem", t.typeSpacing.more).click();
      const paragraph = role(page, "dialog", r.typeset.title);
      await paragraph.waitFor();
      await page.keyboard.press("Escape");
      await paragraph.waitFor({ state: "hidden" });
      assert.deepEqual((await run("scene_get")).history, before.history);
      await size.fill("24");
      const bigger = await act("text_style_set", () => size.press("Enter"));
      assert.equal(bigger.items.find((i) => i.id === id).text_style.font_size, 24);
      await undo();
      await btn(r.textAlign).click();
      await act("text_style_set", () => role(menu, "menuitem", r.font.alignTopLeft).click());
      await undo();
      for (const [name, cmd] of [
        [t.color.fillTitle, "element_style_set"],
        [t.color.lineTitle, "element_style_set"],
        [r.moreOptions.replace("{{label}}", r.fontColor), "text_style_set"],
      ]) {
        await btn(name).click();
        await act(cmd, () => menu.locator("[data-palette-chip]").nth(29).click());
        await undo();
      }
      await btn(r.position).click();
      const moved = await act("arrange", () => role(menu, "menuitem", r.menu.toBack).click());
      assert.equal(moved.items[0].id, id);
      await undo();
      await btn(r.align).click();
      assert(await role(menu, "checkbox", r.arrange.targetPage).isChecked());
      await act("arrange", () => role(menu, "menuitem", r.menu.alignLeft).click());
      await undo();
      await btn(r.size).click();
      const width = role(menu, "textbox", t.common.width);
      await width.fill("96");
      await act("arrange", () => width.press("Enter"));
      if (await menu.isVisible()) await close();
      await undo();
      await btn(t.status.quickShapes).click();
      const symbol = menu.locator("[data-picker-group] button").first();
      const preview = page.locator("[data-canvas=library-drop]");
      const drag = async () => {
        const from = await symbol.boundingBox();
        await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
        await page.mouse.down();
        await page.mouse.move(920, 540, { steps: 8 });
        await preview.waitFor();
      };
      await drag();
      await page.keyboard.press("Escape");
      await page.mouse.up();
      await preview.waitFor({ state: "detached" });
      assert(await symbol.isVisible());
      assert.deepEqual((await run("scene_get")).items, before.items);
      await drag();
      const dropped = await act("element_insert", () => page.mouse.up());
      await menu.waitFor({ state: "hidden" });
      assert.equal(dropped.items.length, 3);
      await undo([]);
      await btn(t.status.quickShapes).click();
      const created = await act("element_insert", () =>
        menu.locator("[data-picker-group] button").first().click(),
      );
      assert.equal(created.items.length, 3);
      await undo([]);
      await bar.locator("input:disabled").waitFor();
      assert(await size.isDisabled());
      for (const label of [
        r.textAlign,
        t.color.fillTitle,
        t.color.lineTitle,
        r.position,
        r.align,
        r.size,
      ]) {
        assert(await btn(label).isDisabled(), label);
      }
      const point = await page.locator('[data-canvas="page"]').evaluate((el) => {
        const p = new DOMPoint(490, 282).matrixTransform(el.getScreenCTM());
        return [p.x, p.y];
      });
      await act("selection_pick", () => page.mouse.click(...point));
      await bar.locator("input:enabled").waitFor();
      await btn(t.status.focusOff).click();
      await enter.waitFor();
      await role(page, "tablist", t.doc.tabs).waitFor();
      await role(page, "group", t.library.colorStrip).waitFor();
      assert.deepEqual((await run("scene_get")).selection.ids, [id]);
      await enter.click();
      await btn(t.color.lineTitle).click();
      await role(menu, "menuitem", r.menu.lineOptions).click();
      await page.locator('[data-editor-panel="style"]').waitFor();
      assert.equal(await bar.count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
    });
  }
} finally {
  await browser.close();
}
