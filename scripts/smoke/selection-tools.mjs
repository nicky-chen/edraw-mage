import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-tools-"));
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const db = join(root, lang + ".db");
    const labels = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const l = labels.interaction;
    let expected;
    await withBridge(db, async (call, url) => {
      if (!native) await useSvgFixture(call);
      const initial = await call("doc_new_from_template", {
        template: "order",
        title: "选区浮条",
        zoom: 1,
      });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1454, height: 902 },
      });
      p.setDefaultTimeout(5000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + initial.doc.id + '"]').click();
      await p.locator('[data-canvas="page"]').waitFor();
      if (native)
        await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      const tools = p.locator("[data-selection-tools]");
      const button = (name) => tools.getByRole("button", { name, exact: true });
      const act = async (cmd, action) => {
        const result = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        await action();
        const res = await result;
        assert(res.ok());
        return res.json();
      };
      const all = () => act("selection_all", () => p.keyboard.press(mod + "+a"));
      const input = p.getByRole("searchbox", { name: labels.qat.searchPlaceholder });
      for (const [term, kind] of [
        [labels.menu.selectAllConnectors, "connector"],
        [labels.menu.selectAllShapes, "shape"],
      ]) {
        await input.fill(term);
        await p.getByRole("option", { name: term }).first().waitFor();
        const result = await act("selection_by_kind", () => input.press("Enter"));
        const ids = initial.items.filter((item) => item.kind === kind).map((item) => item.id);
        assert(ids.length > 0);
        assert.deepEqual(result.selection.ids, ids);
        assert.deepEqual(result.history, initial.history);
        assert.equal(await input.inputValue(), "");
      }
      const selected = await all();
      await tools.waitFor();
      await button(l.pinTools).click();
      assert.equal(await tools.getAttribute("data-pinned"), "true");
      const full = await tools.boundingBox();
      await button(l.minimizeTools).click();
      const original = await tools.boundingBox();
      const grip = button(l.dragTools);
      const area = await p.locator("[data-canvas-viewport]").boundingBox();
      const drag = async (x, y, cancel = false) => {
        const b = await grip.boundingBox();
        await p.mouse.move(b.x + 8, b.y + 8);
        await p.mouse.down();
        await p.mouse.move(x, y, { steps: 5 });
        if (cancel) await p.keyboard.press("Escape");
        await p.mouse.up();
        return tools.boundingBox();
      };
      const moved = await drag(area.x + 80, area.y + 160);
      assert(moved.y > area.y + 100 && moved.y < area.y + 170);
      assert.notEqual(moved.y, original.y);
      assert.deepEqual(await drag(4, 4, true), moved);
      await grip.press("Shift+ArrowRight");
      const small = await tools.boundingBox();
      assert(Math.abs(small.x - moved.x - 10) <= 1);
      assert.deepEqual((await call("scene_get", { zoom: 1 })).history, selected.history);
      assert(small.height < full.height && small.width < full.width);
      await button(l.play).click();
      const pulses = p.locator("[data-flow-head]");
      await pulses.first().waitFor();
      assert.equal(
        await pulses.count(),
        selected.items.filter((i) => i.kind === "connector").length,
      );
      await button(labels.ribbon.select).click();
      await p.getByRole("menuitem", { name: l.deselect, exact: true }).click();
      await tools.waitFor({ state: "hidden" });
      assert.equal(await pulses.count(), 0);
      await all();
      await button(l.expandTools).waitFor();
      assert.deepEqual(await tools.boundingBox(), small);
      await button(l.expandTools).click();
      const edge = await drag(1450, 900);
      assert(Math.abs(area.x + area.width - edge.x - edge.width - 4) < 1);
      assert(Math.abs(area.y + area.height - edge.y - edge.height - 4) < 1);
      await button(l.unpinTools).click();
      assert.equal(await grip.count(), 0);
      await button(labels.ribbon.align).click();
      await p.getByRole("menuitem", { name: labels.ribbon.menu.alignLeft, exact: true }).waitFor();
      await p.keyboard.press("Escape");
      await button(labels.qat.settings).click();
      await p.locator('[data-editor-panel="style"]').waitFor();
      const sketch = () => act("element_style_set", () => button(l.sketch).click());
      const on = await sketch();
      for (const [index, i] of on.items.entries()) {
        const before = selected.items[index];
        if (i.kind !== "shape" && i.kind !== "connector") continue;
        assert(i.sketch);
        assert.equal(i.stroke_width, before.stroke_width);
        assert.deepEqual(i.ends, before.ends);
        assert.deepEqual(i.segments, before.segments);
        assert.notEqual(i.path, before.path);
      }
      const off = await sketch();
      assert.deepEqual(off.items, selected.items);
      const back = await act("undo", () => p.keyboard.press(mod + "+z"));
      assert.deepEqual(back.items, on.items);
      expected = on.items.map((i) => i.path);
      await all();
      for (const width of [1454, 960, 594]) {
        await p.setViewportSize({ width, height: width === 594 ? 740 : 902 });
        for (const label of [l.minimizeTools, l.expandTools]) {
          await button(label).click();
          const ok = await tools.evaluate((el) => {
            const box = el.getBoundingClientRect();
            const stage = el.parentElement.getBoundingClientRect();
            return (
              box.left >= stage.left &&
              box.right <= stage.right + 1 &&
              box.bottom <= stage.bottom &&
              el.scrollWidth <= el.clientWidth + 1 &&
              Array.from(el.querySelectorAll("button")).every((b) => {
                const r = b.getBoundingClientRect();
                return (
                  r.width > 0 &&
                  r.left >= box.left - 1 &&
                  r.right <= box.right + 1 &&
                  r.bottom <= box.bottom + 1
                );
              })
            );
          });
          assert(ok, lang + " " + width + " " + label);
        }
      }
      assert.deepEqual(errors, []);
      await p.close();
    });
    await withBridge(db, async (call) => {
      const saved = await call("doc_restore", { zoom: 1 });
      assert.deepEqual(
        saved.items.map((i) => i.path),
        expected,
      );
    });
    console.log(
      native ? "GPU" : "SVG",
      lang,
      "固定、缩小、菜单、选区播放、手绘与重开、594/960/1454 布局通过",
    );
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
