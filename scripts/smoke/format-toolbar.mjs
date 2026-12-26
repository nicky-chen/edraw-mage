// 在独立内存库验证选区格式入口、真实菜单命中、撤销及模板切换。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
const native = process.env.EM_NATIVE === "1";
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const l = t.interaction;
    const r = t.ribbon;
    const quick = (name) => l.formatAction.replace("{{name}}", name);
    await withBridge(":memory:", async (call, url) => {
      if (!native) await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "Format" });
      const insert = async (cmd, req) => (await run(cmd, req)).selection.ids[0];
      const text = await insert("text_insert", {
        x: 170,
        y: 180,
        width: 120,
        height: 48,
        auto_fit: "none",
        content: "Title",
      });
      const line = await insert("connector_insert", {
        start: { x: 170, y: 340 },
        end: { x: 350, y: 340 },
        connector: "straight",
      });
      const shape = await insert("element_insert", {
        shape: "rectangle",
        x: 310,
        y: 240,
        width: 130,
        height: 60,
        exact: true,
      });
      await run("text_commit", { id: shape, content: "Format" });
      const page = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1454, height: 902 },
      });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const open = async (id, document = doc) => {
        if (native && page.url() !== "about:blank") await page.waitForLoadState("networkidle");
        const before = await run("selection_set", { ids: [id] });
        await page.goto(url);
        await page.locator('[data-doc-id="' + document.id + '"]').click();
        await page.locator("[data-canvas-viewport]").waitFor();
        if (native)
          await page.locator('canvas[data-native-canvas="gpu"][data-current=true]').waitFor();
        return before;
      };
      const bar = page.locator("[data-format-tools]");
      const button = (name) => bar.getByRole("button", { name: quick(name), exact: true });
      const act = async (cmd, action) => {
        const result = page.waitForResponse((res) => res.url().endsWith("/ipc/" + cmd));
        await action();
        const response = await result;
        assert(response.ok(), cmd);
        return response.json();
      };
      const undo = async (before) => {
        const result = await act("undo", () => page.keyboard.press(mod + "+z"));
        assert.deepEqual(result.items, before.items);
        assert.equal(result.history.undo.length, before.history.undo.length);
      };
      const checkLayout = async (width) => {
        await page.setViewportSize({ width, height: width === 594 ? 740 : 902 });
        await page.evaluate(
          () =>
            new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done()))),
        );
        await page.waitForFunction(() => {
          const toolbar = document.querySelector("[data-format-tools]");
          const rect = toolbar.getBoundingClientRect();
          const view = document.querySelector("[data-canvas-viewport]").getBoundingClientRect();
          return (
            rect.left >= view.left &&
            rect.top >= view.top &&
            rect.right <= view.right &&
            rect.bottom <= view.bottom &&
            [...toolbar.querySelectorAll("button:enabled,input:enabled")].every((node) => {
              const b = node.getBoundingClientRect();
              return (
                !b.width ||
                node.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
              );
            })
          );
        });
      };
      const before = await open(shape);
      const find = (scene) => scene.items.find((item) => item.id === shape);
      await bar.waitFor();
      assert.equal(await bar.locator("[data-search-command]").count(), 0);
      const bold = await act("text_style_set", () => button(r.bold).click());
      assert(find(bold).text_style.bold);
      await undo(before);
      const size = bar.getByRole("textbox", { name: quick(r.fontSize), exact: true });
      await size.fill("22");
      const bigger = await act("text_style_set", () => size.press("Enter"));
      assert.equal(find(bigger).text_style.font_size, 22);
      await undo(before);
      for (const label of [
        r.fontName,
        r.fontSize,
        r.textAlign,
        r.groups.styles,
        r.replaceShape,
        r.line,
      ]) {
        await button(label).click();
        const popup = bar.getByRole("menu").first();
        await popup.waitFor();
        const box = await popup.boundingBox();
        assert(
          box.height > 40 && box.y >= 0 && box.y + box.height <= 903,
          label + JSON.stringify(box),
        );
        await page.keyboard.press("Escape");
        await popup.waitFor({ state: "hidden" });
        await bar.waitFor();
      }
      const indicator = bar.locator("[data-format-paints] [data-color-bar]").first();
      const oldPaint = await indicator.getAttribute("style");
      // IPC 响应可能早于视图刷新，等当前色条更新，再检查它与文档颜色是否吻合。
      const checkPaint = async (color) => {
        await page.waitForFunction((color) => {
          const chip = document.querySelector("[data-format-paints] [data-color-bar]");
          const sample = document.createElement("span");
          sample.style.backgroundColor = color;
          return chip?.style.backgroundColor === sample.style.backgroundColor;
        }, color);
      };
      await button(r.fill).click();
      const chip = bar.locator("[data-palette-chip]").nth(29);
      const changed = await act("element_style_set", () => chip.click());
      assert.notEqual(find(changed).fill, find(before).fill);
      await checkPaint(find(changed).fill);
      assert.notEqual(await indicator.getAttribute("style"), oldPaint);
      await undo(before);
      await checkPaint(find(before).fill);
      assert.equal(await indicator.getAttribute("style"), oldPaint);
      await bar.getByRole("button", { name: l.pinTools, exact: true }).click();
      for (const width of [1454, 960, 594, 1454]) {
        await checkLayout(width);
        if (width === 594) {
          await button(l.more).click();
          await bar.getByRole("menuitem", { name: t.qat.settings, exact: true }).waitFor();
          await page.keyboard.press("Escape");
        }
        const full = await bar.boundingBox();
        await bar.getByRole("button", { name: l.minimizeTools, exact: true }).click();
        await checkLayout(width);
        const small = await bar.boundingBox();
        console.log(lang, width, full.width, full.height, small.width, small.height);
        assert(full.height <= (width === 1454 ? 70 : 110), JSON.stringify(full));
        assert(small.height <= full.height, "compact " + width);
        await bar.getByRole("button", { name: l.expandTools, exact: true }).click();
      }
      await button(t.qat.settings).click();
      await page.locator('[data-editor-panel="style"]').waitFor();
      await checkLayout(1454);
      await run("arrange", { action: { kind: "set_protection", aspect: "text", on: true } });
      await open(shape);
      assert(await button(r.bold).isDisabled());
      assert(await button(r.fill).isEnabled());
      await run("arrange", { action: { kind: "set_protection", aspect: "style", on: true } });
      await open(shape);
      assert(await button(r.line).isDisabled());
      assert(await button(r.groups.styles).isDisabled());
      await open(text);
      assert(await button(r.bold).isEnabled());
      assert.equal(await button(r.replaceShape).count(), 0);
      const lineBefore = await open(line);
      const route = async () => {
        await button(r.line).click();
        await bar
          .getByRole("menuitem", { name: t.panel.lineKind, exact: true })
          .press("ArrowRight");
        return bar.locator("[data-cascade]:visible");
      };
      for (const kind of ["orthogonal", "bezier", "curved", "freehand"]) {
        const popup = await route();
        const changed = await act("element_style_set", () =>
          popup.getByRole("button", { name: r.lineTypes[kind], exact: true }).click(),
        );
        assert.equal(changed.items.find((i) => i.id === line).connector_kind, kind);
        await undo(lineBefore);
      }
      const popup = await route();
      const avoid = popup.getByRole("menuitemcheckbox", { name: r.tools.avoid });
      const old = await avoid.getAttribute("aria-checked");
      const edited = await act("element_style_set", () => avoid.click());
      assert.equal(edited.items.find((i) => i.id === line).avoid ?? true, old !== "true");
      await undo(lineBefore);
      assert.equal(await button(r.fill).count(), 0);
      await button(l.play).click();
      await page.locator("[data-flow-head]").waitFor();
      await button(l.play).click();
      await page.locator("[data-flow-head]").waitFor({ state: "hidden" });
      const order = await run("doc_new_from_template", { template: "order", title: "Flow" });
      const id = order.items.find((it) => it.kind === "shape" && !it.locked).id;
      await open(id, order.doc);
      const enter = page.getByRole("button", { name: l.quickFormat, exact: true });
      await enter.click();
      await button(t.start.sub[order.doc.workspace.subcategory]).click();
      await enter.waitFor();
      assert.equal(await bar.count(), 0);
      assert.deepEqual(errors, []);
      await page.close();
      console.log(lang, native ? "GPU" : "SVG", "format toolbar OK");
    });
  }
} finally {
  await browser.close();
}
