import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

// 运行时不需要外部阅读器。有 ezdxf 的验收环境可用 EM_DXF_PYTHON 指定解释器。
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const doc = await run("doc_new", { title: "Drawing" });
      const box = async (x, y) =>
        (
          await run("element_insert", {
            shape: "rectangle",
            x,
            y,
            width: 144,
            height: 72,
            exact: true,
          })
        ).selection.ids[0];
      await run("text_commit", { id: await box(60, 110), content: "OTHER_PAGE" });
      await run("page", { action: { kind: "add" } });
      const id = await box(72, 100);
      await run("text_commit", { id, content: "订单 CAD" });
      await run("element_style_set", { stroke: { color: "#cc5500", width: 2 } });
      await run("arrange", { action: { kind: "flip", horizontal: true } });
      await run("arrange", { action: { kind: "set_rotation", degrees: 90 } });
      const layer = (await run("layer_add", { name: "图层/详细" })).page.active_layer;
      assert(layer);
      const line = await run("connector_insert", {
        start: { x: 250, y: 100 },
        end: { x: 466, y: 100 },
        connector: "straight",
      });
      await run("element_style_set", { begin_arrow: "diamond", end_arrow: "triangle" });
      const hidden = await run("layer_add", { name: "Private" });
      await run("text_commit", { id: await box(70, 300), content: "HIDDEN" });
      await run("layer_set", { id: hidden.page.active_layer, visible: false });
      await run("selection_set", { ids: line.selection.ids });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: lang === "zh" ? 1454 : 1100, height: 800 },
      });
      p.setDefaultTimeout(8500);
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.locator("[data-canvas=page]").waitFor();
      const before = await run("scene_get");
      const button = (name, parent = p) => parent.getByRole("button", { name, exact: true });
      const open = async () => {
        await button(t.qat.export).click();
        await p.getByRole("menuitem", { name: t.export.dxf, exact: true }).click();
        const dialog = p.getByRole("dialog");
        await dialog.getByText(t.export.detail.dxf, { exact: true }).waitFor();
        return dialog;
      };
      const modal = await open();
      await button(t.common.cancel, modal).click();
      await modal.waitFor({ state: "detached" });
      const again = await open();
      const pending = p.waitForEvent("download");
      await button(t.export.confirm, again).click();
      const file = await pending;
      assert(file.suggestedFilename().endsWith(".dxf"));
      const path = await file.path();
      const data = readFileSync(path, "utf8");
      assert.equal(data, (await call("export_dxf")).toString());
      assert(!data.includes("OTHER_PAGE") && !data.includes("HIDDEN") && !data.includes("Private"));
      assert(data.includes("订单 CAD") && data.includes("L1_图层_详细"));
      assert(data.includes("9\r\n$INSUNITS\r\n70\r\n4\r\n"));
      assert(data.endsWith("0\r\nEOF\r\n"));
      assert((data.match(/\r\nLWPOLYLINE\r\n/g) ?? []).length >= 4);
      if (process.env.EM_DXF_PYTHON)
        execFileSync(
          process.env.EM_DXF_PYTHON,
          ["scripts/smoke/read_dxf.py", path, String(before.page.height)],
          { stdio: "inherit" },
        );
      assert.deepEqual(before.selection.ids,line.selection.ids);
      const selected = await open();
      await selected.getByRole("radio",{name:t.export.scopeSelection,exact:true}).click();
      const [one]=await Promise.all([p.waitForEvent("download"),button(t.export.confirm,selected).click()]);
      const only=readFileSync(await one.path(),"utf8");
      assert.equal(only,(await call("export_dxf",{selection:before.selection.ids})).toString());
      assert(only.includes("LWPOLYLINE") && !only.includes("订单 CAD"));
      await assert.rejects(call("export_dxf",{selection:[id]}));
      const after = await run("scene_get");
      for (const k of ["doc", "pages", "page", "items", "selection", "history"])
        assert.deepEqual(after[k], before[k]);
      await p.close();
      console.log(lang, "DXF OK");
    });
  }
} finally {
  await browser.close();
}
