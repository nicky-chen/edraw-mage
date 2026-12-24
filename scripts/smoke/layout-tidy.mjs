// 比较设计菜单中的一键整理和自动布局初始预览，覆盖导入的每一页与各推荐规则。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(
      ":memory:",
      async (call, url) => {
        if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
        const check = async (doc, mode, tag, index = 0) => {
          const p = await browser.newPage({
            locale: lang === "zh" ? "zh-CN" : lang,
            viewport: lang === "zh" ? { width: 1454, height: 902 } : { width: 1100, height: 700 },
          });
          const errors = [];
          p.on("pageerror", (e) => errors.push(e.message));
          p.setDefaultTimeout(8000);
          await p.goto(url);
          await p.locator('[data-doc-id="' + doc.id + '"]').click();
          await p.locator("[data-canvas=page]").waitFor();
          await p.getByRole("tab", { name: t.tabs.design, exact: true }).click();
          const menu = async (name) => {
            await p
              .getByRole("button", {
                name: t.ribbon.moreOptionsNamed.replace("{{name}}", t.ribbon.oneClickBeautify),
                exact: true,
              })
              .click();
            await p.getByRole("menuitem", { name, exact: true }).click();
          };
          const fire = async (cmd, fn) => {
            const wait = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
            await fn();
            const res = await wait;
            assert(res.ok(), tag);
            return res;
          };
          const scene = () => call("scene_get", { zoom: 1 });
          const original = await scene();
          assert.equal(original.doc.id, doc.id);
          assert.equal(original.page.index, index);
          const preview = await fire("layout_preview", () => menu(t.replaceColors.layout));
          assert.deepEqual(preview.request().postDataJSON().req, { mode, gap: 32 }, tag);
          const expected = await preview.json();
          await p.keyboard.press("Escape");
          await p.getByRole("dialog", { name: t.autoLayout.title }).waitFor({ state: "hidden" });
          assert.deepEqual((await scene()).history, original.history);
          const applied = await fire("arrange", () => menu(t.autoLayout.tidy));
          assert.deepEqual(applied.request().postDataJSON().req.action, {
            kind: "auto_layout",
            plan: { mode, gap: 32 },
          });
          const result = await applied.json();
          assert.deepEqual(result.items, expected.page.items, tag);
          assert.equal(
            result.history.undo.length,
            original.history.undo.length + (expected.count ? 1 : 0),
          );
          if (expected.count) {
            const undo = await fire("undo", () =>
              p.getByRole("button", { name: t.qat.undo, exact: true }).first().click(),
            );
            assert.deepEqual((await undo.json()).items, original.items, tag);
          }
          assert.deepEqual(errors, []);
          await p.close();
          console.log(lang, tag, mode, expected.count);
        };
        for (const [template, mode] of Object.entries({
          order: "tree_down",
          mind_tree: "tree_down",
          mind_plan: "tree_right",
          mind_brainstorm: "circle",
          arch_system: "layered",
          net_topology: "circle",
        })) {
          const { doc } = await call("doc_new_from_template", { template, zoom: 1 });
          await check(doc, mode, template);
        }
        for (const name of ["flow", "layers", "bpmn", "images", "nested"]) {
          const data = readFileSync(
            "src-tauri/src/engine/drawio/fixtures/" + name + ".drawio",
            "base64",
          );
          const { scene } = await call("project", { kind: "import", data });
          for (let i = 0; i < scene.pages.length; i++) {
            if (i) await call("page", { action: { kind: "switch", index: i }, zoom: 1 });
            await check(scene.doc, "tree_down", name + "/" + i, i);
          }
        }
      },
      undefined,
      160000,
    );
  }
} finally {
  await browser.close();
}
