import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const menus = [
  ...["table", "shape", "container", "symbolFont", "pageNumber", "date"].map(k => "insert." + k),
  ...["theme", "color", "connectorStyle", "textStyle", "bgColor", "bgImage", "borderTitle",
    "watermark", "orientation", "pageSize", "jumper", "unit"].map(k => "design." + k),
  "advanced.shapeStats",
  ...["fontName", "fontSize", "textAlign", "lineSpacing", "highlight", "fontColor", "quickStyle",
    "listStyle", "fill", "line", "shadow", "position", "flip", "rotate", "align", "size",
    "textOnPath"].map(k => "home." + k),
];
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const doc = await call("doc_new_from_template", { template: "order", title: "Panels", zoom: 1 });
      const p = await browser.newPage({
        viewport: { width: 1100, height: 700 },
        locale: lang === "zh" ? "zh-CN" : lang,
      });
      p.setDefaultTimeout(4500);
      const errors = [];
      p.on("pageerror", e => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.locator("[data-canvas-viewport]").waitFor();
      const field = p.locator("[data-command-search]");
      const collapse = p.locator("[data-ribbon-collapse]");
      for (const compact of [false, true]) {
        if (compact) await collapse.click();
        for (const id of menus) {
          console.log(lang, compact, id);
          const key = id.split(".")[1];
          const label = t.ribbon[key === "shape" ? "shapePart" : key];
          if (key === "listStyle" || key === "textOnPath") {
            const select = key === "textOnPath" ? t.menu.selectAllConnectors : t.menu.selectAllShapes;
            await field.fill(select);
            const selected = p.waitForResponse(r => r.url().endsWith("/ipc/selection_by_kind"));
            await field.press("Enter");
            assert((await selected).ok());
            await p.locator("[data-selection-tools]").waitFor();
          }
          await field.fill(label);
          const result = p.locator('[role=option][id$="-' + id + '"]');
          await result.click();
          const dialog = id === "advanced.shapeStats";
          const content = p.locator(dialog ? '[role="dialog"][aria-modal=true]' : '.ribbon-popup[role="menu"]');
          await content.waitFor();
          const owner = p.locator('[data-search-command="' + id + '"]');
          const trigger = dialog ? owner : owner.locator('button[aria-haspopup=menu], button[aria-haspopup=listbox]').first();
          if (!dialog) assert.equal(await trigger.getAttribute("aria-expanded"), "true");
          const box = await content.boundingBox();
          assert(box.x >= -1 && box.x + box.width <= 1101, JSON.stringify(box));
          await p.keyboard.press("Escape");
          await content.waitFor({ state: "detached" });
          await trigger.waitFor();
          if (compact) {
            await p.keyboard.press("Escape");
            await p.locator('[role="tabpanel"]').waitFor({ state: "hidden" });
          }
        }
        const scene = await call("scene_get", { zoom: 1 });
        assert.deepEqual(scene.items, doc.items);
        assert.deepEqual(scene.page, doc.page);
        assert.deepEqual(scene.history, doc.history);
      }
      assert.deepEqual(errors, []);
      await p.close();
    });
  }
} finally {
  await browser.close();
}
