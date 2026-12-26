// 离线功能表中的主按钮和同名下拉分别操作，核对实际落到页面的属性。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";
const browser = await launchSmokeBrowser();
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      const original = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(7000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + original.doc.id + '"]').click();
      const click = (role, name) => p.getByRole(role, { name, exact: true }).first().click();
      const press = (name) => click("button", name);
      const act = async (cmd, fn) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          fn(),
        ]);
        assert(r.ok(), await r.text());
        const s = await r.json();
        await p.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
            ),
        );
        return s;
      };
      const undo = async (expected = original) => {
        const restored = await act("undo", () => press("撤销"));
        assert.deepEqual(restored.items, expected.items);
        assert.deepEqual(restored.page, expected.page);
        assert.equal(restored.history.undo.length, expected.history.undo.length);
      };
      await click("tab", "设计");
      for (const menu of [false, true]) {
        if (menu) await press("一键美化更多选项");
        const s = await act("theme_apply", () => click(menu ? "menuitem" : "button", "一键美化"));
        assert.notDeepEqual(s.items, original.items);
        assert.equal(s.history.undo.length, 1);
        await undo();
        console.log(menu ? 89 : 88, "一键美化 OK");
      }
      await press("背景颜色");
      const color = await act("page", () =>
        p.locator('.ribbon-popup [aria-label="#d9ecff" i]').first().click(),
      );
      assert.equal(color.page.background.toLowerCase(), "#d9ecff");
      const mode = async grid => {
        for (const [label, active] of [["网格背景", grid], ["纯色背景", !grid]]) {
          assert.equal(await p.getByRole("button", { name: label, exact: true }).getAttribute("aria-pressed"), String(active));
        }
        const scene = await call("scene_get", {zoom: 1});
        assert.deepEqual(scene.history, color.history);
        assert.deepEqual(scene.page, color.page);
      };
      await mode(false);
      await press("网格背景");
      await mode(true);
      await press("网格背景");
      await mode(true);
      await click("tab", "视图");
      const grid = p.getByRole("checkbox", {name: "网格线", exact: true});
      assert(await grid.isChecked());
      await grid.click();
      await click("tab", "设计");
      await mode(false);
      await press("网格背景");
      await press("纯色背景");
      await mode(false);
      await undo();
      console.log(93, "背景色与网格模式交叉切换、保留历史 OK");
      await press("背景图片");
      const [pick] = await Promise.all([
        p.waitForEvent("filechooser"),
        click("menuitem", "选择图片…"),
      ]);
      const photo = await act("page", () => pick.setFiles("src-tauri/icons/32x32.png"));
      assert.equal(photo.page.background_image.fit, "stretch");
      await press("背景图片");
      const tile = await act("page", () => click("menuitemradio", "平铺"));
      assert.equal(tile.page.background_image.fit, "tile");
      await press("背景图片");
      const removed = await act("page", () => click("menuitem", "移除背景图"));
      assert(!removed.page.background_image);
      await undo(tile);
      await undo(photo);
      await undo();
      console.log("94–96 图片加载、平铺和移除 OK");
      for (const [name, field, num] of [
        ["边框和标题", "frame", 97],
        ["水印", "watermark", 99],
      ]) {
        const main = p.getByRole("button", {name, exact: true}).first();
        const arrow = p.getByRole("button", {name: name + "更多选项", exact: true}).first();
        const pressed = async expected => assert.equal(await main.getAttribute("aria-pressed"), String(expected));
        await pressed(false);
        await arrow.click();
        await pressed(false);
        assert.equal(await arrow.getAttribute("aria-expanded"), "true");
        await p.keyboard.press("Escape");
        assert.equal(await arrow.getAttribute("aria-expanded"), "false");
        assert(await arrow.evaluate(el => el === document.activeElement));
        const shown = await act("page", () => press(name));
        await pressed(true);
        assert(shown.page[field]);
        await press(name + "更多选项");
        const hidden = await act("page", () => click("menuitemradio", "无" + name));
        assert(!hidden.page[field]);
        await pressed(false);
        await undo(shown);
        await pressed(true);
        await undo();
        await pressed(false);
        console.log(num, num + 1, name, "OK");
      }
      const auto = await act("page", () => press("自动扩展"));
      assert.equal(auto.page.auto_expand, !original.page.auto_expand);
      await undo();
      const fit = await act("page", () => press("页面适应到绘图"));
      assert.notDeepEqual([fit.page.width, fit.page.height], [original.page.width, original.page.height]);
      await undo();
      await press("方向");
      const orientation = p.getByRole("menu", {name:"方向"});
      const other = orientation.getByRole("button", {pressed:false});
      const turned = await act("page", () => other.click());
      assert.deepEqual([turned.page.width,turned.page.height], [original.page.height, original.page.width]);
      await undo();
      const units = p.getByRole("menu", {name: "单位"}).getByRole("menuitemradio");
      for (const i of [1, 2, 3, 0]) {
        await press("单位");
        assert.equal(await units.count(), 4);
        await units.nth(i).click();
        await press("单位");
        assert.equal(await units.nth(i).getAttribute("aria-checked"), "true");
        await p.keyboard.press("Escape");
      }
      assert.deepEqual((await call("scene_get",{zoom:1})).page, original.page);
      console.log("自动扩展、适应绘图、方向和四种单位通过");
      assert.deepEqual(errors, []);
      await p.close();
    },
    undefined,
    90000,
  );
} finally {
  await browser.close();
}
