// 实点起、终点标记，核对逻辑端点、撤销和工程往返。另检查两种外部语法的映射。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const types = [
  "hollow_triangle",
  "hollow_diamond",
  "er_one",
  "er_optional",
  "er_one_many",
  "er_many",
];
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"])
    await withBridge(":memory:", async (call, url) => {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc, page } = await run("doc_new", { title: "Markers" });
      const x = page.width / 2,
        y = page.height / 2;
      const original = await run("connector_insert", {
        start: { x: x - 85, y },
        end: { x: x + 85, y },
        connector: "straight",
      });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1100, height: 700 },
      });
      p.setDefaultTimeout(8000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      await p.locator("[data-canvas-viewport]").focus();
      const fire = async (cmd, fn) => {
        const wait = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        await fn();
        return (await wait).json();
      };
      const mod = process.platform === "darwin" ? "Meta" : "Control";
      const selected = await fire("selection_all", () => p.keyboard.press(mod + "+a"));
      assert.equal(selected.selection.ids.length, 1);
      const line = p
        .getByRole("button", {
          name: t.ribbon.moreOptions.replace("{{label}}", t.ribbon.line),
          exact: true,
        })
        .first();
      const choose = async (end, kind) => {
        await line.press("ArrowDown");
        await p
          .locator(".ribbon-popup:visible")
          .first()
          .getByRole("menuitem", { name: t.color.arrows, exact: true })
          .press("ArrowRight");
        const group = p
          .locator("[data-cascade]:visible")
          .getByRole("group", { name: t.ribbon.style[end + "Arrow"], exact: true });
        const option = group.getByRole("button", { name: t.panel.option.arrow[kind], exact: true });
        await option.scrollIntoViewIfNeeded();
        const result = await fire("element_style_set", () => option.click());
        assert.equal(result.items[0][end + "_arrow"], kind);
        assert.deepEqual(result.items[0].ends, original.items[0].ends);
        assert(result.items[0].marker_path.includes("Z"));
        await p.locator("[data-cascade]:visible").waitFor({ state: "hidden" });
        return result;
      };
      let current = selected;
      for (const kind of types)
        for (const end of ["begin", "end"]) {
          const prior = current;
          current = await choose(end, kind);
          assert.equal(current.history.undo.length, prior.history.undo.length + 1);
          const undo = await fire("undo", () => p.keyboard.press(mod + "+z"));
          assert.deepEqual(undo.items, prior.items);
          const redo = await fire("redo", () => p.keyboard.press(mod + "+Shift+z"));
          assert.deepEqual(redo.items, current.items);
          const svg = (await call("export_svg", {})).toString();
          assert(svg.includes(current.items[0].marker_path.trim()));
        }
      assert.deepEqual(errors, []);
      await p.close();
      const archive = await call("project", { kind: "export", id: doc.id });
      const copy = await call("project", { kind: "import", data: archive.data });
      assert.equal(copy.scene.items[0].marker_path, current.items[0].marker_path);
      for (const [code, expected] of [
        [
          "classDiagram-v2\nA <|.. B\nB o-- C\nC *-- D",
          [
            ["hollow_triangle", "none"],
            ["hollow_diamond", "none"],
            ["diamond", "none"],
          ],
        ],
        [
          "erDiagram\nA ||--o{ B : places\nB |o..|{ C : lines",
          [
            ["er_one", "er_many"],
            ["er_optional", "er_one_many"],
          ],
        ],
      ]) {
        const preview = await call("mermaid_parse", { code });
        assert.deepEqual(preview.issues, []);
        const inserted = await run("mermaid_insert", { code });
        for (const items of [preview.preview.items, inserted.items.slice(1)]) {
          const lines = items.filter((i) => i.kind === "connector");
          assert.deepEqual(
            lines.map((i) => [i.begin_arrow, i.end_arrow]),
            expected,
          );
          assert(lines.every((i) => i.marker_path));
        }
        await run("undo");
      }
      const xml = readFileSync("src-tauri/src/engine/drawio/fixtures/flow.drawio", "utf8");
      for (const [style, a, b] of [
        [
          "startArrow=block;startFill=0;endArrow=diamondThin;endFill=0",
          "hollow_triangle",
          "hollow_diamond",
        ],
        ["startArrow=ERmandOne;endArrow=ERzeroToMany", "er_one", "er_many"],
        ["startArrow=ERzeroToOne;endArrow=ERoneToMany", "er_optional", "er_one_many"],
      ]) {
        const data = Buffer.from(xml.replace("endArrow=open", style)).toString("base64");
        const { scene } = await call("project", { kind: "import", data });
        const connector = scene.items.find((i) => i.kind === "connector");
        assert.deepEqual([connector.begin_arrow, connector.end_arrow], [a, b]);
      }
      console.log(lang, "12 arrow edits, undo/redo, SVG, archive, class, ER and import OK");
    });
} finally {
  await browser.close();
}
