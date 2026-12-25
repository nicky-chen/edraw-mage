// 同一文档从空白页到实际下载。全程通过界面修改，不用预填模板。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(":memory:", async (call, url) => {
    if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (err) => errors.push(err.message));
    const button = (name) => p.getByRole("button", { name, exact: true }).first();
    const scene = () => call("scene_get", { zoom: 1 });
    const fire = async (cmd, act) => {
      const [res] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd), { timeout: 12000 }),
        act(),
      ]);
      assert(res.ok(), await res.text());
      return scene();
    };
    await p.goto(url);
    await button("新建").click();
    const paper = p.locator("[data-canvas=page]");
    await paper.waitFor();
    const initial = await scene();
    assert.equal(initial.items.length, 0);
    const tile = p.locator('aside [data-symbol-id="rectangle"]').first();
    await tile.scrollIntoViewIfNeeded();
    const center = async (node) => {
      await node.waitFor();
      const box = await node.boundingBox();
      return [box.x + box.width / 2, box.y + box.height / 2];
    };
    const [x, y] = await center(paper);
    const drag = async (node, to) => {
      await p.mouse.move(...(await center(node)));
      await p.mouse.down();
      await p.mouse.move(...to, { steps: 16 });
      await p.mouse.move(...to);
      await p.mouse.up();
    };
    const left = await fire("element_insert", () => drag(tile, [x - 145, y]));
    const right = await fire("element_insert", () => drag(tile, [x + 145, y]));
    const node = left.items[0];
    const pos = (item) =>
      paper.evaluate((el, i) => {
        const point = new DOMPoint(i.x + i.width / 2, i.y + i.height / 2).matrixTransform(
          el.getScreenCTM(),
        );
        return [point.x, point.y];
      }, item);
    const start = await pos(node);
    await p.locator("[data-canvas=library-drop]").waitFor({ state: "detached" });
    await p.mouse.click(x, y + 120);
    await p.mouse.move(...start, { steps: 6 });
    const glue = p.locator(`[data-for="${node.id}"][data-glue="1"]`);
    await glue.waitFor();
    const linked = await fire("gesture_end", async () => drag(glue, await pos(right.items[1])));
    assert.equal(linked.items.length, 3);
    assert.equal(linked.items[2].kind, "connector");
    await p.mouse.dblclick(...start);
    const editor = p.locator('[data-canvas-viewport] [contenteditable="true"]');
    await editor.waitFor();
    await p.keyboard.insertText("Order 314");
    const typed = await fire("text_commit", () => p.keyboard.press("Escape"));
    assert.equal(typed.items[0].raw_text, "Order 314");
    assert.deepEqual((await fire("undo", () => button("撤销").click())).items, linked.items);
    assert.deepEqual((await fire("redo", () => button("重做").click())).items, typed.items);
    const download = p.waitForEvent("download");
    await button("导出").click();
    await p.getByRole("menuitem", { name: "导出为PDF" }).click();
    const pdf = readFileSync(await (await download).path());
    assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
    const raster = spawnSync("pdftoppm", ["-singlefile", "-gray", "-r", "72", "-"], {
      input: pdf,
      maxBuffer: 16000000,
    });
    assert.equal(raster.status, 0);
    const [, header, width] = raster.stdout
      .toString("ascii", 0, 48)
      .match(/^(P5\s+(\d+)\s+\d+\s+255\s)/);
    const ink = (x, y) =>
      raster.stdout[header.length + Math.floor(y) * Number(width) + Math.floor(x)] < 190;
    let dark = 0;
    for (let iy = node.y + 3; iy < node.y + node.height - 3; iy++)
      for (let ix = node.x + 3; ix < node.x + node.width - 3; ix++) if (ink(ix, iy)) dark++;
    assert(dark > 20, "导出页缺文字");
    const last = await scene();
    assert.equal(last.doc.id, initial.doc.id);
    assert.deepEqual(last.history, typed.history);
    assert.deepEqual(last.items, typed.items);
    await p.mouse.click(...start);
    await p.getByRole("tab", { name: "插入", exact: true }).click();
    await button("竖排文本更多选项").click();
    const vertical = await fire("text_style_set", () =>
      p.getByRole("menuitem", { name: "切换横排与竖排" }).click(),
    );
    const shape = vertical.items.find((item) => item.id === node.id);
    assert.equal(shape.kind, "shape");
    assert.equal(shape.raw_text, "Order 314");
    assert.equal(shape.text_style.writing_mode, "vertical_rl");
    assert.deepEqual((await fire("undo", () => button("撤销").click())).items, typed.items);
    assert.deepEqual(errors, []);
    console.log("空白页拖图、连线、文字、撤销重做、下载、独立解码和形状文字竖排通过");
  });
} finally {
  await browser.close();
}
