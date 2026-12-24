import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const language of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      const native = process.env.EM_NATIVE === "1";
      if (!native) await useSvgFixture(call);
      const doc = await call("doc_new", { title: "Link", zoom: 1 });
      const box = async (dx) =>
        (
          await call("element_insert", {
            shape: "rectangle",
            x: doc.page.width / 2 + dx - 45,
            y: doc.page.height / 2 - 25,
            width: 90,
            height: 50,
            exact: true,
            zoom: 1,
          })
        ).selection.ids[0];
      const target = await box(120);
      const id = await box(-120);
      const link = "#draw?page=" + doc.page.id + "&shape=" + target;
      await call("element_link_set", { ids: [id], link, zoom: 1 });
      const p = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: 1454, height: 820 },
      });
      p.setDefaultTimeout(6500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const by = (role, name) => p.getByRole(role, { name, exact: true });
      const dialog = by("dialog", t.link.mapping);
      const scene = () => call("scene_get", { zoom: 1 });
      const source = (s) => s.items.find((i) => i.id === id);
      const after = async (command, act) => {
        const ready = p.waitForResponse((r) => r.url().endsWith("/" + command));
        await act();
        const r = await ready;
        assert(r.ok());
        return r.json();
      };
      const canvas = p.locator('[data-canvas="page"]');
      const xy = async (item) =>
        canvas.evaluate(
          (node, [x, y]) => {
            const at = new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
            return [at.x, at.y];
          },
          [item.x + item.width / 2, item.y + item.height / 2],
        );
      const click = async (count = 1) =>
        p.mouse.click(...(await xy(source(await scene()))), { clickCount: count });
      const input = p.locator("[data-canvas-viewport] [contenteditable=true]");
      const mapping = async (before, next, cancel = false) => {
        await by(
          "button",
          t.ribbon.moreOptionsNamed.replace("{{name}}", t.ribbon.hyperlink),
        ).click();
        await by("menuitem", t.link.mapping).click();
        await dialog.waitFor();
        const radio = (key) =>
          by(
            "radio",
            key === "shape" ? t.link.action : key === "hyperlink" ? t.link.title : t.link.normal,
          );
        assert(await radio(before).isChecked());
        await radio(next).check();
        if (cancel) await p.keyboard.press("Escape");
        else await after("element_link_set", () => by("button", t.common.confirm).click());
        await dialog.waitFor({ state: "hidden" });
        assert.equal(source(await scene()).link_click, cancel ? before : next);
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await canvas.waitFor();
      if (native)
        await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      await after("selection_pick", click);
      await by("tab", t.tabs.insert).click();
      await mapping(undefined, "shape", true);
      await mapping(undefined, "hyperlink");
      for (const [cmd, expected] of [
        ["undo", undefined],
        ["redo", "hyperlink"],
      ]) {
        const changed = await after(cmd, () => by("button", t.qat[cmd]).click());
        assert.equal(source(changed).link_click, expected);
      }
      const original = source(await scene());
      const [x, y] = await xy(original);
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 40, y + 40, { steps: 6 });
      await after("gesture_end", () => p.mouse.up());
      await p.waitForTimeout(450);
      const moved = await scene();
      assert.notEqual(source(moved).x, original.x);
      assert.deepEqual(moved.selection.ids, [id]);
      await click(2);
      await input.waitFor();
      await p.waitForTimeout(450);
      assert.deepEqual((await scene()).selection.ids, [id]);
      await p.keyboard.press("Escape");
      await input.waitFor({ state: "hidden" });
      const jump = async () =>
        assert.deepEqual((await after("selection_set", click)).selection.ids, [target]);
      await jump();
      await jump();
      await after("selection_pick", click);
      await p.keyboard.press("Escape");
      await p.waitForTimeout(450);
      assert.notEqual((await scene()).selection?.ids[0], target);
      await after("selection_pick", click);
      await mapping("hyperlink", "shape");
      await click();
      await input.waitFor();
      await p.keyboard.press("Escape");
      await input.waitFor({ state: "hidden" });
      await mapping("shape", undefined);
      await mapping(undefined, "hyperlink");
      assert.deepEqual(errors, []);
      await p.close();
      await call("doc_close", { id: doc.doc.id, zoom: 1 });
      const reopened = (await call("doc_open", { id: doc.doc.id, zoom: 1 })).scene;
      assert.equal(source(reopened).link_click, "hyperlink");
      const cleared = await call("element_link_set", { ids: [id], zoom: 1 });
      assert.equal(source(cleared).link_click, undefined);
      console.log(language, "映射取消、撤销重做、拖动、双击、单击跳转、编辑、重置、重开与移除通过");
    });
  }
} finally {
  await browser.close();
}
