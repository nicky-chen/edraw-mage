import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

// 限定在测试页面内模拟系统剪贴板，实际应用内复制、剪切和撤销都经 Rust。
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    for (const gpu of [false, true]) {
      await withBridge(":memory:", async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const doc = await call("doc_new", { title: "Clipboard", zoom: 1 });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(12000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        await p.addInitScript(() => {
          window.reads = 0;
          Object.defineProperty(navigator, "clipboard", {
            value: {
              readText: async () => {
                window.reads++;
                return "Clipboard item";
              },
              writeText: async () => {},
            },
          });
        });
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        const canvas = p.locator("[data-canvas-viewport]");
        await canvas.waitFor();
        const scene = () => call("scene_get", { zoom: 1 });
        const fire = async (cmd, action) => {
          const ready = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
          await action();
          const res = await ready;
          assert(res.ok(), await res.text());
          return res.json();
        };
        const field = p.locator("[data-command-search]");
        const option = (id) =>
          p.locator('[role=option][id$=".home.' + id + '"],[role=option][id$="-home.' + id + '"]');
        const search = async (text, id) => {
          await field.fill(text);
          await option(id).waitFor();
          assert((await option(id).innerText()).includes(t.ribbon.groups.clipboard));
          if (id !== "formatPainter") assert(await option(id).locator("kbd").count());
          await option(id).click();
        };
        const button = (name) => p.getByRole("button", { name, exact: true }).first();
        const dialog = p.getByRole("dialog", { name: t.ribbon.clipboard.pasteSpecialTitle });
        const cancel = async (n) => {
          await dialog.getByRole("option").first().waitFor();
          await p.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
          assert.equal(await p.evaluate(() => window.reads), n);
          assert.deepEqual((await scene()).history, doc.history);
          assert.equal((await scene()).items.length, 0);
        };
        assert(await button(t.ribbon.copy).isDisabled());
        await canvas.click({ button: "right", position: { x: 110, y: 155 } });
        const menu = (id) => p.locator('[data-menu-id="' + id + '"]');
        await menu("paste").hover();
        await menu("paste-special").waitFor();
        assert(await menu("paste-here").isDisabled());
        assert.equal(await p.evaluate(() => window.reads), 0);
        await menu("paste-special").click();
        await cancel(1);
        await search(t.ribbon.clipboard.pasteSpecial, "pasteSpecial");
        await cancel(2);
        await canvas.focus();
        await p.keyboard.press("Control+Alt+v");
        await cancel(3);
        const sceneReplies = [];
        const measure = (response) => {
          if (/\/ipc\/(clipboard_import|scene_get)$/.test(response.url()))
            sceneReplies.push(response);
        };
        p.on("response", measure);
        const inserted = await fire("clipboard_import", () => search(t.ribbon.paste, "paste"));
        assert.equal(inserted.items[0].raw_text, "Clipboard item");
        assert.equal(inserted.history.undo.length, 1);
        const copied = await fire("clipboard", () => search(t.ribbon.copy, "copy"));
        p.off("response", measure);
        const measured = await Promise.all(sceneReplies.map(async response =>
          [response.url().split("/").pop(), (await response.body()).length],
        ));
        console.log(lang, gpu, "paste IPC bytes", measured);
        assert.deepEqual(measured.map(([name]) => name), ["clipboard_import"]);
        assert.deepEqual(copied.history, inserted.history);
        assert.equal(copied.doc.can_paste, true);
        await search(t.ribbon.formatPainter, "formatPainter");
        assert.equal(await button(t.ribbon.formatPainter).getAttribute("aria-pressed"), "true");
        await search(t.ribbon.formatPainter, "formatPainter");
        assert.equal(await button(t.ribbon.formatPainter).getAttribute("aria-pressed"), "false");
        await canvas.focus();
        await canvas.evaluate((el) => {
          for (const key of ["Delete", "ArrowRight", "x", "v"])
            el.dispatchEvent(
              new KeyboardEvent("keydown", {
                key,
                ctrlKey: key.length === 1,
                isComposing: true,
                bubbles: true,
              }),
            );
        });
        assert.deepEqual((await scene()).history, inserted.history);
        const cut = await fire("clipboard", () => search(t.ribbon.cut, "cut"));
        assert.equal(cut.items.length, 0);
        assert.equal(cut.history.undo.length, 2);
        await field.fill(t.ribbon.copy);
        await p.getByRole("listbox").first().waitFor();
        assert.equal(await option("copy").count(), 0);
        await field.press("Escape");
        const back = await fire("undo", () => button(t.qat.undo).click());
        assert.deepEqual(back.items, inserted.items);
        assert.deepEqual(errors, []);
        console.log(lang, gpu ? "GPU" : "SVG", "剪贴板、按键取消、格式刷、命令禁用及撤销通过");
        await p.close();
      });
    }
  }
} finally {
  await browser.close();
}
