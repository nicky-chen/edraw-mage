import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      if (process.env.EM_GPU === "1")
        await call("view_preferences", {
          edits: [["editor.view", JSON.stringify({ nativeCanvas: true })]],
        });
      else await useSvgFixture(call);
      const { doc } = await call("doc_new", { title: "Shelves" });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1360, height: 880 } });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(5500);
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      const button = (host, name) => host.getByRole("button", { name, exact: true });
      const rail = p.getByRole("navigation", { name: "左侧工具栏" });
      const pane = p.locator("aside[data-pane]");
      const search = pane.getByRole("searchbox");
      const activeDoc = p.locator("[data-doc-id][aria-selected=true]");
      assert.equal((await activeDoc.boundingBox()).height, 32);
      const right = p.locator("nav.w-right-strip");
      const guideButton = button(right, "操作指南");
      if ((await guideButton.getAttribute("aria-pressed")) !== "true") await guideButton.click();
      const guide = p.locator('[data-editor-panel="guide"]');
      await guide.waitFor();
      assert.equal((await guide.boundingBox()).width, 399);
      assert.equal((await guide.getByRole("searchbox").locator("..").boundingBox()).height, 34);
      const stripBox = await right.boundingBox();
      const guideBox = await guideButton.boundingBox();
      assert.deepEqual([stripBox.width, guideBox.width, guideBox.height, guideBox.y - stripBox.y],
        [36, 35, 35, 167]);
      await guideButton.click();
      await guide.waitFor({ state: "detached" });
      const choose = async (name, id) => {
        const tab = button(rail, name);
        if ((await tab.getAttribute("aria-pressed")) !== "true") await tab.click();
        await p.locator('aside[data-pane="' + id + '"]').waitFor();
        await search.waitFor();
        const searchBox = await search.locator("..").boundingBox();
        const panelBox = await pane.boundingBox();
        assert.deepEqual([searchBox.x - panelBox.x, searchBox.y - panelBox.y,
          searchBox.width, searchBox.height], [16, 16, panelBox.width - 32, 32], id);
        assert(await pane.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), id);
        if (process.env.EM_SHOTS)
          await pane.screenshot({ path: join(process.env.EM_SHOTS, id + ".png") });
      };
      const fire = async (cmd, locator) => {
        const res = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        await locator.click();
        const r = await res;
        assert(r.ok(), await r.text());
        return r.json();
      };
      const undo = async () => fire("undo", button(p, "撤销").first());
      await choose("符号", "symbols");
      const filter = button(pane, "筛选图形");
      assert.equal(await filter.getAttribute("aria-expanded"), "false");
      await filter.click();
      await button(pane, "常用").click();
      await filter.click();
      await button(pane, "常用").click();
      await search.fill("矩形");
      await choose("模板", "template");
      await choose("符号", "symbols");
      assert.equal(await search.inputValue(), "矩形");
      await choose("模板", "template");
      const select = pane.getByRole("combobox").first();
      await select.locator("option").nth(3).waitFor({ state: "attached" });
      const opts = await select.locator("option").evaluateAll((list) => list.map((el) => el.value));
      for (const id of opts.slice(2)) {
        await select.selectOption(id);
        if (await pane.getByLabel("细分类别").count()) break;
      }
      await pane.getByLabel("细分类别").selectOption({ index: 1 });
      await pane.locator("button[draggable=true]").first().waitFor();
      await button(pane, "推荐模板").click();
      assert.equal(await select.inputValue(), "");
      const thumb = pane.locator("button[data-preview-name]").first();
      await thumb.hover();
      const preview = p.getByRole("tooltip");
      await preview.waitFor();
      await preview.locator("img").evaluate((img) => img.decode());
      await p.keyboard.press("Escape");
      await preview.waitFor({ state: "hidden" });
      await choose("图标", "icon");
      const icons = pane.locator("button[draggable=true]");
      assert.equal(await icons.count(), 96);
      const size = pane.getByLabel("插入尺寸");
      assert.equal(await size.inputValue(), "48");
      await pane.getByLabel("图标风格").selectOption("multi");
      assert.equal(await icons.count(), 48);
      const tint = button(pane, "图标颜色");
      await tint.click();
      const colors = p.getByRole("menu", { name: "图标颜色" });
      await colors.getByRole("menuitem", { name: "取色器" }).waitFor();
      await p.keyboard.press("Escape");
      await colors.waitFor({ state: "hidden" });
      assert(await tint.evaluate((el) => el === document.activeElement));
      await tint.click();
      await colors.getByRole("menuitem", { name: "更多颜色…" }).click();
      const picker = p.getByRole("dialog", { name: "更多颜色" });
      const hex = picker.getByLabel("十六进制");
      await hex.fill("#f54791");
      await hex.press("Enter");
      await button(picker, "确定").click();
      await picker.waitFor({ state: "hidden" });
      assert.equal(await tint.getAttribute("title"), "#f54791");

      for (const n of [16, 24, 32, 48, 64, 128]) {
        await size.selectOption(String(n));
        const data = await icons.first().locator("img").getAttribute("src");
        assert(Buffer.from(data.split(",")[1], "base64").toString().includes("#f54791"));
        const result = await fire("image_insert", icons.first());
        assert.equal(result.items.at(-1).width, n * 0.75);
        if (n !== 128) assert.equal((await undo()).items.length, 0);
      }
      await choose("贴纸", "sticker");
      const packs = pane.locator("[data-sticker-pack]");
      const category = pane.getByRole("combobox", { name: "贴纸分类" });
      assert.equal(await packs.count(), 10);
      if (process.env.EM_SHOTS)
        await pane.screenshot({ path: join(process.env.EM_SHOTS, "sticker-overview.png") });
      assert.equal(await category.locator("option").count(), 12);
      assert.equal(await icons.count(), 0);
      assert.equal(await packs.first().locator("img").count(), 9);
      const faceCover = await packs.nth(2).boundingBox();
      const secondCover = await packs.nth(1).boundingBox();
      const cover = await packs.first().locator("span").first().boundingBox();
      assert.deepEqual([cover.width, cover.height, secondCover.x - cover.x, faceCover.y - cover.y],
        [88, 88, 96, 118]);
      const beforePacks = await call("scene_get", { zoom: 1 });
      await search.press("ArrowDown");
      await p.keyboard.press("ArrowDown");
      assert(await packs.nth(2).evaluate((el) => document.activeElement === el));
      await p.keyboard.press("Enter");
      const back = pane.locator("[data-pack-back]");
      await back.waitFor();
      assert.equal(await icons.count(), 30);
      const grid = await icons.evaluateAll((buttons) => buttons.map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height };
      }));
      const bounds = await pane.boundingBox();
      // 上一步保留了选中的图片，「替换」一行高 28，加上下方 8 的留白。
      assert(await pane.getByRole("checkbox").isVisible());
      assert.equal(cover.y, bounds.y + 141 + 28 + 8);
      for (const [i, tile] of grid.entries()) {
        assert.deepEqual(tile, {
          x: bounds.x + 16 + 48 * (i % 4),
          y: cover.y + 48 * Math.floor(i / 4),
          width: 40, height: 40,
        });
      }
      if (process.env.EM_SHOTS)
        await pane.screenshot({ path: join(process.env.EM_SHOTS, "faces.png") });
      await choose("图标", "icon");
      await choose("贴纸", "sticker");
      assert.equal(await icons.count(), 30);
      await back.press("ArrowDown");
      assert(await icons.first().evaluate((el) => el === document.activeElement));
      await p.keyboard.press("Escape");
      await packs.first().waitFor();
      assert(await packs.nth(2).evaluate((el) => document.activeElement === el));
      assert.deepEqual((await call("scene_get", { zoom: 1 })).items, beforePacks.items);
      await search.fill("熊猫");
      await button(pane, "熊猫头像").waitFor();
      assert.equal(await icons.count(), 1);
      const animal = await fire("image_insert", icons.first());
      assert.equal(animal.items.at(-1).width, 72);
      assert.deepEqual((await undo()).items, beforePacks.items);
      await search.fill("");
      await packs.last().click();
      await back.click();
      assert(await packs.last().evaluate((el) => document.activeElement === el));
      await category.selectOption("grouped");
      assert.equal(await pane.locator("details").count(), 10);
      assert.equal(await icons.count(), 105);
      const badges = pane.locator("details:nth-of-type(n+5) button[draggable=true]");
      assert.equal(await badges.count(), 48);
      // 在原始尺寸沿每条边取三个截面，避开圆角，检查四边是否水平、垂直且居中。
      const margins = await badges.locator("img").evaluateAll(async (images) => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 96;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        const samples = new Set();
        for (const image of images) {
          await image.decode();
          ctx.clearRect(0, 0, 96, 96);
          ctx.drawImage(image, 0, 0, 96, 96);
          const pixels = ctx.getImageData(0, 0, 96, 96).data;
          const edge = (start, step) => {
            let d = 0;
            while (d < 48 && pixels[4 * (start + step * d) + 3] < 128) d++;
            samples.add(d);
          };
          for (const i of [27, 48, 68]) {
            edge(i, 96);
            edge(95 * 96 + i, -96);
            edge(i * 96, 1);
            edge(i * 96 + 95, -1);
          }
        }
        return [...samples];
      });
      assert.deepEqual(margins, [6]);
      const focusedTile = async (i) =>
        assert(await badges.nth(i).evaluate((el) => el === document.activeElement), "贴纸 " + i);
      // 办公组 4、4、2，下一组首行 4。向下不能跳过末行，向上也不应跳回上一组的错误列。
      await badges.nth(7).press("ArrowDown");
      await focusedTile(9);
      await p.keyboard.press("ArrowDown");
      await focusedTile(11);
      await p.keyboard.press("ArrowUp");
      await focusedTile(9);
      await p.keyboard.press("ArrowUp");
      await focusedTile(5);
      const finance = pane.locator("details").filter({ has: p.getByText("金融", { exact: true }) });
      await finance.locator("summary").click();
      assert.equal(await finance.getAttribute("open"), null);
      await choose("图标", "icon");
      await choose("贴纸", "sticker");
      assert.equal(await finance.getAttribute("open"), null);
      await search.fill("金融");
      assert.notEqual(await finance.getAttribute("open"), null);
      assert.equal(await pane.locator("details").count(), 1);
      await finance.locator("summary").press("Enter");
      assert.equal(await finance.getAttribute("open"), null);
      await search.fill("");
      await search.fill("金融");
      assert.notEqual(await finance.getAttribute("open"), null);
      await search.fill("");
      assert.equal(await finance.getAttribute("open"), null);

      await category.selectOption("finance");
      assert.equal(await icons.count(), 7);
      await icons.first().waitFor();
      await search.fill("钱包");
      assert.equal(await icons.count(), 1);
      await choose("图标", "icon");
      await choose("贴纸", "sticker");
      assert.equal(await category.inputValue(), "finance");
      assert.equal(await search.inputValue(), "钱包");
      await search.fill("");
      await category.selectOption("grouped");
      assert.equal(await finance.getAttribute("open"), null);
      await badges.nth(18).press("ArrowDown");
      await focusedTile(26);
      await choose("图标", "icon");
      assert.equal(await size.inputValue(), "128");
      await button(pane, "重置筛选").click();
      assert.equal(await size.inputValue(), "48");
      console.log("图标尺寸、颜色、筛选、记忆和贴纸类别通过");
      await choose("文字", "text");
      await button(pane, "4项").click();
      const textLayout = pane.locator('[data-layout="diamond-linear"]');
      const added = await fire("arrange", textLayout);
      assert.equal(added.selection.smart.rule.count, 4);
      assert.equal(added.items.length, 5);
      assert.equal((await undo()).items.length, 1);
      assert.equal((await undo()).items.length, 0);
      await button(pane, "多项").click();
      await pane.getByRole("combobox").selectOption("8");
      const arc = await fire("arrange", pane.locator('[data-layout="circle-arc"]'));
      assert.equal(arc.items.length, 8);
      assert.equal((await undo()).items.length, 0);
      await choose("图片", "image");
      assert.equal(await pane.locator("details").count(), 15);
      assert.equal(await icons.count(), 30);
      await pane
        .locator("img")
        .evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
      await button(pane, "AI 图片生成").click();
      const ai = p.locator("[data-local-ai]");
      await ai.locator("strong").filter({ hasText: "图片生成" }).first().waitFor();
      await button(ai, "关闭").click();
      await ai.waitFor({ state: "hidden" });
      await search.fill("科技");
      assert.equal(await icons.count(), 2);
      const image = await fire("image_insert", icons.first());
      assert.equal(image.items[0].width / image.items[0].height, 1.6);
      await undo();
      console.log("文字智能排版和图片主题插入通过");
      await choose("图表", "chart");
      await button(pane, "ECharts").click();
      assert.equal(await pane.locator("[data-chart-kind]").count(), 28);
      const tiles = pane.locator("[data-chart-kind] img");
      await tiles.nth(27).waitFor();
      await tiles.evaluateAll((images) => Promise.all(images.map((img) => img.decode())));
      if (process.env.EM_SHOTS)
        await pane.screenshot({ path: join(process.env.EM_SHOTS, "echarts.png") });
      const one = await tiles.first().boundingBox(),
        two = await tiles.nth(1).boundingBox(),
        three = await tiles.nth(2).boundingBox();
      assert(two.x > one.x && two.y === one.y && three.x === one.x && three.y > one.y);
      await search.fill("堆叠柱状图");
      const stacked = button(pane, "堆叠柱状图");
      await stacked.hover();
      await preview.waitFor();
      const inserted = await fire("image_insert", stacked);
      const modal = p.getByRole("dialog");
      const dock = p.locator('aside[data-editor-panel="chart"]');
      await dock.waitFor();
      assert.equal(await modal.count(), 0);
      assert.equal(inserted.items.length, 1);
      if (process.env.EM_SHOTS)
        await dock.screenshot({ path: join(process.env.EM_SHOTS, "dock.png") });
      const cell = dock.getByRole("textbox", { name: "第 2 行第 2 列", exact: true });
      assert.equal(await cell.inputValue(), "55");
      assert.equal(await dock.locator("td.bg-accent").count(), 0);
      await cell.fill("bad");
      assert(await button(dock, "应用").isDisabled());
      await button(dock, "撤销表格编辑").click();
      assert.equal(await cell.inputValue(), "55");
      await dock.locator("input[type=file]").setInputFiles({
        name: "demo.csv",
        mimeType: "text/csv",
        buffer: Buffer.from("name,A,B\nOne,30,40\nTwo,50,60"),
      });
      await dock.locator('input[value="30"]').first().waitFor();
      await cell.fill("68");
      for (const format of ["CSV", "XLSX"]) {
        const download = p.waitForEvent("download");
        await button(dock, "导出 " + format).click();
        const file = await download;
        const buffer = await readFile(await file.path());
        await cell.fill("21");
        await dock.locator("input[type=file]").setInputFiles({
          name: file.suggestedFilename(),
          mimeType: "application/octet-stream",
          buffer,
        });
        await dock.locator('input[value="68"]').waitFor();
        assert.equal(await cell.inputValue(), "68");
      }
      const updated = await fire("image_replace", button(dock, "应用"));
      assert.equal(updated.history.undo.length, 2);
      assert.notEqual(updated.items[0].href, inserted.items[0].href);
      assert.equal(updated.items[0].id, inserted.items[0].id);
      assert.equal((await undo()).items[0].href, inserted.items[0].href);
      assert.equal((await undo()).items.length, 0);
      await dock.waitFor({ state: "hidden" });
      const box = await stacked.boundingBox();
      const response = p.waitForResponse((r) => r.url().endsWith("/ipc/image_insert"));
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(633, 428, { steps: 15 });
      await p.mouse.up();
      assert.equal((await (await response).json()).items.length, 1);
      await dock.waitFor();
      await button(dock, "取消").click();
      await dock.waitFor({ state: "hidden" });
      assert.equal((await undo()).items.length, 0);
      await choose("组件", "component");
      for (const name of [
        "时间线",
        "公式",
        "图表小组件",
        "地图",
        "插入二维码",
        "水印",
        "Mermaid绘图",
      ]) {
        console.log(name);
        await button(pane, name).click();
        await modal.waitFor();
        await p.keyboard.press("Escape");
        await modal.waitFor({ state: "hidden" });
      }
      const container = await fire("element_insert", button(pane, "容器").first());
      assert.equal(container.items[0].shape, "container");
      assert.equal((await undo()).items.length, 0);
      const blank = (await fire("image_insert", button(pane, "图片吸附框"))).items[0];
      await choose("图片", "image");
      const illustration = button(pane, "科技插图1");
      async function drop(cmd) {
        const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        await illustration.scrollIntoViewIfNeeded();
        const box = await illustration.boundingBox();
        const pt = await p.locator('[data-canvas="page"]').evaluate((el, item) => {
          const at = new DOMPoint(
            item.x + item.width / 2,
            item.y + item.height / 2,
          ).matrixTransform(el.getScreenCTM());
          return [at.x, at.y];
        }, blank);
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.down();
        await p.mouse.move(...pt, { steps: 15 });
        await p.mouse.up();
        const result = await response;
        assert(result.ok(), await result.text());
        return result.json();
      }
      const changed = await drop("image_replace");
      assert.equal(changed.items.length, 1);
      for (const field of ["id", "x", "y", "width", "height", "rotation"])
        assert.equal(changed.items[0][field], blank[field]);
      assert.notEqual(changed.items[0].href, blank.href);
      const normal = await drop("image_insert");
      assert.equal(normal.items.length, 2);
      assert.equal((await undo()).items.length, 1);
      assert.deepEqual((await undo()).items, [blank]);
      assert.equal((await undo()).items.length, 0);
      assert.deepEqual(errors, []);
      await p.close();
      console.log("八栏内容验证通过");
    },
    undefined,
    120000,
  );
} finally {
  await browser.close();
}
