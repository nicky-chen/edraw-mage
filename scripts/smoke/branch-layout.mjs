import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const template of ["mind_tree", "timeline_h_icon", "timeline_v_pin"]) {
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const narrow = template === "timeline_v_pin";
      const p = await browser.newPage({
        locale: "zh-CN",
        viewport: narrow ? { width: 595, height: 740 } : { width: 1454, height: 902 },
      });
      p.setDefaultTimeout(6000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const doc = await call("doc_new_from_template", { template, zoom: 1 });
      const state = () => call("scene_get", { zoom: 1 });
      const btn = (name, scope = p) => scope.getByRole("button", { name, exact: true }).first();
      const fire = async (cmd, act) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          act(),
        ]);
        assert(r.ok(), await r.text());
        return r.json();
      };
      const shot = async (name) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
      };
      const undo = () => fire("undo", () => btn("撤销").click());
      try {
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        if (template === "mind_tree") {
          await btn("大纲").click();
          const root = p.getByRole("treeitem").first();
          await root.click();
          const pick = async (name, cancel = false) => {
            await btn("重排分支").click();
            const item = p.getByRole("menuitem", { name, exact: true });
            await item.hover();
            const preview = p.locator('[data-canvas="operation-preview"]').first();
            await preview.waitFor({ state: "attached" });
            if (cancel) {
              await shot("branch-preview");
              await p.keyboard.press("Escape");
              await preview.waitFor({ state: "detached" });
              return state();
            }
            return fire("arrange", () => item.click());
          };
          assert.deepEqual((await pick("鱼骨结构", true)).items, doc.items);
          assert.deepEqual((await state()).history, doc.history);
          let last;
          for (const [name, pattern] of [
            ["括号结构", "brace"],
            ["鱼骨结构", "fishbone"],
            ["时间轴结构", "timeline"],
            ["矩阵结构", "matrix"],
            ["向下排列", "down"],
            ["向右排列", "right"],
            ["树形表格", "tree_table"],
          ]) {
            const scene = await pick(name);
            assert.equal(scene.selection.structure.branch_pattern, pattern);
            assert.equal(scene.items.length, doc.items.length);
            last = scene.items;

            await p.locator('[data-canvas="operation-preview"]').waitFor({ state: "detached" });
            await p.waitForFunction((width) => {
              const paper = document.querySelector('[data-canvas="page"]');
              const view = document
                .querySelector("[data-canvas-viewport]")
                ?.getBoundingClientRect();
              if (!view || paper?.viewBox.baseVal.width !== width) return false;
              const bounds = paper.getBoundingClientRect();
              return (
                bounds.left >= view.left &&
                bounds.top >= view.top &&
                bounds.right <= view.right &&
                bounds.bottom <= view.bottom
              );
            }, scene.page.width);
            await shot("branch-" + pattern);
          }
          const result = await pick("重置分支布局");
          assert(!result.selection.structure.branch_pattern);
          assert.deepEqual((await undo()).items, last);
          for (let i = 0; i < 7; i++) await undo();
          assert.deepEqual((await state()).items, doc.items);
        } else {
          const event = doc.items.find((e) => e.timeline_field?.role === "event");
          await p
            .locator('g[data-element-id="' + event.id + '"]')
            .first()
            .click();
          const dialog = p.getByRole("dialog", { name: "编辑时间线" });
          const field = (name) => dialog.getByLabel(name, { exact: true });
          const change = async () => {
            await btn("编辑时间线").click();
            await dialog.getByRole("combobox", { name: "事件位置" }).selectOption("before");
            for (const [name, value] of [
              ["节点间距", "200"],
              ["轴线粗细", "3"],
            ]) {
              await field(name).fill(value);
              await field(name).press("Tab");
            }
            await dialog
              .getByRole("button", { name: "确定", exact: true, disabled: false })
              .waitFor();
          };
          await change();
          await shot(template + "-layout");
          assert.deepEqual((await state()).items, doc.items);
          await btn("重置布局", dialog).click();
          assert.equal(
            await dialog.getByRole("combobox", { name: "事件位置" }).inputValue(),
            "keep",
          );
          await btn("取消", dialog).click();
          assert.deepEqual((await state()).history, doc.history);
          await change();
          const scene = await fire("arrange", () => btn("确定", dialog).click());
          const { spacing, weight, vertical } = scene.selection.timeline.layout;
          assert(Math.abs(spacing - 200) < 1e-5);
          assert.equal(weight, 3);
          assert.equal(vertical, narrow);
          assert.deepEqual((await undo()).items, doc.items);
        }
        assert.deepEqual(errors, []);
        console.log(template, "布局、预览、取消和撤销通过");
      } catch (e) {
        await shot(template + "-failure");
        throw e;
      } finally {
        await p.close();
      }
    });
  }
} finally {
  await browser.close();
}
