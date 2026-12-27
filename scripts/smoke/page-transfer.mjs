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
      const third = await add();
      await run("layer_add", { name: "Notes" });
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
      const footer = role("button", t.status.togglePreview);
      const ribbon = role("button", t.ribbon.pagePreview);
      const strip = role("region", t.ribbon.pagePreview);
      const previewState = async (on) => {
        await strip.waitFor({ state: on ? "visible" : "hidden" });
        for (const toggle of [footer, ribbon])
          assert.equal(await toggle.getAttribute("aria-pressed"), String(on));
      };
      const prior = await run("scene_get");
      await footer.focus();
      await p.keyboard.press("Space");
      await previewState(true);
      assert(await strip.locator('[aria-current="page"]').evaluate(el => el === document.activeElement));
      await ribbon.click();
      await previewState(false);
      await ribbon.click();
      await previewState(true);
      await footer.click();
      await previewState(false);
      const after = await run("scene_get");
      for (const key of ["page", "selection", "history"])
        assert.deepEqual(after[key], prior[key]);
      await footer.click();
      await save(p.locator('[data-preview-page="' + other.page.id + '"]'), 1);
      const cards = p.locator("[data-preview-page]");
      const confirmDelete = role("dialog", t.status.deletePage);
      const prompt = async (item) => {
        await item.click({ button: "right" });
        await role("menuitem", t.menu.page.delete).click();
        await confirmDelete.waitFor();
        assert((await confirmDelete.innerText()).includes(original.pages[0].name));
        assert(await confirmDelete.getByRole("button", { name: t.common.cancel, exact: true })
          .evaluate((button) => button === document.activeElement));
      };
      await prompt(tab);
      await p.keyboard.press("Escape");
      await confirmDelete.waitFor({ state: "hidden" });
      assert.deepEqual((await run("scene_get")).history, original.history);
      const checkPage = async (response, expected, pages = original.pages) => {
        const scene = await (await response).json();
        assert.deepEqual(scene.pages, pages);
        assert.equal(scene.page.id, expected.page.id);
        const index = pages.findIndex((v) => v.id === expected.page.id);
        await p.locator(`[data-page-tab="${index}"][aria-selected="true"]`).waitFor();
        await p.locator(`[data-preview-page="${expected.page.id}"][aria-current="page"]`).waitFor();
        return scene;
      };
      const replay = async (cmd, expected, pages) => {
        const response = ready(cmd);
        await role("button", t.qat[cmd]).first().click();
        return checkPage(response, expected, pages);
      };
      const switchTo = async (index, expected, pages) => {
        const response = ready("page");
        await p.locator(`[data-page-tab="${index}"]`).click();
        await checkPage(response, expected, pages);
      };
      // 在别页撤回或重做图层变更，页签、预览与当前画布都要回到图层所在页。
      await switchTo(0, source);
      assert.deepEqual((await replay("undo", third, third.pages)).page.layers, third.page.layers);
      await switchTo(1, other, third.pages);
      assert.deepEqual((await replay("redo", third)).page.layers, original.page.layers);
      await prompt(cards.first());
      const removed = ready("page");
      await confirmDelete.getByRole("button", { name: t.menu.page.delete, exact: true }).click();
      assert.deepEqual((await (await removed).json()).pages.map((v) => v.id),
        original.pages.slice(1).map((v) => v.id));
      await replay("undo", source);
      await switchTo(1, other);
      const beforeDrag = await run("scene_get");
      const drag = async () => {
        const a = await cards.nth(0).boundingBox();
        const b = await cards.nth(2).boundingBox();
        await p.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
        await p.mouse.down();
        await p.mouse.move(b.x + b.width * 0.8, b.y + b.height / 2, { steps: 7 });
        await p.locator("[data-preview-drop]").waitFor();
      };
      await drag();
      await p.keyboard.press("Escape");
      await p.mouse.up();
      await p.locator("[data-preview-drop]").waitFor({ state: "hidden" });
      const cancelledDrag = await run("scene_get");
      for (const key of ["pages", "page", "history"])
        assert.deepEqual(cancelledDrag[key], beforeDrag[key]);
      await drag();
      const order = ready("page");
      await p.mouse.up();
      const sorted = await (await order).json();
      assert.deepEqual(sorted.pages.map((v) => v.id), [1, 2, 0].map((i) => original.pages[i].id));
      assert.equal(sorted.page.id, beforeDrag.page.id);
      await replay("undo", other);
      await replay("redo", other, sorted.pages);
      await replay("undo", other);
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
        "删除确认、拖动排序与取消、指定非当前页另存与回读、页签取消、预览多选、末页保护、跨文件移动、撤销重做、新文件、重启、链接重编通过",
      );
    });
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
