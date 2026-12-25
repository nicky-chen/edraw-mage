import assert from "node:assert/strict";
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const zh = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8"));
const browser = await launchSmokeBrowser();
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(16000);
const snap = async (name) => {
  if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
};
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const button = (name) => p.getByRole("button", { name, exact: true }).first();
const fire = async (command, act) => {
  const [response] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/ipc/" + command)),
    act(),
  ]);
  assert(response.ok(), await response.text());
  return response.json();
};
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      const scene = () => call("scene_get", { zoom: 1 });
      const undo = () => fire("undo", () => button("撤销").click());
      const catalog = await call("symbol_catalog");
      await p.goto(url);
      await button("订单处理流程").waitFor();
      await button("新建").click();
      const search = p.getByRole("searchbox", { name: zh.library.search });
      const page = p.locator("[data-canvas=page]");
      await page.waitFor();
      const initial = await scene();
      const tip = p.getByRole("tooltip");
      const overlay = p.locator("[data-canvas=library-drop]");
      await search.fill("AP");
      await search.press("ArrowDown");
      await tip.filter({ hasText: zh.shape.wireless_ap }).waitFor();
      assert.equal(await p.locator("aside [data-symbol-id]").count(), 1);
      await snap("library-ap");
      await p.keyboard.press("Escape");
      await tip.waitFor({ state: "detached" });
      await p.keyboard.press("ArrowUp");
      assert(await search.evaluate((el) => document.activeElement === el));
      assert.deepEqual((await scene()).history, initial.history);
      const center = async (el) => {
        const b = await el.boundingBox();
        return [b.x + b.width / 2, b.y + b.height / 2];
      };
      const drag = async (el, point, cancel = false) => {
        await el.scrollIntoViewIfNeeded();
        await p.mouse.move(...(await center(el)));
        await p.mouse.down();
        await p.mouse.move(...point, { steps: 14 });
        await p.mouse.move(...point);
        await overlay.waitFor({ state: "attached" });
        await tip.waitFor({ state: "detached" });
        if (cancel) {
          await p.keyboard.press("Escape");
          await p.mouse.up();
          await overlay.waitFor({ state: "detached" });
          return;
        }
      };
      // 模拟原生宿主接管 HTML 拖放，左栏仍须独立完成指针插入。
      await p.evaluate(() => {
        window.addEventListener(
          "pointerdown",
          (e) => {
            window.lastPointerId = e.pointerId;
          },
          true,
        );
        for (const name of ["dragstart", "dragover", "drop"]) {
          window.addEventListener(
            name,
            (e) => {
              e.preventDefault();
              e.stopImmediatePropagation();
            },
            true,
          );
        }
      });
      const centerPage = await center(page);
      await search.fill("UML");
      await button(zh.library.collapseAll).click();
      assert.equal(await p.locator("[data-library=structures] [draggable=true]").count(), 0);
      await button(zh.library.expandAll).click();
      assert.equal(await p.locator("[data-library=structures] [draggable=true]").count(), 2);
      await search.fill("判定");
      const decision = button("判断");
      await drag(decision, centerPage, true);
      assert.deepEqual((await scene()).items, initial.items);
      assert.deepEqual((await scene()).history, initial.history);
      for (const destination of ["source", "toolbar", "blur", "cancel"]) {
        await drag(decision, centerPage);
        if (destination === "blur") await p.evaluate(() => window.dispatchEvent(new Event("blur")));
        else if (destination === "cancel") {
          await decision.evaluate((button) =>
            button.dispatchEvent(
              new PointerEvent("pointercancel", { pointerId: window.lastPointerId, bubbles: true }),
            ),
          );
        } else {
          await p.mouse.move(
            ...(await center(destination === "source" ? decision : button("撤销"))),
          );
        }
        await p.mouse.up();
        await overlay.waitFor({ state: "detached" });
        assert.equal(await p.locator("[data-library-drag]").count(), 0);
        assert.deepEqual((await scene()).history, initial.history, destination);
      }
      // 只有一次移动，不能依赖上一次预览返回，也不能在源按钮再插一次。
      await p.mouse.move(...(await center(decision)));
      await p.mouse.down();
      await p.mouse.move(...centerPage);
      await fire("element_insert", () => p.mouse.up());
      assert.equal((await scene()).items.length, 1);
      assert.deepEqual((await undo()).items, initial.items);
      await fire("element_insert", () => decision.click());
      const base = await scene();
      assert.equal(base.items.length, 1);
      await drag(decision, centerPage);
      const pending = await scene();
      assert.deepEqual(pending.items, base.items);
      assert.deepEqual(pending.history, base.history);
      await snap("library-cascade");
      const first = overlay.locator("path").first();
      const transform = await first.getAttribute("transform");
      const added = await fire("element_insert", () => p.mouse.up());
      await overlay.waitFor({ state: "detached" });
      assert.equal(added.items.length, 2);
      const item = added.items.find((i) => i.id === added.selection.ids[0]);
      const match = transform.match(/translate\(([-.\d]+) ([-.\d]+)\)/);
      assert(match, transform);
      assert(
        Math.abs(Number(match[1]) - item.x) < 0.02 && Math.abs(Number(match[2]) - item.y) < 0.02,
        JSON.stringify([transform, item.x, item.y]),
      );
      assert(item.x !== base.items[0].x || item.y !== base.items[0].y);
      assert.deepEqual((await undo()).items, base.items);
      assert.deepEqual((await undo()).items, initial.items);
      console.log("Keyboard, cancel, cascade preview and undo passed");
      for (const role of ["entity", "class", "lifeline", "rack"]) {
        await search.fill(zh.structure[role]);
        const el = p
          .locator("[data-library=structures]")
          .getByRole("button", { name: zh.structure[role], exact: true });
        await drag(el, centerPage);
        if (role === "entity") await snap("library-entity");
        const paths = await overlay.locator("path").count();
        assert(paths >= (role === "rack" ? 1 : 3));
        assert.deepEqual((await scene()).items, initial.items);
        const result = await fire("arrange", () => p.mouse.up());
        assert(
          result.items.some((i) => i.diagram_part?.role === role),
          role,
        );
        assert.equal(result.history.undo.length, 1);
        await overlay.waitFor({ state: "detached" });
        assert.deepEqual((await undo()).items, initial.items);
        console.log(role, paths);
      }
      // 在连续缩放和窄窗下验证插入，落点应与最后一帧预演一致。
      for (const [width, control] of [
        [960, "放大"],
        [1454, "缩小"],
      ]) {
        await p.setViewportSize({ width, height: 902 });
        await button(control).click();
        await search.fill("XOR");
        const target = button(zh.shape.bpmn_exclusive);
        const loc = await center(page);
        await drag(target, [loc[0] + 30, loc[1] - 45]);
        const outline = overlay.locator("path").first();
        await outline.waitFor({ state: "attached" });
        const projected = await center(outline);
        const added = await fire("element_insert", () => p.mouse.up());
        const b = await page.boundingBox();
        const [node] = added.items;
        assert(
          Math.abs(
            projected[0] - (b.x + ((node.x + node.width / 2) * b.width) / added.page.width),
          ) < 2,
        );
        assert(
          Math.abs(
            projected[1] - (b.y + ((node.y + node.height / 2) * b.height) / added.page.height),
          ) < 2,
        );
        assert.deepEqual((await undo()).items, initial.items);
      }
      let total = 0;
      for (const group of catalog) {
        for (const symbol of group.symbols) {
          const name = symbol.name || zh.shape[symbol.id];
          await search.fill(name);
          const result = p.locator(
            "aside button[data-symbol-id=" + JSON.stringify(symbol.id) + "]",
          );
          await result.waitFor();
          assert.equal(await result.count(), 1);
          // 同名符号可能分属多个库，按实际搜索结果走一遍，焦点循环也不能无限等待。
          const matches = await p.locator("aside button[data-symbol-id]").count();
          await search.press("ArrowDown");
          for (
            let move = 0;
            move < matches && !(await result.evaluate((el) => el === document.activeElement));
            move++
          )
            await p.keyboard.press("ArrowRight");
          assert(await result.evaluate((el) => el === document.activeElement), symbol.id);
          await tip.filter({ hasText: name }).waitFor();
          assert.equal(await tip.locator("circle").count(), symbol.ports?.length ?? 0, symbol.id);
          const inserted = await fire("element_insert", () => result.press("Enter"));
          assert.equal(inserted.items.length, 1, symbol.id);
          assert.equal(inserted.items[0].stencil ?? inserted.items[0].shape, symbol.id);
          assert.equal(inserted.history.undo.length, 1, symbol.id);
          assert.deepEqual((await undo()).items, initial.items);
          total++;
        }
        console.log(group.category, group.symbols.length);
      }
      let assets = 0;
      const art = p.locator("[data-library=artwork]");
      for (const [id, label] of Object.entries(zh.rail.icons)) {
        await search.fill(label);
        if (id === "flag") {
          await p.locator('aside [data-symbol-id="flag"]').waitFor();
          await snap("library-shape-image");
        }
        const urls = new Set();
        for (const source of ["icon", "sticker"]) {
          const tile = art.getByRole("button", {
            name: zh.rail[source] + " · " + label,
            exact: true,
          });
          await tile.waitFor();
          urls.add(await tile.locator("img").getAttribute("src"));
          const inserted = await fire("image_insert", () => tile.click());
          assert.equal(inserted.items.length, 1);
          assert.equal(inserted.items[0].kind, "image");
          assert.equal(inserted.history.undo.length, 1);
          assert.deepEqual((await undo()).items, initial.items);
          assets++;
        }
        assert.equal(urls.size, 2, label);
      }
      console.log("Image assets OK", assets);
      assert.deepEqual(errors, []);
      console.log("Symbols OK", total);
    },
    "design/stencils",
    1800000,
  );
} finally {
  await browser.close();
}
