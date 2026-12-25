// 顶部快捷栏的五个下拉。测试库保留三十多次编辑，验证长历史折叠项的实际跳转。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";
import { checkRows } from "./ribbon-hit.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(
      ":memory:",
      async (call, url) => {
        await useSvgFixture(call);
        const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
        const start = await run("doc_new", { title: "History" });
        for (let i = 0; i < 36; i++) {
          await run("element_insert", {
            shape: "rectangle",
            x: 70 + (i % 6) * 70,
            y: 100 + Math.floor(i / 6) * 70,
            width: 50,
            height: 40,
            exact: true,
          });
        }
        const before = await run("scene_get");
        assert.equal(before.history.undo.length, 36);
        const p = await browser.newPage({ locale: lang === "zh" ? "zh-CN" : lang });
        p.setDefaultTimeout(12000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        await p.goto(url);
        await p.locator('[data-doc-id="' + start.doc.id + '"]').click();
        const bar = p.locator(".editor-commands");
        const popup = p.locator(".ribbon-popup:visible").first();
        const option = (label) => bar.getByRole("button", { name: label, exact: true });
        const checkFocus = async (label) => {
          assert(
            await popup.evaluate((el) => {
              const b = el.getBoundingClientRect();
              const f = document.activeElement;
              const r = f.getBoundingClientRect();
              return (
                el.contains(f) &&
                b.left >= 0 &&
                b.right <= innerWidth + 1 &&
                b.top >= 0 &&
                b.bottom <= innerHeight + 1 &&
                f.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
              );
            }),
            label,
          );
        };
        for (const [width, height] of [
          [1100, 700],
          [1454, 902],
        ]) {
          await p.setViewportSize({ width, height });
          await p.mouse.move(1, 1);
          const record = { issues: [] };
          const inspect = async (label, history = false) => {
            const trigger = option(label);
            await trigger.press("ArrowDown");
            await popup.waitFor();
            await checkFocus(label);
            if (history) assert.equal(await popup.getByRole("menuitem").count(), 30);
            await checkRows(popup, record, label);
            for (const key of ["End", "Home"]) {
              await p.keyboard.press(key);
              await checkFocus(label + " " + key);
            }
            await p.keyboard.press("Escape");
            await popup.waitFor({ state: "hidden" });
            assert(await trigger.evaluate((el) => el === document.activeElement), label);
          };
          for (const label of [t.qat.moreSaveOptions, t.qat.export, t.helpMenu.title])
            await inspect(label);
          const quick = p.locator("[data-quick-access]");
          const customize = quick.locator("[data-quick-customize]");
          for (const label of [t.qat.fileMenu.import, t.qat.export, t.ribbon.bold]) {
            await customize.click();
            await popup.getByRole("menuitemcheckbox", { name: label, exact: true }).click();
            await quick.getByRole("button", { name: label, exact: true }).waitFor();
          }
          assert.equal(await option(t.qat.export).count(), 1);
          await inspect(t.qat.export);
          await customize.click();
          await popup.getByRole("menuitemcheckbox", { name: t.qat.belowRibbon }).click();
          await p.locator('[data-quick-access="below"]').waitFor();
          await quick.getByRole("button", {name:t.qat.export, exact:true}).click();
          await popup.getByRole("menuitem", { name: t.qat.fileMenu.print, exact: true }).waitFor();
          await p.keyboard.press("Escape");
          await customize.click();
          await popup.getByRole("menuitem", { name: t.qat.resetQuick }).click();
          await p.locator('[data-quick-access="top"]').waitFor();
          assert.equal(await quick.getByRole("button", {name:t.qat.export, exact:true}).count(), 0);
          assert.deepEqual((await run("scene_get")).history, before.history);
          const jump = async (dir, label) => {
            await inspect(label, true);
            await option(label).press("ArrowDown");
            await popup.waitFor();
            await p.keyboard.press("End");
            await checkFocus(label);
            const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + dir + "_to"));
            await p.keyboard.press("Enter");
            const res = await response;
            assert(res.ok());
            return res.json();
          };
          const undo = await jump("undo", t.history.undoOptions);
          assert.deepEqual(undo.items, start.items);
          assert.equal(undo.history.redo.length, 36);
          const redo = await jump("redo", t.history.redoOptions);
          assert.deepEqual(redo.items, before.items);
          assert.deepEqual(redo.history, before.history);
          assert.deepEqual(redo.pages, before.pages);
          assert.deepEqual(record.issues, []);
          assert.deepEqual(errors, []);
          console.log(lang, width, record.hits, "quick menu targets and 36 undo/redo OK");
        }
        await p.close();
      },
      undefined,
      120000,
    );
  }
} finally {
  await browser.close();
}
