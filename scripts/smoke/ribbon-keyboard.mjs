import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });

try {
  for (const [lang, width, height] of [["zh", 1100, 700], ["zh-TW", 960, 620], ["en", 640, 410]]) {
    await withBridge(":memory:", async (call, url) => {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      await useSvgFixture(call);
      const { doc } = await call("doc_new_from_template", { template: "order", zoom: 1 });
      const p = await browser.newPage({ locale: lang === "zh" ? "zh-CN" : lang, viewport: { width: 1100, height: 700 } });
      p.setDefaultTimeout(5000);
      const errors = [];
      p.on("pageerror", e => errors.push(e.message));
      // 让首次图库请求在菜单打开后才失败，重试时仍保留一次加载期。
      let failFirst, loadRetry;
      const firstRequest = new Promise(resolve => { failFirst = resolve; });
      const retryRequest = new Promise(resolve => { loadRetry = resolve; });
      let attempts = 0;
      await p.route("**/ipc/symbol_catalog", async route => {
        if (++attempts === 1) {
          await firstRequest;
          if (lang === "zh") await route.fulfill({ status: 500, json: { code: "io", message: "test" } });
          else await route.fulfill({ status: 200, contentType: "application/json", body: lang === "en" ? "[" : "null" });
        } else {
          await retryRequest;
          await route.continue();
        }
      });
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      const list = p.getByRole("tablist", { name: t.qat.tabs });
      const tab = id => list.getByRole("tab", { name: t.tabs[id], exact: true });
      const panel = p.locator("[data-ribbon-tab]:visible");
      const menu = p.locator(".ribbon-popup:visible").first();
      const focused = async (button, key) =>
        assert(await button.evaluate(b => b === document.activeElement), key);
      const key = code => p.keyboard.press(code);
      let menus = 0;
      async function checkMenu(trigger) {
        const name = await trigger.getAttribute("aria-label") || await trigger.innerText();
        await trigger.press("ArrowUp");
        await menu.waitFor();
        const state = await menu.evaluate(el => {
          const box = el.getBoundingClientRect();
          const f = document.activeElement.getBoundingClientRect();
          return {
            inside: box.x >= 0 && box.y >= 0 && box.right <= innerWidth && box.bottom <= innerHeight,
            fit: el.scrollWidth <= el.clientWidth + 1,
            focused: el.contains(document.activeElement) && f.bottom <= box.bottom + 1 && f.top >= box.top - 1,
          };
        });
        assert.deepEqual(state, { inside: true, fit: true, focused: true }, lang + " " + name);
        await key("Escape");
        await menu.waitFor({ state: "hidden" });
        await focused(trigger, name);
        menus++;
      }
      const scene = await call("scene_get", { zoom: 1 });
      const shape = scene.items.find(item => item.kind === "shape" && !item.locked);
      await p.locator('[data-canvas=page] g[data-element-id="' + shape.id + '"]').click();
      // 键盘遍历时鼠标留在标题栏外沿，避免鼠标恰好悬停在弹出菜单的二级入口。
      await p.mouse.move(1, 1);
      const replace = panel.getByRole("button", { name: t.ribbon.replaceShape, exact: true });
      await replace.press("ArrowUp");
      await menu.getByRole("status").waitFor();
      assert(await menu.evaluate(el => el.contains(document.activeElement)));
      await key("Escape");
      await focused(replace, "cancel pending catalog");
      await replace.press("ArrowUp");
      await menu.getByRole("status").waitFor();
      failFirst();
      const retry = menu.getByRole("button", { name: t.start.retry });
      await retry.waitFor();
      await focused(retry, "catalog retry");
      await key("Enter");
      await menu.getByRole("status").waitFor();
      loadRetry();
      const lastShape = menu.locator("[data-picker-group] button").last();
      await lastShape.waitFor();
      await focused(lastShape, "last symbol after retry");
      assert.equal(attempts, 2);
      await key("Escape");
      await focused(replace, "return after retry");
      await tab("symbols").press("Enter");
      const edits = panel.locator('.compact-symbolEdit button[aria-haspopup="menu"]:enabled');
      await edits.first().waitFor();
      assert.equal(await edits.count(), 2);
      await p.setViewportSize({ width, height });
      for (const trigger of await edits.all()) await checkMenu(trigger);
      await tab("home").press("Enter");
      await p.locator("[data-canvas-viewport]").focus();
      const [res] = await Promise.all([
        p.waitForResponse(r => r.url().endsWith("/ipc/selection_all")),
        p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
      ]);
      const before = await res.json();
      const file = p.getByRole("button", { name: t.qat.file, exact: true });
      await checkMenu(file);
      // 先测出新建的位置，再把指针停在那里，用键盘重新打开同一个菜单。
      await file.press("ArrowDown");
      const branch = menu.locator("[data-branch] > button").first();
      const box = await branch.boundingBox();
      await key("Escape");
      await menu.waitFor({ state: "hidden" });
      await p.mouse.move(box.x + 14, box.y + 8);
      await file.press(height >= 620 ? "ArrowUp" : "ArrowDown");
      await menu.waitFor();
      await p.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
      assert.equal(await branch.getAttribute("aria-expanded"), "false");
      if (height >= 620) assert(!(await branch.evaluate(el => el === document.activeElement)));
      await p.mouse.move(box.x + 18, box.y + 8);
      await menu.locator("[data-cascade]").waitFor();
      await key("Escape");
      await focused(branch, "new");
      await key("Escape");
      await focused(file, "file");
      await p.mouse.move(1, 1);
      await tab("home").press("ArrowLeft");
      await focused(tab("ai"), "wrap");
      for (const id of ["home", "insert", "design", "view", "symbols", "advanced", "ai"]) {
        await key("ArrowRight");
        await focused(tab(id), id);
        assert.equal(await tab(id).getAttribute("aria-controls"), await panel.getAttribute("id"));
        await key("ArrowDown");
        assert(await panel.evaluate(el => el.contains(document.activeElement)), id);
        await key("Escape");
        await focused(tab(id), id);
        const triggers = panel.locator('button:is([aria-haspopup="menu"],[aria-haspopup="listbox"]):enabled:visible');
        for (const trigger of await triggers.all()) await checkMenu(trigger);
        if (await triggers.count()) {
          await key("Escape");
          await focused(tab(id), id);
        }
      }
      assert(menus >= 58, String(menus));
      await key("Home");
      await focused(tab("home"), "Home");
      await p.locator("[data-ribbon-collapse]").click();
      await panel.waitFor({ state: "hidden" });
      await tab("home").press("ArrowDown");
      await panel.waitFor();
      assert(await panel.evaluate(el => el.contains(document.activeElement)));
      await checkMenu(panel.locator('button[aria-haspopup="menu"]:enabled').first());
      await key("Escape");
      await panel.waitFor({ state: "hidden" });
      await focused(tab("home"), "collapsed");
      // 通过键盘执行普通命令，再从下拉菜单选中一项。临时面板卸载后可继续切页签。
      await tab("view").press("Enter");
      await panel.getByRole("button", {name: t.ribbon.fitPage, exact:true}).press("Enter");
      await panel.waitFor({ state: "hidden" });
      await focused(tab("view"), "after command");
      await key("Enter");
      await panel.getByRole("button", {name: t.ribbon.zoomPresets, exact:true}).press("ArrowDown");
      await menu.getByRole("option", {name:"75%",exact:true}).press("Enter");
      await panel.waitFor({ state: "hidden" });
      await focused(tab("view"), "after menu item");
      const after = await call("scene_get", { zoom: 1 });
      assert.deepEqual(after.selection.ids, before.selection.ids);
      assert.deepEqual(after.history, before.history);
      assert.deepEqual(errors, []);
      console.log(lang, width, height, menus, "次键盘展开、边界、焦点、Esc 与原选区历史通过");
      await p.close();
    }, undefined, 120000);
  }
} finally {
  await browser.close();
}
