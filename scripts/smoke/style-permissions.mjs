// 独立库，分别核对样式保护、文字保护与图线混选在真实界面中的权限。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";

const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"])
    for (const native of [false, true]) {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      await withBridge(
        ":memory:",
        async (call, url) => {
          if (!native) await useSvgFixture(call);
          const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
          const protect = (aspect) =>
            run("arrange", { action: { kind: "set_protection", aspect, on: true } });
          const { doc } = await run("doc_new", { title: "Protection" });
          const box = async (x, aspect) => {
            const scene = await run("element_insert", {
              shape: "rectangle",
              x,
              y: 280,
              width: 130,
              height: 60,
              exact: true,
            });
            const id = scene.selection.ids[0];
            await run("text_commit", { id, content: aspect });
            await protect(aspect);
            return id;
          };
          const styleOnly = await box(210, "style");
          const textOnly = await box(410, "text");
          const line = (
            await run("connector_insert", {
              start: { x: 210, y: 430 },
              end: { x: 510, y: 430 },
              connector: "straight",
            })
          ).selection.ids[0];
          await protect("style");
          const image = (
            await run("image_insert", {
              x: 430,
              y: 530,
              data_url:
                "data:image/png;base64," + readFileSync("src-tauri/icons/128x128.png", "base64"),
            })
          ).selection.ids[0];
          const p = await browser.newPage({
            locale: lang === "zh" ? "zh-CN" : lang,
            viewport: native ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
          });
          p.setDefaultTimeout(15000);
          const errors = [];
          const writes = [];
          p.on("pageerror", (e) => errors.push(e.message));
          p.on("request", (r) => {
            if (/\/ipc\/(text_style_set|element_style_set)$/.test(r.url())) writes.push(r.url());
          });
          const act = async (cmd, action) => {
            const result = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
            await action();
            const res = await result;
            assert(res.ok());
            return res.json();
          };
          const viewport = p.locator("[data-canvas-viewport]");
          const editor = viewport.locator("[contenteditable=true]");
          const band = p.getByRole("group", { name: t.library.colorStrip, exact: true });
          const chip = band.getByRole("button", { name: /^#[0-9a-f]{6}$/i }).first();
          // WebKit 导航会中断上一场景仍在读回的 GPU 帧，先等新画面与请求完成。
          const settle = async () => {
            if (!native || p.url() === "about:blank") return;
            await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
            await p.waitForLoadState("networkidle");
          };
          const open = async (...ids) => {
            await settle();
            const scene = await run("selection_set", { ids });
            await p.goto(url);
            await p.locator('[data-doc-id="' + doc.id + '"]').click();
            await p
              .locator(
                native
                  ? 'canvas[data-native-canvas="gpu"][data-current="true"]'
                  : '[data-canvas="content"] [data-element-id]',
              )
              .first()
              .waitFor();
            await viewport.focus();
            const total = scene.items.length;
            const lines = scene.items.filter((i) => i.kind === "connector").length;
            const label = (key) => t.interaction[key]
              .replace("{{selected}}", ids.length)
              .replace("{{total}}", total)
              .replace("{{objects}}", total - lines)
              .replace("{{lines}}", lines);
            const count = p.getByTitle(label("total") + " · " + label("breakdown"), { exact: true });
            await count.waitFor();
            assert.equal(await count.textContent(),
              ids.length > 1 ? label("selected") : t.status.shapeCount + ": " + (total - lines));
            const number = p.getByTitle(t.status.shapeId, { exact: true });
            if (ids.length === 1) {
              const serial = scene.items.find((item) => item.id === ids[0]).shape_number;
              assert(Number.isInteger(serial));
              assert.equal(await number.textContent(), t.status.shapeId + ": " + serial);
              assert(await number.isVisible());
            } else {
              assert.equal(await number.count(), 0);
            }
            return scene;
          };
          const check = async (before, after) => {
            assert.equal(after.history.undo.length, before.history.undo.length + 1);
            assert.deepEqual((await run("undo")).items, before.items);
            assert.deepEqual((await run("redo")).items, after.items);
          };
          const before = await open(styleOnly);
          assert(await chip.isDisabled());
          await p.keyboard.press("F2");
          await editor.waitFor();
          await p.keyboard.press(mod + "+b");
          await editor.fill("Permitted");
          const edited = await act("text_commit", () => p.keyboard.press(mod + "+Enter"));
          assert.equal(edited.items.find((i) => i.id === styleOnly).raw_text, "Permitted");
          await check(before, edited);
          await open(textOnly);
          await p.keyboard.press("F2");
          await p.keyboard.press("Enter");
          assert.equal(await editor.count(), 0);
          assert(await chip.isEnabled());
          await chip.focus();
          for (const [key, value] of [["End", "#ffffff"], ["ArrowLeft", "#f3f3f3"],
            ["Home", "#bf0016"], ["ArrowRight", "#df0027"]]) {
            await p.keyboard.press(key);
            assert.equal(await p.evaluate(() => document.activeElement.getAttribute("aria-label")), value);
          }
          await band.getByRole("button", { name: t.colorBand.scope }).click();
          await p.getByRole("menuitemcheckbox", { name: t.colorBand.text, exact: true }).click();
          assert(await chip.isDisabled());
          assert.equal(await chip.getAttribute("title"), t.colorBand.hintReadOnly);
          assert.deepEqual(writes, []);
          const picture = await open(image);
          assert.equal(await chip.getAttribute("title"), t.colorBand.hintLine);
          const color = await chip.getAttribute("aria-label");
          const outlined = await act("element_style_set", () => chip.click());
          assert.equal(outlined.items.find((i) => i.id === image).stroke, color);
          await check(picture, outlined);
          const mixed = await open(textOnly, line);
          const tools = p.locator("[data-selection-tools]");
          await tools.getByRole("button", { name: t.qat.settings, exact: true }).click();
          await p.getByRole("tab", { name: t.panel.line, exact: true }).click();
          const panel = p.locator('[data-style-tab="line"]');
          for (const name of [
            t.ribbon.style.beginArrow,
            t.ribbon.style.endArrow,
            t.ribbon.style.arrowSize,
          ]) {
            const group = panel.getByRole("group", { name, exact: true });
            await group.waitFor();
            assert.equal(await group.locator("button:enabled").count(), 0);
            assert(await group.locator("button[aria-pressed=true]").count());
          }
          const straight = panel.getByRole("button", {
            name: t.ribbon.lineTypes.straight,
            exact: true,
          });
          assert(await straight.isDisabled());
          assert.equal(await straight.getAttribute("aria-pressed"), "true");
          const changed = await act("element_style_set", () =>
            chip.click({ modifiers: ["Shift"] }),
          );
          assert.equal(changed.items.find((i) => i.id === textOnly).stroke, color);
          for (const node of mixed.items)
            if (node.id !== textOnly)
              assert.deepEqual(
                changed.items.find((i) => i.id === node.id),
                node,
              );
          await check(mixed, changed);
          assert.equal(writes.length, 2);
          await settle();
          assert.deepEqual(errors, []);
          await p.close();
          console.log(lang, native ? "GPU" : "SVG", "status counts, shape ID and style permissions OK");
        },
        undefined,
        120000,
      );
    }
} finally {
  await browser.close();
}
