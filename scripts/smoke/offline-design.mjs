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
        const shown = await act("page", () => press(name));
        assert(shown.page[field]);
        await press(name + "更多选项");
        const hidden = await act("page", () => click("menuitemradio", "无" + name));
        assert(!hidden.page[field]);
        await undo(shown);
        await undo();
        console.log(num, num + 1, name, "OK");
      }
      assert.deepEqual(errors, []);
      await p.close();
    },
    undefined,
    90000,
  );
} finally {
  await browser.close();
}
