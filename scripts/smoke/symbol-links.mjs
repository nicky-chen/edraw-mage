// 同页公式通过真实选择器录入，逐帧核对拖动联动，重启后从 SQLite 回读。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-symbol-links-"));
const browser = await launchSmokeBrowser();
const zoom = 1;
const close = (a, b) => assert(Math.abs(a - b) < 1e-5, JSON.stringify([a, b]));
try {
  for (const lang of ["zh", "zh-TW", "en"])
    for (const gpu of [false, true]) {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const db = join(dir, lang + gpu + ".db");
      let saved;
      await withBridge(db, async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const doc = await call("doc_new", { title: "Links", zoom });
        let scene;
        for (const x of [210, 510])
          scene = await call("element_insert", {
            shape: "rectangle",
            x,
            y: 240,
            width: 120,
            height: 70,
            exact: true,
            zoom,
          });
        const [a, b] = scene.items;
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(12000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        const get = () => call("scene_get", { zoom });
        const choose = (...ids) => call("selection_set", { ids, zoom });
        const sheet = (id, edit = null) => call("symbol_sheet", { id, page_id: doc.page.id, edit });
        const button = (name) => p.getByRole("button", { name, exact: true }).first();
        const center = (i) =>
          p.locator("[data-canvas=page]").evaluate((el, i) => {
            const q = new DOMPoint(i.x + i.width / 2, i.y + i.height / 2).matrixTransform(
              el.getScreenCTM(),
            );
            return [q.x, q.y];
          }, i);
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        await p.getByRole("tab", { name: t.tabs.symbols, exact: true }).click();
        await button(t.status.fitWhole).click();
        if (gpu)
          await p
            .locator('canvas[data-native-canvas="gpu"][data-current="true"]')
            .waitFor({ timeout: 25000 });
        await p.mouse.click(...(await center(b)));
        await button(t.ribbon.symbolData).click();
        const table = p.locator("[data-symbol-sheet]");
        const cell = (k) => table.locator('[data-cell="' + k + '"]');
        const input = table.getByRole("textbox");
        await cell("GPinX").click();
        await table.getByRole("combobox", { name: t.symbolSheet.source }).selectOption(a.id);
        await table.getByRole("combobox", { name: t.symbolSheet.field }).selectOption("GPinX");
        const ref = "=Sheet." + a.shape_number + "!GPinX";
        assert.equal(await input.inputValue(), ref);
        const commit = async (raw, beginNext) => {
          // 让保存后的只读刷新晚于下一次选格与输入，避免依赖浏览器和机器速度。
          let resume;
          const held = new Promise((resolve) => {
            resume = resolve;
          });
          if (beginNext) {
            await p.route("**/ipc/symbol_sheet", async (route) => {
              const { id, edit } = route.request().postDataJSON().req;
              if (id === b.id && !edit) await held;
              await route.continue();
            });
          }
          await input.fill(raw);
          assert.equal(await input.inputValue(), raw, "选择引用后立即替换公式不能重复插入引用");
          const ready = p.waitForResponse(
            (r) =>
              r.url().endsWith("/symbol_sheet") &&
              !r.request().postDataJSON().req.edit &&
              r.request().postDataJSON().req.id === b.id,
          );
          const requested =
            beginNext &&
            p.waitForRequest(
              (r) =>
                r.url().endsWith("/symbol_sheet") &&
                r.postDataJSON().req.id === b.id &&
                !r.postDataJSON().req.edit,
            );
          await input.press("Enter");
          if (beginNext) {
            try {
              await requested;
              await beginNext();
            } finally {
              resume();
            }
          }
          assert((await ready).ok());
          if (beginNext) {
            await p.unroute("**/ipc/symbol_sheet");
            await p.evaluate(
              () =>
                new Promise((resolve) =>
                  requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
                ),
            );
            return;
          }
          await p.waitForFunction(
            () => document.querySelector("[data-symbol-sheet] input").value === "",
          );
        };
        const second = "=Sheet." + a.shape_number + "!Height/4";
        await commit(ref + "+300", async () => {
          await cell("Geometry1.1.Y").click();
          await input.fill(second);
        });
        assert.equal(await input.inputValue(), second, "刷新不应清空下一格的公式");
        // 兼容部分输入法候选确认时只设置 229 的事件。
        await input.evaluate((el) =>
          el.dispatchEvent(
            new KeyboardEvent("keydown", { key: "Escape", keyCode: 229, bubbles: true }),
          ),
        );
        assert.equal(await input.inputValue(), second);
        await commit(second);
        await cell("Geometry1.1.Y").click();
        assert.equal(await input.inputValue(), "=Sheet." + a.shape_number + "!Height/4");
        const initial = await get();
        await input.fill("=Sheet." + a.shape_number + "!Height/0");
        await input.press("Enter");
        await table.getByRole("alert").waitFor();
        await input.press("Escape");
        assert.deepEqual((await get()).history, initial.history);
        await button(t.symbolSheet.close).click();
        await table.waitFor({ state: "hidden" });
        await button(t.status.fitWhole).click();
        const [x, y] = await center(a);
        await p.mouse.move(x, y);
        await p.mouse.down();
        const preview = p.waitForResponse(
          (r) => r.url().endsWith("/gesture_frame") || r.url().endsWith("/gesture_update"),
        );
        await p.mouse.move(x + 40, y + 5, { steps: 10 });
        const frame = await (await preview).json();
        assert(frame.items.some((i) => i.id === b.id));
        const done = p.waitForResponse(
          (r) =>
            r.url().endsWith("/gesture_end") ||
            (r.url().endsWith("/scene_interaction") &&
              r.request().postDataJSON().req.action.kind === "end"),
        );
        await p.mouse.up();
        await done;
        const moved = await get();
        const delta = moved.items[0].x - a.x;
        assert(delta > 5, JSON.stringify([delta, x, y]));
        close(moved.items[1].x - b.x, delta);
        assert.deepEqual((await call("undo", { zoom })).items, initial.items);
        assert.deepEqual((await call("redo", { zoom })).items, moved.items);
        await p.close();
        assert.deepEqual(errors, []);
        await choose(a.id);
        const before = await get();
        await assert.rejects(sheet(a.id, ["GPinX", "=Sheet." + b.shape_number + "!GPinX-300"]));
        assert.deepEqual((await get()).history, before.history);
        assert.deepEqual((await get()).items, before.items);
        const deleted = await call("element_delete", { zoom });
        assert.equal(deleted.history.undo[0].count, 1);
        assert.equal((await sheet(b.id)).transform[1].formula, undefined);
        const restored = await call("undo", { zoom });
        assert.deepEqual(restored.selection.ids, [a.id]);
        assert.deepEqual(restored.items, moved.items);
        const redone = await call("redo", { zoom });
        assert.equal(redone.selection, null);
        assert.deepEqual(redone.items, deleted.items);
        assert.deepEqual((await call("undo", { zoom })).items, moved.items);
        assert.equal((await sheet(b.id)).transform[1].formula, ref + "+300");
        await choose(a.id, b.id);
        const copied = await call("clipboard", { action: "duplicate", zoom });
        const [a2, b2] = copied.items.slice(2);
        assert.equal(
          (await sheet(b2.id)).transform[1].formula,
          "=Sheet." + a2.shape_number + "!GPinX+300",
        );
        await choose(a2.id);
        await sheet(a2.id, ["Height", "112"]);
        const final = await get();
        assert.deepEqual(final.items.slice(0, 2), moved.items);
        assert.notEqual(final.items[3].path, b2.path);
        saved = final;
      });
      await withBridge(db, async (call) => {
        const restored = await call("doc_restore", { zoom });
        assert.deepEqual(restored.items, saved.items);
        const [, , a, b] = restored.items;
        const table = await call("symbol_sheet", {
          page_id: restored.page.id,
          id: b.id,
          edit: null,
        });
        assert.equal(table.geometry[1][2].formula, "=Sheet." + a.shape_number + "!Height/4");
      });
      console.log(
        lang,
        gpu ? "GPU" : "SVG",
        "跨图形引用、预览、几何格、删除、复制、撤销重做、重启通过",
      );
    }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
