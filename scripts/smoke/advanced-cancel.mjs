import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(
      ":memory:",
      async (call, url) => {
        await useSvgFixture(call);
        const order = await call("doc_new_from_template", { template: "order", zoom: 1 });
        const ids = order.items
          .filter((i) => i.kind === "shape")
          .slice(0, 2)
          .map((i) => i.id);
        assert.equal(ids.length, 2);
        for (const width of [1100, 1454]) {
          const p = await browser.newPage({
            locale: lang === "zh" ? "zh-CN" : lang,
            viewport: { width, height: width === 1100 ? 700 : 902 },
          });
          const errors = [];
          p.on("pageerror", (e) => errors.push(e.message));
          p.on("request", (r) => {
            if (/^https?:/.test(r.url()) && !r.url().startsWith(url + "/")) errors.push(r.url());
          });
          p.setDefaultTimeout(8000);
          await p.addInitScript(() => {
            Object.defineProperty(navigator, "mediaDevices", {
              value: {
                getDisplayMedia: async () => {
                  window.denied = true;
                  throw new DOMException("cancel", "NotAllowedError");
                },
              },
            });
          });
          const btn = (name, parent = p) =>
            parent.getByRole("button", { name, exact: true }).first();
          const dialog = p.locator("[role=dialog][aria-modal=true]");
          const scene = () => call("scene_get", { zoom: 1 });
          const close = async () => {
            await p.keyboard.press("Escape");
            await dialog.waitFor({ state: "detached" });
          };
          const help = async (key) => {
            await btn(t.helpMenu.title).click();
            await p.getByRole("menuitem", { name: t.helpMenu[key], exact: true }).click();
          };
          for (const selected of [[], ids]) {
            await call("selection_set", { ids: selected, zoom: 1 });
            await p.goto(url);
            await p.locator('[data-doc-id="' + order.doc.id + '"]').click();
            await p.getByRole("tab", { name: t.tabs.advanced, exact: true }).click();
            const before = await scene();
            assert.deepEqual(before.selection?.ids ?? [], selected);
            const unchanged = async (name) => {
              const after = await scene();
              for (const field of ["items", "history", "page", "selection"])
                assert.deepEqual(after[field], before[field], name + " " + field);
            };
            for (const key of [
              "historyVersions",
              "fileRecovery",
              "fileEncrypt",
              "spellCheck",
              "find",
            ]) {
              await btn(t.ribbon[key]).click();
              await dialog.waitFor();
              if (key === "fileEncrypt") {
                for (const input of await dialog.locator("input[type=password]").all())
                  await input.fill("x");
                await btn(t.protect.save, dialog).click();
                await dialog.getByText(t.protect.minimum).waitFor();
              }
              if (key === "fileRecovery" || key === "find") {
                await dialog.getByRole("searchbox").fill("missing-4242");
              }
              await close();
              await unchanged(key);
            }
            await btn(t.ribbon.dataShapes).click();
            const panel = p.locator("[data-shape-data]");
            await panel.waitFor();
            assert(await btn(t.shapeData.title, panel).isDisabled());
            await btn(t.ribbon.dataShapes).click();
            await panel.waitFor({ state: "hidden" });
            await btn(t.ribbon.screenshot).click();
            await p.waitForFunction(() => window.denied);
            await dialog.waitFor({ state: "hidden" });
            await unchanged("capture");
            await help("news");
            await dialog.getByText(t.helpMenu.newBody).waitFor();
            await close();
            await help("keys");
            await btn(t.helpMenu.customize, dialog).click();
            await btn(t.ribbon.formatPainter, dialog).click();
            await p.keyboard.press("Control+s");
            await dialog.getByText(t.helpMenu.conflict).waitFor();
            await p.keyboard.press("Control+Alt+m");
            await btn(t.helpMenu.defaults, dialog).click();
            const restore = p.getByRole("dialog", { name: t.helpMenu.resetTitle });
            await restore.waitFor();
            await p.keyboard.press("Escape");
            await restore.waitFor({ state: "hidden" });
            assert(await btn(t.ribbon.formatPainter, dialog).locator("kbd").count());
            await btn(t.helpMenu.back, dialog).click();
            const leave = p.getByRole("dialog", { name: t.helpMenu.saveChanges });
            await btn(t.common.cancel, leave).click();
            await leave.waitFor({ state: "hidden" });
            assert(await btn(t.ribbon.formatPainter, dialog).locator("kbd").count());
            await p.keyboard.press("Escape");
            await btn(t.helpMenu.discard, leave).click();
            await btn(t.helpMenu.customize, dialog).waitFor();
            await close();
            assert.equal((await call("app_settings_get")).key_bindings, undefined);
            await help("guide");
            await p.locator('[data-editor-panel="guide"]').waitFor();
            await unchanged("help");
            console.log(
              lang,
              width,
              selected.length,
              "高级工具、拒绝共享、快捷键冲突及取消、离线帮助通过",
            );
          }
          assert.deepEqual(errors, []);
          await p.close();
        }
      },
      undefined,
      180000,
    );
  }
} finally {
  await browser.close();
}
