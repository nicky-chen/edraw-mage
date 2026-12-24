import { checkStyleExports } from "./style-exports.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-style-matrix-"));
const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await launchSmokeBrowser();
const picture = "data:image/png;base64," + readFileSync("src-tauri/icons/128x128.png", "base64");
const style = {
  stroke: {
    color: "#18407f",
    width: 3,
    opacity: 0.8,
    compound: "double",
    begin_arrow_scale: 1.5,
    end_arrow_scale: 1,
  },
  begin_arrow: "diamond",
  end_arrow: "triangle",
  shadow: { kind: "set", color: "#000000", opacity: 0.5, offset_x: 6, offset_y: 8, blur: 0 },
};
try {
  for (const lang of ["zh", "zh-TW", "en"])
    for (const native of [false, true]) {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const db = join(root, lang + native + ".db");
      let expected;
      await withBridge(
        db,
        async (call, url) => {
          if (!native) await useSvgFixture(call);
          const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
          const apply = (patch) => run("element_style_set", patch);
          const arrange = (kind, props = {}) => run("arrange", { action: { kind, ...props } });
          const select = (...ids) => run("selection_set", { ids });
          const { doc } = await run("doc_new", { title: "Styles" });
          const box = async (x, y, extra = {}) =>
            (
              await run("element_insert", {
                x,
                y,
                width: 100,
                height: 60,
                shape: "rectangle",
                exact: true,
                ...extra,
              })
            ).selection.ids[0];
          const normal = await box(120, 295);
          await apply({
            fill: {
              kind: "gradient",
              color: "#df4828",
              gradient: { to: "#f9e732", angle: 0 },
              opacity: 0.7,
            },
          });
          const industry = await box(250, 295, { stencil: "flowchart/flowchart_card" });
          await arrange("flip", { horizontal: true });
          await apply({ fill: { kind: "solid", color: "#168356", opacity: 0.9 } });
          const protectedId = await box(380, 295);
          await arrange("set_protection", { aspect: "style", on: true });
          const label = (await run("text_insert", { x: 120, y: 395, width: 100, height: 24 }))
            .selection.ids[0];
          await run("text_commit", { id: label, content: "Label" });
          await apply({ fill: { kind: "solid", color: "#ade7ff", opacity: 0.6 } });
          await arrange("set_protection", { aspect: "group_fill", on: true });
          const line = async (y) =>
            (
              await run("connector_insert", {
                start: { x: 120, y },
                end: { x: 480, y },
                connector: "straight",
              })
            ).selection.ids[0];
          const a = await line(510),
            b = await line(560);
          const pictureId = (await run("image_insert", { x: 418, y: 424, data_url: picture }))
            .selection.ids[0];
          await select(normal, industry);
          await arrange("group");
          const all = await run("selection_all");
          const item = (s, id) => s.items.find((i) => i.id === id);
          const check = async (before, after) => {
            assert.equal(after.history.undo.length, before.history.undo.length + 1);
            assert.deepEqual((await run("undo")).items, before.items);
            assert.deepEqual((await run("redo")).items, after.items);
          };
          const styled = await apply(style);
          await check(all, styled);
          assert.equal(item(styled, normal).group_id, item(styled, industry).group_id);
          assert(item(styled, normal).group_id);
          assert.equal(item(styled, industry).stencil, "flowchart/flowchart_card");
          for (const node of styled.items) {
            if (node.id === protectedId) {
              assert.deepEqual(node, item(all, node.id));
              continue;
            }
            assert.equal(node.stroke_width, 3);
            assert.equal(node.compound, "double");
            assert.equal(node.stroke_opacity, 0.8);
            if ([normal, industry, pictureId].includes(node.id))
              assert.equal(node.shadow.opacity, 0.5);
            if ([a, b].includes(node.id)) {
              assert.equal(node.begin_arrow, "diamond");
              assert.equal(node.end_arrow, "triangle");
              assert.equal(node.begin_arrow_scale, 1.5);
            }
          }
          await select(b);
          await apply({ end_arrow: "circle", stroke: { width: 4, end_arrow_scale: 2 } });
          await select();
          const p = await browser.newPage({
            locale: lang === "zh" ? "zh-CN" : lang,
            viewport: native ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
          });
          p.setDefaultTimeout(6000);
          const errors = [];
          p.on("pageerror", (e) => errors.push(e.message));
          const act = async (cmd, f) => {
            const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
            await f();
            const result = await response;
            assert(result.ok(), cmd);
            return result.json();
          };
          await p.goto(url);
          await p.locator('[data-doc-id="' + doc.id + '"]').click();
          await p
            .locator(
              native
                ? 'canvas[data-native-canvas="gpu"][data-current="true"]'
                : "[data-canvas=content] [data-element-id]",
            )
            .first()
            .waitFor();
          const before = await act("selection_all", () => p.keyboard.press(mod + "+a"));
          assert.equal(before.selection.ids.length, 7);
          const button = (name, parent = p) => parent.getByRole("button", { name, exact: true });
          const more = t.ribbon.moreOptions.replace("{{label}}", t.ribbon.fill);
          await button(more).click();
          await p.getByRole("menuitem", { name: t.ribbon.menu.fillOptions, exact: true }).click();
          const fill = p.locator('[data-style-tab="fill"]');
          await fill.waitFor();
          assert((await fill.innerText()).includes(t.ribbon.style.mixedValues));
          const input = fill.getByRole("textbox", { name: t.ribbon.style.transparency });
          assert.equal(await input.inputValue(), "");
          const slider = fill.getByRole("slider");
          await slider.scrollIntoViewIfNeeded();
          const rect = await slider.boundingBox();
          await p.mouse.move(rect.x + 5, rect.y + rect.height / 2);
          await p.mouse.down();
          await p.mouse.move(rect.x + rect.width / 3, rect.y + rect.height / 2, { steps: 5 });
          await slider.dispatchEvent("pointercancel");
          await p.mouse.up();
          assert.equal(await input.inputValue(), "");
          assert.deepEqual((await run("scene_get")).history, before.history);
          await p.mouse.move(rect.x + 5, rect.y + rect.height / 2);
          await p.mouse.down();
          await p.mouse.move(rect.x + rect.width / 2, rect.y + rect.height + 15, { steps: 5 });
          assert.deepEqual((await run("scene_get")).history, before.history);
          const after = await act("element_style_set", () => p.mouse.up());
          const opacity = item(after, normal).fill_opacity;
          assert(Math.abs(opacity - 0.5) < 0.03, String(opacity));
          for (const i of before.items) {
            const changed = [normal, industry].includes(i.id);
            assert.deepEqual(item(after, i.id), changed ? { ...i, fill_opacity: opacity } : i);
          }
          await p.getByRole("tab", { name: t.panel.line, exact: true }).click();
          const panel = p.locator('[data-style-tab="line"]');
          const pressed = (name) =>
            panel.getByRole("group", { name, exact: true }).locator("button[aria-pressed=true]");
          await pressed(t.ribbon.style.beginArrow).waitFor();
          assert.equal(await pressed(t.ribbon.style.endArrow).count(), 0);
          assert.equal(
            await panel.getByRole("textbox", { name: t.ribbon.style.widthCustom }).inputValue(),
            "",
          );
          assert.equal(await button("150%", panel).getAttribute("aria-pressed"), "false");
          await button(t.ribbon.style.arrowStart, panel).click();
          assert.equal(await button("150%", panel).getAttribute("aria-pressed"), "true");
          const next = await act("element_style_set", () => button("100%", panel).click());
          for (const id of [a, b])
            assert.equal(item(next, id).begin_arrow_scale ?? item(next, id).arrow_scale ?? 1, 1);
          assert.equal(item(next, b).end_arrow_scale, 2);
          assert.equal(item(next, b).end_arrow, "circle");
          assert.deepEqual(errors, []);
          await p.close();
          await check(after, next);
          await run("undo");
          await check(before, after);
          expected = after.items;
          await select();
        },
        "design/stencils",
      );
      await withBridge(
        db,
        async (call, url) => {
          const restored = await call("doc_restore", { zoom: 1 });
          assert.deepEqual(restored.items, expected);
          assert.equal(restored.history.undo.length, 0);
          await checkStyleExports(browser, call, url, t, restored, native, lang);
        },
        "design/stencils",
        120000,
      );
      console.log(lang, native ? "GPU" : "SVG", "styles OK");
    }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
