// 独立空文档逐套检查封面、可用图案、插入字节和撤销，避免触碰用户文档。
import assert from "node:assert/strict";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(":memory:", async (call, url) => {
    if (process.env.EM_GPU === "1")
      await call("view_preferences", {
        edits: [["editor.view", JSON.stringify({ nativeCanvas: true })]],
      });
    else await useSvgFixture(call);
    const doc = await call("doc_new", { title: "Sticker packs" });
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1280, height: 770 } });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(8000);
    const fire = async (cmd, button) => {
      const response = page.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await button.click();
      const result = await response;
      assert(result.ok(), cmd);
      return result.json();
    };
    await page.goto(url);
    await page.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const rail = page.getByRole("navigation", { name: "左侧工具栏" });
    await rail.getByRole("button", { name: "贴纸", exact: true }).click();
    const shelf = page.locator('aside[data-pane="sticker"]');
    const covers = shelf.locator("[data-sticker-pack]");
    const undo = page.getByRole("button", { name: "撤销", exact: true }).first();
    const seen = new Set();
    await covers.first().waitFor();
    const origin = await shelf.boundingBox();
    const first = await covers.first().boundingBox();
    assert.deepEqual([first.x - origin.x, first.y - origin.y], [16, 141]);
    const keys = await covers.evaluateAll((nodes) => nodes.map((n) => n.dataset.stickerPack));
    assert.equal(keys.length, 10);
    for (const key of keys) {
      const cover = shelf.locator('[data-sticker-pack="' + key + '"]');
      await cover.scrollIntoViewIfNeeded();
      const offset = await cover.evaluate((node) => node.getBoundingClientRect().top);
      const urls = await cover.locator("img").evaluateAll((images) => images.map((i) => i.src));
      await cover.click();
      const back = shelf.locator("[data-pack-back]");
      await back.waitFor();
      const tiles = shelf.locator('button[draggable="true"]');
      const tile = await tiles.first().boundingBox();
      assert.deepEqual([tile.x, tile.y, tile.width, tile.height], [first.x, first.y, 40, 40]);
      const all = await tiles.locator("img").evaluateAll(async (images) => {
        await Promise.all(images.map((i) => i.decode()));
        return images.map((i) => i.src);
      });
      assert.deepEqual(all.slice(0, 9), urls);
      if (process.env.EM_SHOTS)
        await shelf.screenshot({ path: join(process.env.EM_SHOTS, key + ".png") });
      if (key === "faces") {
        await tiles.last().scrollIntoViewIfNeeded();
        await tiles.first().scrollIntoViewIfNeeded();
      }
      for (const [index, src] of all.entries()) {
        assert(!seen.has(src), key);
        seen.add(src);
        const inserted = await fire("image_insert", tiles.nth(index));
        assert.equal(inserted.items.length, 1);
        const [image] = inserted.items;
        assert.equal(image.width, 72);
        assert.equal(image.height, 72);
        assert.equal((await call("asset_get", { id: image.href.slice(6) })).data_url, src);
        assert.equal((await fire("undo", undo)).items.length, 0);
      }
      await back.click();
      await cover.waitFor();
      const returned = await cover.evaluate((node) => node.getBoundingClientRect().top);
      assert(Math.abs(returned - offset) < 2, key + " " + offset + " -> " + returned);
      console.log(key, all.length);
    }
    assert.equal(seen.size, 105);
    await rail.getByRole("button", { name: "符号", exact: true }).click();
    const symbols = page.locator('aside[data-pane="symbols"]');
    await symbols.getByRole("searchbox").fill("熊猫");
    const panda = symbols.getByRole("button", { name: "贴纸 · 熊猫头像", exact: true });
    await panda.waitFor();
    assert(seen.has(await panda.locator("img").getAttribute("src")));
    assert.deepEqual(errors, []);
    console.log("Sticker assets OK", seen.size);
  });
} finally {
  await browser.close();
}
