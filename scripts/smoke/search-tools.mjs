// 搜索执行命令后读回引擎场景，防止只切页签或只更新复选标记。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const aspects = [
  "width", "height", "aspect", "x", "y", "rotation", "start", "end", "text", "ungroup",
  "delete", "connect", "edge_pick", "style", "group_style", "group_fill", "theme", "select",
];
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const doc = await call("doc_new_from_template", { template: "order", title: "Commands", zoom: 1 });
      const p = await browser.newPage({
        viewport: { width: 1100, height: 700 },
        locale: lang === "zh" ? "zh-CN" : lang,
      });
      p.setDefaultTimeout(6000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await p.locator("[data-canvas-viewport]").waitFor();
      const field = p.locator("[data-command-search]");
      const choose = async (id, label, cmd) => {
        await field.fill(label);
        const option = p.locator('[role=option][id$="-' + id + '"]');
        await option.waitFor();
        const result = cmd && p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        await option.click();
        await option.waitFor({ state: "detached" });
        if (result) {
          const r = await result;
          assert(r.ok(), await r.text());
          const scene = await r.json();
          // WebKit 可先收到 IPC 响应，再提交上一条命令的界面更新和焦点恢复。
          await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
          return scene;
        }
      };
      const tools = t.ribbon.tools;
      for (const key of ["fitText", "noResize", "shrinkText", "wrap", "wrap"])
        await choose("home.text." + key, tools[key]);
      assert.deepEqual((await call("scene_get", { zoom: 1 })).history, doc.history);
      await choose("home.select.connector", t.menu.selectAllConnectors, "selection_by_kind");
      const lines = (s) => s.items.filter((i) => i.kind === "connector");
      assert(lines(doc).length && lines(doc).every((i) => i.avoid !== false));
      const off = await choose("home.avoid", tools.avoid, "element_style_set");
      assert(lines(off).every((i) => i.avoid === false));
      const on = await choose("home.avoid", tools.avoid, "element_style_set");
      assert.deepEqual(on.items, doc.items);
      const original = await choose("home.selectAll", tools.selectAll, "selection_all");
      assert(original.selection.ids.length > lines(doc).length);
      const labels = t.ribbon.protection;
      for (const aspect of aspects) {
        const scene = await choose("home.protect." + aspect, labels[aspect], "arrange");
        assert(scene.items.every((i) => i.protection?.[aspect]), aspect);
      }
      const cleared = await choose("home.clearProtection", labels.clearAll, "arrange");
      assert.deepEqual(cleared.items, original.items);
      assert.equal(cleared.history.undo.length, original.history.undo.length + aspects.length + 1);
      const undone = p.waitForResponse((r) => r.url().endsWith("/ipc/undo"));
      await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      const restored = await (await undone).json();
      assert(restored.items.every((i) => aspects.every((a) => i.protection?.[a])));
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, "text defaults, routing, 18 protections, clear and undo");
    });
  }
} finally {
  await browser.close();
}
