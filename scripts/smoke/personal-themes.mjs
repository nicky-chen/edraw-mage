import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const folder = mkdtempSync(join(tmpdir(), "themes-"));
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const db = join(folder, lang + ".db");
    const preset = "Studio " + lang;
    let original, applied;
    for (const again of [false, true])
      await withBridge(db, async (call, url) => {
        const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
        if (!again) {
          original = await run("doc_new_from_template", { template: "mind_tree" });
          const invalid = { name: preset, theme: "violet", scheme: 0, extras: { width: -1 } };
          await assert.rejects(run("saved_themes", { kind: "save", preset: invalid }));
          assert.deepEqual(await run("saved_themes", { kind: "list" }), []);
        }
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width: lang === "zh" ? 1454 : 1100, height: 800 },
        });
        p.setDefaultTimeout(7000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        const by = (root, role, name) => root.getByRole(role, { name, exact: true });
        const dlg = by(p, "dialog", t.studio.tryTheme);
        const b = (name) => by(dlg, "button", name);
        const input = (name) =>
          [
            t.personalTheme.font,
            t.personalTheme.mine,
            t.personalTheme.width,
            t.personalTheme.dash,
          ].includes(name)
            ? by(dlg, "combobox", name)
            : dlg.getByLabel(name, { exact: true });
        const settle = () => dlg.locator("[aria-busy=false]").waitFor();
        const ready = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        const open = async () => {
          await by(p, "tab", t.tabs.design).click();
          await by(p, "button", t.ribbon.theme).first().click();
          await by(p, "menuitem", t.personalTheme.mine).click();
          await settle();
        };
        await p.goto(url);
        await p.locator('[data-doc-id="' + original.doc.id + '"]').click();
        await open();
        if (!again) {
          await dlg.locator("[data-theme-choice=violet]").click();
          const font = input(t.personalTheme.font);
          await font.locator("option").nth(1).waitFor({ state: "attached" });
          const [family] = await font.selectOption({ index: 1 });
          await input(t.personalTheme.width).selectOption("2");
          await input(t.personalTheme.dash).selectOption("dash");
          const preview = ready("theme_preview");
          await input(t.personalTheme.connector).fill("#229966");
          const sampled = await (await preview).json();
          await settle();
          await input(t.personalTheme.name).fill("  ");
          assert(await b(t.personalTheme.save).isDisabled());
          await input(t.personalTheme.name).fill(preset);
          await b(t.personalTheme.save).click();
          await dlg.getByText(t.personalTheme.saved, { exact: true }).waitFor();
          const [stored] = await run("saved_themes", { kind: "list" });
          assert.deepEqual(stored.extras, {
            font: family,
            width: 2,
            dash: "dash",
            connector: "#229966",
          });
          await assert.rejects(run("saved_themes", { kind: "save", preset: stored }));
          await input(t.personalTheme.name).fill(preset.toUpperCase());
          assert(await b(t.personalTheme.save).isDisabled());
          await p.keyboard.press("Escape");
          await dlg.waitFor({ state: "hidden" });
          assert.deepEqual((await run("scene_get")).items, original.items);
          await open();
          const loaded = ready("theme_preview");
          await input(t.personalTheme.mine).selectOption(preset);
          await loaded;
          await settle();
          assert(await dlg.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
          const change = ready("theme_apply");
          await b(t.common.apply).click();
          applied = await (await change).json();
          const links = applied.items.filter((i) => i.kind === "connector");
          assert(links.length > 0);
          assert(
            links.every((i) => i.stroke === "#229966" && i.stroke_width === 2 && i.dash === "dash"),
          );
          assert(applied.items.some((i) => i.text_style?.font_family === family));
          assert.deepEqual(applied.items, sampled.items);
          for (const [cmd, items] of [
            ["undo", original.items],
            ["redo", applied.items],
          ]) {
            const result = ready(cmd);
            await by(p, "button", t.qat[cmd]).first().click();
            assert.deepEqual((await (await result).json()).items, items);
          }
        } else {
          assert.deepEqual((await run("scene_get")).items, applied.items);
          await input(t.personalTheme.mine).selectOption(preset);
          await b(t.common.delete).click();
          await b(t.common.cancel).first().click();
          assert.equal((await run("saved_themes", { kind: "list" })).length, 1);
          await b(t.common.delete).click();
          const removal = ready("saved_themes");
          await b(t.common.confirm).click();
          assert.deepEqual(await (await removal).json(), []);
          assert.deepEqual((await run("scene_get")).items, applied.items);
        }
        assert.deepEqual(errors, []);
        await p.close();
        console.log(lang, again ? "重启与确认删除" : "校验、命名、保存、重新加载、预览、撤销重做");
      });
  }
} finally {
  await browser.close();
  rmSync(folder, { recursive: true, force: true });
}
