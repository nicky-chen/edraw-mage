// 专业库默认不占左栏，直接搜索可用。拖入、换形、端点、导出、重启共用临时数据库。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";
const tmp = mkdtempSync(join(tmpdir(), "em-industry-"));
const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"])
    for (const gpu of [false, true]) {
      const db = join(tmp, lang + gpu + ".db");
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      let saved;
      await withBridge(
        db,
        async (call, url) => {
          if (!gpu) await useSvgFixture(call);
          const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
          const groups = (await call("symbol_catalog")).filter((g) =>
            g.category.startsWith("pack/industry_"),
          );
          assert.equal(groups.length, 78);
          assert.equal(groups.flatMap((g) => g.symbols).length, 2161);
          let total = 0;
          for (const g of groups) {
            const category = g.category.slice("pack/industry_".length);
            assert(t.library.industry[category], category);
            for (const symbol of g.symbols) {
              assert(symbol.path.length > 0 && !/NaN|Infinity/.test(symbol.path));
              total += symbol.ports.length;
            }
          }
          assert.equal(total, 11069);
          const doc = await run("doc_new", { title: "Industry" });
          const p = await browser.newPage({
            locale: lang === "zh" ? "zh-CN" : lang,
            viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
          });
          p.setDefaultTimeout(20000);
          const errors = [];
          p.on("pageerror", (e) => errors.push(e.message));
          const fire = async (cmd, action) => {
            const ready = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
            await action();
            const res = await ready;
            assert(res.ok(), await res.text());
            return res.json();
          };
          await p.goto(url);
          await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
          const search = p.getByRole("searchbox", { name: t.library.search, exact: true });
          await search.waitFor();
          const item = (id) => p.locator('aside [data-symbol-id="' + id + '"]');
          const resistor = "industry_electrical_resistors/electrical_resistors_resistor_1";
          const valve = "industry_pid_valves/pid_valves_ball_valve";
          assert.equal(await item(resistor).count(), 0);
          for (const q of ["電阻器", "Resistors", "电阻器"]) {
            await search.fill(q);
            await item(resistor).waitFor();
          }
          for (const [category, symbol] of [
            ["networks", "biometric_reader"],
            ["bpmn", "ad_hoc"],
            ["mockup_tabs", "horizontal_tabs_1"],
            ["signs_healthcare", "alternative_medicine"],
            ["rack_general", "12u_rack_19_standard"],
          ]) {
            await search.fill(t.library.industry[category]);
            await item("industry_" + category + "/" + category + "_" + symbol).waitFor();
          }
          await search.fill(t.library.industry.pid_valves);
          await item(valve).waitFor();
          await search.fill("Resistor 1");
          const source = item(resistor);
          await source.scrollIntoViewIfNeeded();
          await source.hover();
          const tip = p.getByRole("tooltip").filter({ hasText: "Resistor 1" }).first();
          await tip.waitFor();
          assert.equal(await tip.locator("circle").count(), 2);
          const view = await p.locator("[data-canvas-viewport]").boundingBox();
          const [x, y] = [view.x + view.width / 2, view.y + view.height / 2];
          const drag = async () => {
            await source.hover();
            await p.mouse.down();
            await p.mouse.move(x, y, { steps: 10 });
            await p.mouse.move(x, y);
            await p.locator("[data-canvas=library-drop]").waitFor({ state: "attached" });
          };
          await drag();
          await p.keyboard.press("Escape");
          await p.mouse.up();
          assert.deepEqual((await run("scene_get")).history, doc.history);
          await drag();
          const inserted = await fire("element_insert", () => p.mouse.up());
          const [s] = inserted.items;
          assert.equal(s.stencil, resistor);
          assert.equal(inserted.glue_points.length, 2);
          if (gpu)
            await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
          // 用新图库为原图形创建智能重复元素，确认、回编和撤销以后再连线。
          await p.getByRole("tab", { name: t.tabs.symbols, exact: true }).click();
          const button = (name) => p.getByRole("button", { name, exact: true }).first();
          const dialog = p.getByRole("dialog");
          const click = (name) => dialog.getByRole("button", { name, exact: true }).click();
          const accept = () => fire("arrange", () => click(t.common.confirm));
          const chooseValve = async () => {
            await fire("smart_preview", () => button(t.ribbon.smartShape).click());
            const gallery = dialog.getByRole("complementary");
            await gallery.getByRole("combobox").selectOption("pack/industry_pid_valves");
            const preview = await fire("smart_preview", () =>
              gallery
                .locator('[data-symbol-id="' + valve + '"]')
                .dragTo(dialog.getByRole("button", { name: t.smart.source, exact: true })),
            );
            assert.equal(preview.items.length, 4);
            assert(preview.items.every((i) => i.stencil === valve));
          };
          await chooseValve();
          await click(t.common.cancel);
          const canceled = await run("scene_get");
          assert.deepEqual(canceled.items, inserted.items);
          assert.deepEqual(canceled.history, inserted.history);
          await chooseValve();
          const smart = await accept();
          assert(smart.items.every((i) => i.stencil === valve));
          assert.equal(smart.items[0].id, s.id);
          await fire("smart_preview", () => button(t.smart.edit).click());
          await fire("smart_preview", () => click(t.smart.grid));
          const grid = await accept();
          assert.equal(grid.selection.smart.rule.layout, "grid");
          assert.deepEqual(
            grid.items.map((i) => i.id),
            smart.items.map((i) => i.id),
          );
          assert.deepEqual(
            (await fire("undo", () => button(t.qat.undo).click())).items,
            smart.items,
          );
          assert.deepEqual(
            (await fire("undo", () => button(t.qat.undo).click())).items,
            inserted.items,
          );
          await p.close();
          assert.deepEqual(errors, []);
          const start = inserted.glue_points[0];
          await run("gesture_begin", {
            kind: {
              kind: "connect",
              start: { kind: "port", element_id: s.id, port: { kind: "index", index: 0 } },
            },
            x: start.x,
            y: start.y,
          });
          const wired = await run("gesture_end", {
            x: s.x + s.width + 140,
            y: s.y + 120,
            shift: false,
            snap: false,
          });
          assert.equal(wired.items.length, 2);
          await run("selection_set", { ids: [s.id] });
          const changed = await run("arrange", {
            action: { kind: "replace_shape", shape: "rectangle", stencil: valve },
          });
          assert.equal(changed.items[0].stencil, valve);
          const tip2 = changed.items[1].ends[0];
          assert(changed.glue_points.some((p) => Math.hypot(p.x - tip2.x, p.y - tip2.y) < 0.01));
          assert.deepEqual((await run("undo")).items, wired.items);
          assert.deepEqual((await run("redo")).items, changed.items);
          assert((await call("export_svg", {})).toString().includes("<path"));
          saved = changed.items;
        },
        undefined,
        120000,
      );
      await withBridge(db, async (call) => {
        const restored = await call("doc_restore", { zoom: 1 });
        assert.deepEqual(restored.items, saved);
      });
      console.log(
        lang,
        gpu ? "GPU" : "SVG",
        "78 类 2161 符号 11069 端口，搜索、智能形状拖入与取消、矩阵重排、换形、撤销、导出和重启通过",
      );
    }
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
