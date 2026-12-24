import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const L = t.localLibrary;
    await withBridge(":memory:", async (call, url) => {
      const edit = (kind, options) => call("library_edit", {kind, ...options});
      const pack = JSON.parse(readFileSync("design/stencils/demo.json", "utf8"));
      const point = { x: 0.5, y: 0, name: "A", perimeter: false };
      pack.stencils[0].connections = [point];
      const id = await edit("create", {name:"Alpha"});
      const empty = await edit("create", {name:"Beta"});
      await edit("import", {id, json: JSON.stringify(pack)});
      const doc = await call("doc_new", {title: "Test"});
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: {width:lang === "zh" ? 1454 : 1100, height:800},
      });
      const errors = [];
      p.on("pageerror", e => errors.push(e.message));
      p.setDefaultTimeout(6500);
      const role = (r, name) => p.getByRole(r, {name, exact:true});
      const item = name => role("menuitem", name);
      const open = (name) => role("button", L.manage.replace("{{name}}", name)).click();
      const group = id => p.locator('[data-library="pack/' + id + '"]');
      const ids = () => p.locator('[data-library^="pack/userlib_"]').evaluateAll(
        list => list.map(e => e.dataset.library.slice(5)));
      const enter = () => p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.goto(url);
      await enter();
      await group(id).waitFor();
      await open("Beta");
      assert.equal(await item(L.export).getAttribute("aria-disabled"),"true");
      await p.keyboard.press("Escape");
      const initial = await ids();
      await open("Alpha");
      await item(initial[0] === id ? L.down : L.up).click();
      const sorted = initial.slice().reverse();
      assert.deepEqual(await ids(), sorted);
      await open("Alpha");
      await role("menuitemcheckbox",L.always).click();
      const download = async (name) => {
        const file = p.waitForEvent("download");
        await item(name).click();
        return JSON.parse(readFileSync(await (await file).path(), "utf8"));
      };
      await open("Alpha");
      const copy = await download(L.export);
      assert.notEqual(copy.source.id, id);
      assert.equal(copy.source.notice, pack.source.notice);
      assert.equal(copy.stencils.length, pack.stencils.length);
      assert.deepEqual(copy.stencils[0].connections,[point]);
      await group(id).getByRole("button",{name:pack.stencils[0].name, exact:true}).click({button:"right"});
      const single = await download(L.exportOne);
      assert.deepEqual(single.stencils, [copy.stencils[0]]);
      await p.reload();
      await enter();
      await group(id).waitFor();
      assert.deepEqual(await ids(),sorted);
      await open("Alpha");
      assert.equal(await role("menuitemcheckbox",L.always).getAttribute("aria-checked"),"true");
      await p.keyboard.press("Escape");
      await role("button",t.library.manage).click();
      await item(L.closeAll).click();
      assert.deepEqual(await ids(),[id]);
      await open("Alpha");
      await item(L.hide).click();
      assert.deepEqual(await ids(),[]);
      await edit("import",{id:empty,json:JSON.stringify(copy)});
      const again = JSON.parse(await edit("export",{id:empty,symbol:null}));
      assert.deepEqual(again.stencils,copy.stencils);
      assert.equal(again.source.name,"Beta");
      assert.equal((await call("scene_get",{zoom:1})).history.undo.length,0);
      assert.deepEqual(errors,[]);
      await p.close();
      console.log(lang,"空库禁用、排序、常开、批量关闭、移出、整库与单项导出和连接点回读通过");
    });
  }
} finally {
  await browser.close();
}
