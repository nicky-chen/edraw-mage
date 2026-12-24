import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const doc = await run("doc_new", { title: "Flow" });
      await run("page", { action: { kind: "resize", width: 400, height: 240 } });
      await run("page", { action: { kind: "background", color: "#f4fafb" } });
      for (const y of [80, 160]) {
        await run("connector_insert", {
          start: { x: 40, y },
          end: { x: 360, y },
          connector: "straight",
        });
        await run("element_style_set", {
          stroke: { color: "#303030", width: 2 },
          begin_arrow: y === 80 ? "none" : "open",
          end_arrow: y === 80 ? "triangle" : "none",
        });
      }
      const hidden = await run("layer_add", { name: "hidden" });
      await run("connector_insert", {
        start: { x: 40, y: 120 },
        end: { x: 360, y: 120 },
        connector: "straight",
      });
      await run("layer_set", { id: hidden.page.active_layer, visible: false });
      const svg = (await call("export_flow_svg")).toString();
      assert.equal(svg.match(/<circle /g)?.length, 40);
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: lang === "zh" ? 1454 : 1100, height: 820 },
      });
      p.setDefaultTimeout(12000);
      const downloads = [];
      p.on("download", (f) => downloads.push(f));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.locator("[data-canvas=page]").waitFor();
      const before = await run("scene_get");
      const button = (name, parent = p) => parent.getByRole("button", { name, exact: true });
      const dialog = p.getByRole("dialog");
      const open = async () => {
        await button(t.qat.export).click();
        await p.getByRole("menuitem", { name: t.export.gif, exact: true }).click();
        await dialog.getByText(t.export.detail.gif, { exact: true }).waitFor();
      };
      const confirm = () => button(t.export.confirm, dialog).click();
      await open();
      await confirm();
      await dialog.getByRole("status").waitFor();
      await button(t.common.cancel, dialog).click();
      for (const scale of [1, 2]) {
        await open();
        if (scale === 2) {
          await dialog
            .getByRole("radio", { name: t.export.scale.replace("{{times}}", "2") })
            .click();
          await dialog.getByRole("radio", { name: t.export.once }).click();
        }
        const pending = p.waitForEvent("download");
        await confirm();
        const file = await pending;
        assert(file.suggestedFilename().endsWith(".gif"));
        const path = await file.path();
        const bytes = readFileSync(path);
        assert.equal(bytes.subarray(0, 6).toString(), "GIF89a");
        assert.equal(bytes.readUInt16LE(6), 400 * scale);
        assert.equal(bytes.includes("NETSCAPE2.0"), scale === 1);
        if (process.env.EM_GIF_PYTHON)
          execFileSync(process.env.EM_GIF_PYTHON, [
            "scripts/smoke/read_gif.py",
            path,
            String(scale),
          ]);
        console.log(lang, scale, bytes.length);
      }
      const after = await run("scene_get");
      for (const key of ["doc", "page", "pages", "items", "selection", "history"])
        assert.deepEqual(after[key], before[key]);
      await run("page", { action: { kind: "add" } });
      await open();
      await confirm();
      await dialog.getByText(t.export.error.noFlow).waitFor();
      await button(t.common.cancel, dialog).click();
      await run("page", { action: { kind: "resize", width: 2400, height: 2400 } });
      await run("connector_insert", {
        start: { x: 40, y: 80 },
        end: { x: 360, y: 80 },
        connector: "straight",
      });
      await open();
      await confirm();
      await dialog.getByText(t.export.error.gifLimit).waitFor();
      await button(t.common.cancel, dialog).click();
      assert.equal(downloads.length, 2);
      await p.close();
    });
  }
} finally {
  await browser.close();
}
