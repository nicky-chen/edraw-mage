import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { chromium, webkit } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const browser =
  process.env.EM_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const [lang, width, height] of [
    ["zh", 1440, 900],
    ["zh-TW", 960, 620],
    ["en", 820, 520],
  ]) {
    await withBridge(":memory:", async (call, url) => {
      const gpu = process.env.EM_GPU === "1";
      if (gpu) {
        await call("view_preferences", {
          edits: [["editor.view", JSON.stringify({ nativeCanvas: true })]],
        });
      } else await useSvgFixture(call);
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const doc = await call("doc_new", { title: "Left rail" });
      // 已经保存在旧文档中的贴纸，文件名与素材名称无关。
      const base = gpu
        ? '<rect x="-2" y="-2" width="28" height="28" rx="5" fill="#017fff"/>'
        : '<path d="M-1 2Q0 -3 6 -2L22 -1Q27 0 26 7L25 22Q24 27 18 26L2 25Q-3 24 -2 18Z" fill="#017fff"/>';
      const data_url =
        "data:image/svg+xml;base64," +
        Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="-4 -4 32 32">' +
            base +
            '<circle cx="23" cy="1" r="3" fill="#e74c3c"/>' +
            '<path d="M2 11L12 3L22 11M5 9V21H10V14H14V21H19V9" fill="none" stroke="#ffffff" stroke-linejoin="round" stroke-linecap="round" stroke-width="2.2"/></svg>',
        ).toString("base64");
      await call("image_insert", {
        x: doc.page.width / 2,
        y: doc.page.height / 2,
        data_url,
        zoom: 1,
        name: "dot.svg",
      });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width, height },
      });
      p.setDefaultTimeout(5000);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const scene = () => call("scene_get", { zoom: 1 });
      const rail = p.getByRole("navigation", { name: t.rail.nav });
      const button = (name, scope = rail) => scope.getByRole("button", { name, exact: true });
      const canvas = p.locator("[data-canvas-viewport]");
      const focused = async (locator) =>
        assert(
          await locator.evaluate((el) => el === document.activeElement),
          await p.evaluate(() => document.activeElement.outerHTML.slice(0, 125)),
        );
      const fire = async (cmd, action) => {
        const response = p.waitForResponse((res) => res.url().endsWith("/ipc/" + cmd));
        await action();
        const res = await response;
        assert(res.ok(), await res.text());
        return res.json();
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await canvas.waitFor();
      // 只需建立一个已知选区。首次适配期间图片仍在移动，点击可能落到空白并异步清选。
      if (gpu) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      else await p.locator('[data-canvas="content"] [data-element-id]').first().waitFor();
      await canvas.focus();
      const original = await fire("selection_all", () =>
        p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
      );
      assert.equal(original.selection.ids.length, 1);
      const tiles = [
        ["template", t.template.order, "template_insert"],
        ["symbols", t.shape.rectangle, "element_insert"],
        ["text", t.rail.styles.body, "text_insert"],
        ["image", t.rail.image + " 1", "image_insert"],
        ["icon", t.rail.icons.mail, "image_insert"],
        ["sticker", t.rail.icons.heart, "image_insert"],
        ["chart", t.template.chart_bar, "template_insert"],
        ["component", t.ribbon.table + " 3 × 3", "table_insert"],
      ];
      await button(t.rail.symbols).press("End");
      await focused(button(t.rail.component));
      await p.keyboard.press("Home");
      for (const [key, label, cmd] of tiles) {
        console.log(lang, key);
        const tab = button(t.rail[key]);
        await focused(tab);
        if (key === "template") {
          await p.route("**/ipc/template_catalog", (route) => route.abort(), { times: 1 });
        }
        await p.keyboard.press("Enter");
        const pane = p.locator('aside[data-pane="' + key + '"]');
        await pane.waitFor();
        if (key === "template") {
          await button(t.start.retry, pane).click();
          await button(label, pane).first().waitFor();
        }
        await button(t.rail.collapse).click();
        await pane.waitFor({ state: "detached" });
        await button(t.rail.expand).click();
        await pane.waitFor();
        const search = pane.getByRole("searchbox");
        await tab.press("ArrowRight");
        await focused(search);
        if (key === "chart") {
          const input = pane.getByRole("textbox");
          const pie = button(t.insertMenu.pie, pane).first();
          await input.fill("0，0;");
          assert(await pie.isDisabled());
          await input.fill("2 3 7;");
          const chart = await fire(cmd, () => pie.click());
          assert.equal(chart.selection.ids.length, 9);
          assert.deepEqual(
            (await fire("undo", () => button(t.qat.undo, p).first().click())).items,
            original.items,
          );
          await input.fill("2 3 7");
        }
        await search.fill("absentXYZ123");
        // WebKit 在输入事件返回后才可能完成筛选，等可见结果清空再验证键盘行为。
        await pane.locator("button[draggable=true]:visible").first().waitFor({ state: "hidden" });
        await search.press("ArrowDown");
        await focused(search);
        await search.press("Escape");
        assert.equal(await search.inputValue(), "");
        if (key === "chart") assert.equal(await pane.getByRole("textbox").inputValue(), "2 3 7");
        await search.fill(label);
        const tile =
          key === "symbols"
            ? pane.locator('[data-symbol-id="rectangle"]').first()
            : button(label, pane).first();
        await tile.waitFor();
        await search.press("ArrowDown");
        await p.keyboard.press("End");
        await p.keyboard.press("Home");
        await focused(tile);
        // 符号的详情提示先接收一次 Esc，焦点仍留在缩略图。
        if (key === "symbols" && (await tile.getAttribute("aria-describedby"))) {
          await p.keyboard.press("Escape");
          await focused(tile);
        }
        await p.keyboard.press("Escape");
        await focused(search);
        await search.press("ArrowDown");
        await focused(tile);
        if (key === "template") {
          await p.keyboard.press("ArrowRight");
          await p.keyboard.press("Delete");
          await focused(tile);
          const untouched = await scene();
          assert.deepEqual(untouched.items, original.items);
          assert.deepEqual(untouched.selection.ids, original.selection.ids);
        }
        if (key === "sticker") {
          const before = await scene();
          await tile.hover();
          const tip = p.getByRole("tooltip").filter({ hasText: label });
          await tip.waitFor();
          assert.equal(
            await tip.locator("img").getAttribute("src"),
            await tile.locator("img").getAttribute("src"),
          );
          await p.mouse.down();
          await p.mouse.move(width - 2, height - 2, { steps: 8 });
          await tip.waitFor({ state: "hidden" });
          const badge = p.locator("[data-library-drag]");
          await badge.waitFor();
          const bounds = await badge.boundingBox();
          assert(bounds.x >= 0 && bounds.x + bounds.width < width - 2);
          assert(bounds.y >= 0 && bounds.y + bounds.height < height - 2);
          await p.keyboard.press("Escape");
          await p.mouse.up();
          await badge.waitFor({ state: "detached" });
          const canceled = await scene();
          assert.deepEqual(canceled.items, before.items);
          assert.deepEqual(canceled.history, before.history);
          await tile.focus();
        }
        for (const drag of [false, true]) {
          const inserted = await fire(cmd, async () => {
            if (!drag) await p.keyboard.press("Enter");
            else {
              await tile.scrollIntoViewIfNeeded();
              const box = await canvas.boundingBox();
              const from = await tile.boundingBox();
              await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
              await p.mouse.down();
              await p.mouse.move(box.x + box.width * 0.68, box.y + box.height * 0.55, {
                steps: 15,
              });
              await p.mouse.move(box.x + box.width * 0.69, box.y + box.height * 0.55);
              if (key === "sticker" || key === "icon") {
                const badge = p.locator("[data-library-drag]");
                assert.equal(
                  await badge.locator("img").getAttribute("src"),
                  await tile.locator("img").getAttribute("src"),
                );
                assert.equal(await badge.textContent(), label);
              }
              await p.mouse.up();
              assert.equal(await p.locator("[data-library-drag]").count(), 0);
            }
          });
          assert(inserted.items.length > original.items.length);
          assert.equal(inserted.history.undo.length, (original.history?.undo.length ?? 0) + 1);
          if (key === "text") {
            const editor = canvas.locator("[contenteditable=true]");
            await editor.waitFor();
            await p.keyboard.insertText("Body");
            const typed = await fire("text_commit", () => p.keyboard.press("Escape"));
            await editor.waitFor({ state: "hidden" });
            assert.equal(typed.items.at(-1).raw_text, "Body");
            const beforeText = await fire("undo", () => button(t.qat.undo, p).first().click());
            assert.deepEqual(beforeText.items, inserted.items);
          }
          const undone = await fire("undo", () => button(t.qat.undo, p).first().click());
          assert.deepEqual(undone.items, original.items);
        }
        if (key === "template") {
          await tile.hover();
          const name = (key) => t.studio[key].replace("{{name}}", label);
          await button(name("save"), pane).click();
          await button(t.studio.saved, pane).click();
          await search.fill("");
          assert.equal(await tile.count(), 1);
          await button(name("remove"), pane).click();
          await pane.getByText(t.studio.noSaved, { exact: true }).waitFor();
          await button(t.studio.recent, pane).click();
          assert.equal(await pane.locator("button[draggable=true]").count(), 1);
          await tile.waitFor();
          await button(t.studio.recent, pane).click();
          await pane.getByRole("heading", { name: t.studio.recent, exact: true }).waitFor();
          assert.equal(await button(label, pane).count(), 1);
          assert.deepEqual((await scene()).items, original.items);
        }
        if (key === "text") {
          const before = await scene();
          assert(before.history.redo.length > 0);
          await fire(cmd, () => tile.press("Enter"));
          await canvas.locator("[contenteditable=true]").waitFor();
          const canceled = await fire("text_commit", () => p.keyboard.press("Escape"));
          assert.deepEqual(canceled.items, before.items);
          assert.deepEqual(canceled.history, before.history);
          assert.deepEqual(canceled.page, before.page);
        }
        await tab.press("ArrowDown");
      }
      await focused(button(t.rail.template));
      assert.deepEqual((await scene()).items, original.items);
      await p.getByRole("tab", { name: t.tabs.insert, exact: true }).click();
      const more = t.ribbon.moreOptionsNamed.replace("{{name}}", t.ribbon.image);
      for (const [key, menu, label] of [
        ["icon", t.rail.icon, t.rail.icons.mail],
        ["sticker", t.insertMenu.clipArt, t.rail.icons.heart],
      ]) {
        await canvas.focus();
        const before = await fire("selection_all", () =>
          p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
        );
        await button(t.rail.collapse).click();
        await button(more, p.locator("[data-ribbon-tab=insert]")).click();
        await p.getByRole("menuitem", { name: menu, exact: true }).click();
        const pane = p.locator('aside[data-pane="' + key + '"]');
        const replace = pane.getByRole("checkbox", { name: t.rail.replaceImage });
        await replace.check();
        await pane.getByRole("searchbox").fill(label);
        const changed = await fire("image_replace", () => button(label, pane).click());
        assert.equal(changed.items.length, 1);
        assert.notEqual(changed.items[0].href, before.items[0].href);
        for (const field of ["id", "x", "y", "width", "height", "rotation"])
          assert.equal(changed.items[0][field], before.items[0][field]);
        assert.equal(changed.history.undo.length, before.history.undo.length + 1);
        assert(!(await replace.isChecked()));
        const undone = await fire("undo", () => button(t.qat.undo, p).first().click());
        assert.deepEqual(undone.items, before.items);
        const redone = await fire("redo", () => button(t.qat.redo, p).first().click());
        assert.deepEqual(redone.items, changed.items);
        await fire("undo", () => button(t.qat.undo, p).first().click());
        console.log(lang, menu, "下拉直达、原位替换、撤销与重做通过");
      }
      await canvas.focus();
      const selected = await fire("selection_all", () =>
        p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
      );
      const stickers = p.locator('aside[data-pane="sticker"]');
      const fix = button(t.rail.straightenSticker, stickers);
      await fix.waitFor();
      const after = await fire("image_replace", () => fix.click());
      await fix.waitFor({ state: "hidden" });
      assert.equal(after.items.length, 1);
      for (const field of ["id", "x", "y", "width", "height", "rotation"])
        assert.equal(after.items[0][field], selected.items[0][field]);
      await stickers.getByRole("searchbox").fill(t.rail.icons.home);
      const home = button(t.rail.icons.home, stickers);
      const asset = await call("asset_get", { id: after.items[0].href.slice(6) });
      assert.equal(asset.data_url, await home.locator("img").getAttribute("src"));
      assert(!Buffer.from(asset.data_url.split(",")[1], "base64").toString().includes("<circle"));
      const undone = await fire("undo", () => button(t.qat.undo, p).first().click());
      assert.deepEqual(undone.items, selected.items);
      const redone = await fire("redo", () => button(t.qat.redo, p).first().click());
      assert.deepEqual(redone.items, after.items);
      console.log(lang, "旧贴纸原位校正、内容比对及撤销重做通过");
      assert.deepEqual(errors, []);
      await p.close();
      console.log(lang, width, height, "八栏切换、收展、搜索、键盘插入、拖放与一步撤销通过");
    });
  }
} finally {
  await browser.close();
}
