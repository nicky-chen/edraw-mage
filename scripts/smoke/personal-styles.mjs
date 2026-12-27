import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-saved-styles-"));
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const db = join(dir, lang + ".db");
    const sql = (query) => execFileSync("sqlite3", [db, query], { encoding: "utf8" }).trim();
    sql(
      "CREATE TABLE saved_styles(id TEXT PRIMARY KEY,family TEXT NOT NULL,preset TEXT NOT NULL,UNIQUE(family,preset))",
    );
    const label = t.ribbon;
    const name = "App " + lang;
    let doc, id, catalog;
    for (const restart of [false, true])
      await withBridge(db, async (call, url) => {
        await useSvgFixture(call);
        const run = (method, req = {}) => call(method, { zoom: 1, ...req });
        const scene = () => run("scene_get");
        const list = () => run("saved_styles", { kind: "list" });
        if (!restart) {
          const initial = await run("doc_new", { title: "Style" });
          doc = initial.doc.id;
          const x = initial.page.width / 2,
            y = initial.page.height / 2;
          const text = (await run("text_insert", { x: x - 80, y: y - 100, width: 160, height: 24 }))
            .selection.ids[0];
          await run("text_commit", { id: text, content: "Style" });
          await run("saved_styles", { kind: "save", element: text });
          const line = await run("connector_insert", {
            start: { x: x - 80, y: y + 100 },
            end: { x: x + 80, y: y + 100 },
            connector: "straight",
          });
          await run("saved_styles", { kind: "save", element: line.selection.ids[0] });
          const shape = await run("element_insert", {
            shape: "rectangle",
            x: x - 45,
            y: y - 25,
            width: 90,
            height: 50,
            exact: true,
          });
          id = shape.selection.ids[0];
        } else {
          assert.deepEqual(await list(), catalog);
          assert.equal(sql("SELECT name FROM saved_styles WHERE family='shape'"), name);
          assert.equal(sql("PRAGMA integrity_check"), "ok");
        }
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width: restart ? 1100 : 1454, height: restart ? 700 : 902 },
        });
        p.setDefaultTimeout(6000);
        const button = (n, root = p) => root.getByRole("button", { name: n, exact: true });
        const more = button(label.stylesMore);
        const popup = p.getByRole("menu", { name: label.stylesMore, exact: true });
        const response = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        const act = async (cmd, b) => {
          const pending = response(cmd);
          await b.click();
          const result = await pending;
          assert(result.ok(), cmd);
          return result.json();
        };
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc + '"]').click();
        const target = p.locator('[data-canvas=content] [data-element-id="' + id + '"]').first();
        await target.click();
        await p.waitForFunction(
          (s) => document.querySelector('[aria-label="' + s + '"]')?.disabled === false,
          label.stylesMore,
        );
        const before = await scene();
        assert.deepEqual(before.selection.ids, [id]);
        await button(t.library.collapseAll).click();
        await button(t.library.expandAll).click();
        const filter = button(t.studio.filter);
        await filter.click();
        assert.equal(await filter.getAttribute("aria-expanded"), "true");
        const scopes = p.getByRole("group", { name: t.studio.filter, exact: true });
        const used = button(t.studio.used, scopes);
        await used.click();
        assert.equal(await used.getAttribute("aria-pressed"), "true");
        const symbols = p.locator("aside [data-symbol-id]");
        await p.locator('[data-library="filter/used"] [data-symbol-id="rectangle"]').waitFor({ timeout: 20000 });
        assert.deepEqual(await symbols.evaluateAll((els) => els.map((el) => el.dataset.symbolId)), ["rectangle"]);
        await button(t.studio.allSymbols, scopes).click();
        assert.equal(await used.getAttribute("aria-pressed"), "false");
        assert((await symbols.count()) > 1);
        await filter.click();
        assert.equal(await filter.getAttribute("aria-expanded"), "false");
        assert.deepEqual((await scene()).selection, before.selection);
        await more.click();
        const preview = button(label.stylesRecommended + " 2", popup);
        await preview.hover();
        assert.equal(await preview.locator("svg").count(), 1);
        assert.deepEqual((await scene()).history, before.history);
        if (!restart) {
          await act("element_style_set", preview);
          await more.click();
          const prior = await scene();
          await act("saved_styles", button(label.stylesSave, popup));
          await button(label.stylesEdit, popup).click();
          const rename = label.stylesRename.replace("{{index}}", "1");
          const trigger = button(rename, popup);
          const input = popup.getByRole("textbox", { name: rename });
          await trigger.click();
          await input.fill("discard");
          await input.press("Escape");
          assert.equal(await trigger.innerText(), label.stylesMine + " 1");
          await trigger.click();
          await input.fill("   ");
          assert(await button(t.common.confirm, popup).isDisabled());
          await input.fill(name);
          const result = response("saved_styles");
          await input.press("Enter");
          assert((await result).ok());
          await trigger.waitFor();
          assert.equal(await trigger.innerText(), name);
          await button(label.stylesDone, popup).click();
          catalog = await act("saved_styles", button(label.stylesSave, popup));
          for (const family of ["shape", "text", "connector"])
            assert.equal(catalog[family].length, 1);
          assert.deepEqual((await scene()).history, prior.history);
          assert.deepEqual((await scene()).selection, prior.selection);
          await p.keyboard.press("Escape");
          await p.close();
          const recommended = await run("quick_style_catalog", { theme: "default" });
          await run("theme_apply", { theme: "business" });
          assert.notDeepEqual(await run("quick_style_catalog", { theme: "business" }), recommended);
          assert.deepEqual(await list(), catalog);
        } else {
          const restored = button(name, popup);
          await restored.hover();
          assert.equal(await restored.locator("svg").count(), 1);
          const applied = await act("element_style_set", restored);
          assert.equal(applied.items.find((el) => el.id === id).fill, catalog.shape[0].fill.color);
          assert.equal(applied.history.undo.length, 1);
          await more.click();
          await button(label.stylesEdit, popup).click();
          const removed = await act(
            "saved_styles",
            button(label.stylesRemove.replace("{{index}}", "1"), popup),
          );
          assert.deepEqual(removed, { ...catalog, shape: [] });
          assert.deepEqual((await scene()).history, applied.history);
          await p.keyboard.press("Escape");
          const undo = await act("undo", button(t.qat.undo));
          assert.deepEqual(undo.items, before.items);
          await p.close();
        }
      });
    console.log(
      lang,
      "旧库升级、推荐预览、图库筛选、三类分存、改名、切主题、重启、应用与撤销、删除通过",
    );
  }
} finally {
  await browser.close();
  rmSync(dir, { force: true, recursive: true });
}
