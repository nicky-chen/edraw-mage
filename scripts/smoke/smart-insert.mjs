import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const language of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const doc = await call("doc_new", { title: "Smart", zoom: 1 });
      const p = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: language === "zh" ? 1454 : 1100, height: 820 },
      });
      p.setDefaultTimeout(8000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const button = (root, name) => root.getByRole("button", { name, exact: true });
      const dialog = p.getByRole("dialog");
      const gallery = dialog.getByRole("complementary");
      const confirm = button(dialog, t.common.confirm);
      const scene = () => call("scene_get", { zoom: 1 });
      const after = async (command, act) => {
        const ready = p.waitForResponse((r) => r.url().endsWith("/" + command));
        await act();
        const r = await ready;
        assert(r.ok());
        return r.json();
      };
      const entry = button(p, t.ribbon.smartShape).first();
      const preview = async () => {
        await entry.click();
        await dialog.getByText(t.smart.required, { exact: true }).waitFor();
        assert(await confirm.isDisabled());
        await button(gallery, t.shape.ellipse).dragTo(button(dialog, t.smart.main));
        assert(await confirm.isDisabled());
        await button(dialog, t.smart.source).click();
        const sample = await after("smart_preview", () => button(gallery, t.shape.diamond).click());
        assert.deepEqual(
          sample.items.map((i) => i.shape),
          ["diamond", "diamond", "diamond", "diamond", "ellipse"],
        );
        await after("smart_preview", () => button(dialog, t.smart.snake).click());
        assert.deepEqual((await scene()).history, doc.history);
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.getByRole("tab", { name: t.tabs.symbols, exact: true }).click();
      await preview();
      await button(dialog, t.smart.clear).click();
      assert(await confirm.isDisabled());
      await dialog.getByText(t.smart.required, { exact: true }).waitFor();
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).items, []);
      await preview();
      const created = await after("arrange", () => confirm.click());
      assert.equal(created.items.length, 5);
      assert.equal(created.selection.ids.length, 5);
      assert.equal(created.selection.smart.rule.layout, "snake");
      assert.equal(created.history.undo.length, 1);
      assert.equal(new Set(created.items.map((i) => i.group_id)).size, 1);
      const edit = button(p, t.smart.edit).first();
      await after("smart_preview", () => edit.click());
      await after("smart_preview", () => button(dialog, t.smart.arc).click());
      const arc = await after("arrange", () => confirm.click());
      assert.equal(arc.selection.smart.rule.layout, "arc");
      assert.deepEqual(
        arc.items.map((i) => i.id),
        created.items.map((i) => i.id),
      );
      for (const [command, items] of [
        ["undo", created.items],
        ["undo", []],
        ["redo", created.items],
        ["redo", arc.items],
      ]) {
        const now = await after(command, () => button(p, t.qat[command]).click());
        assert.deepEqual(now.items, items);
      }
      assert.deepEqual(errors, []);
      await p.close();
      await call("doc_close", { id: doc.doc.id, zoom: 1 });
      const reopened = await call("doc_open", { id: doc.doc.id, zoom: 1 });
      assert.deepEqual(reopened.scene.items, arc.items);
      console.log(language, "空选区、必填、拖入、重置、取消、创建、重排、撤销重做与重开通过");
    });
  }
} finally {
  await browser.close();
}
