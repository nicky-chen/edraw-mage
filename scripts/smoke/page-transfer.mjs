import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";
const root = mkdtempSync(join(tmpdir(), "transfer-"));
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const db = join(root, lang + ".db");
    let dest, source, first, second, archives = [];
    await withBridge(db, async (call, url) => {
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      dest = await run("doc_new", { title: "A" });
      source = await run("doc_new", { title: "B" });
      const insert = async () =>
        (
          await run("element_insert", {
            shape: "ellipse",
            x: 150,
            y: 210,
            width: 50,
            height: 60,
            exact: true,
          })
        ).selection.ids[0];
      first = await insert();
      const add = () => run("page", { action: { kind: "add" } });
      const other = await add();
      second = await insert();
      await run("element_link_set", {
        link: "#draw?page=" + source.page.id + "&shape=" + first,
        link_click: "hyperlink",
        ids: [second],
      });
      await add();
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: lang === "zh" ? 1454 : 1100, height: 860 },
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(7500);
      const role = (r, name) => p.getByRole(r, { name, exact: true });
      const dlg = role("dialog", t.transfer.title);
      const button = (name) => dlg.getByRole("button", { name, exact: true });
      const ok = button(t.common.confirm);
      const keep = role("checkbox", t.transfer.keep);
      const ready = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      const start = async (where) => {
        await where.click({ button: "right" });
        await role("menuitem", t.transfer.title).click();
        await dlg.waitFor();
        assert(await keep.isChecked());
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + source.doc.id + '"]').click();
      const original = await run("scene_get");
      const tab = p.locator('[data-page-tab="0"]');
      const save = async (where, index) => {
        const before = await run("scene_get");
        await where.click({ button: "right" });
        const download = p.waitForEvent("download");
        await role("menuitem", t.transfer.savePage).click();
        const file = await download;
        const title = original.pages[index].name;
        assert.equal(file.suggestedFilename(), title + ".emage");
        archives.push({ title, data: readFileSync(await file.path()).toString("base64") });
        const after = await run("scene_get");
        for (const key of ["doc", "page", "pages", "selection", "history"])
          assert.deepEqual(after[key], before[key]);
      };
      await save(tab, 0);
      await start(tab);
      const name = role("textbox", t.transfer.name);
      await name.fill(" ");
      assert(await ok.isDisabled());
      await p.keyboard.press("Escape");
      await dlg.waitFor({ state: "hidden" });
      assert.equal((await call("doc_list")).length, 2);
      assert.deepEqual((await run("scene_get")).history, original.history);
      await role("tab", t.tabs.view).click();
      await role("button", t.ribbon.pagePreview).click();
      await save(p.locator('[data-preview-page="' + other.page.id + '"]'), 1);
      await start(p.locator('[data-preview-page="' + other.page.id + '"]'));
      const boxes = dlg.getByRole("group", { name: t.transfer.choose }).getByRole("checkbox");
      assert(await boxes.nth(1).isChecked());
      await boxes.nth(0).check();
      await boxes.nth(2).check();
      await keep.uncheck();
      assert(await ok.isDisabled());
      await boxes.nth(2).uncheck();
      await role("combobox", t.transfer.destination).selectOption(dest.doc.id);
      const move = ready("page");
      await ok.click();
      const moved = await (await move).json();
      assert.equal(moved.pages.length, 1);
      assert.equal(moved.history.undo.length, original.history.undo.length + 1);
      await dlg.waitFor({ state: "hidden" });
      for (const [cmd, pages] of [
        ["undo", original.pages],
        ["redo", moved.pages],
        ["undo", original.pages],
      ]) {
        const pending = ready(cmd);
        await role("button", t.qat[cmd]).first().click();
        assert.deepEqual((await (await pending).json()).pages, pages);
      }
      await start(tab);
      await name.fill("C");
      const copy = ready("page");
      await ok.click();
      assert.deepEqual((await (await copy).json()).pages, original.pages);
      await p.getByRole("tab", { name: "C", exact: true }).waitFor();
      assert.deepEqual(errors, []);
      await p.close();
    });
    await withBridge(db, async (call) => {
      const docs = await call("doc_list");
      const open = async (id) => (await call("doc_open", { id, zoom: 1 })).scene;
      assert.equal((await open(source.doc.id)).pages.length, 3);
      const other = await open(dest.doc.id);
      assert.equal(new Set(other.pages.map((p) => p.name)).size, 3);
      const pages = await call("pages_render");
      const a = pages[1].items[0],
        b = pages[2].items[0];
      assert.notEqual(a.id, first);
      assert.notEqual(b.id, second);
      assert.equal(b.link, "#draw?page=" + pages[1].id + "&shape=" + a.id);
      assert.equal(b.link_click, "hyperlink");
      const copy = await open(docs.find((d) => d.title === "C").id);
      assert.equal(copy.pages.length, 1);
      assert.notEqual(copy.items[0].id, a.id);
      assert.notEqual(copy.items[0].id, first);
      assert.equal(archives.length, 2);
      for (const { title, data } of archives) {
        const { scene } = await call("project", { kind: "import", data });
        assert.equal(scene.doc.title, title);
        assert.equal(scene.pages.length, 1);
        assert.equal(scene.pages[0].name, title);
        assert.notEqual(scene.doc.id, source.doc.id);
        assert.equal(scene.items.length, 1);
        assert(![first, second].includes(scene.items[0].id));
      }
      console.log(
        lang,
        "指定非当前页另存与回读、页签取消、预览多选、末页保护、跨文件移动、撤销重做、新文件、重启、链接重编通过",
      );
    });
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
