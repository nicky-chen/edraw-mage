import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-table-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(db, async (call, url) => {
    const name = "表格回归";
    const doc = await call("doc_new", { title: name });
    const x = doc.page.width / 2 - 100,
      y = doc.page.height / 2 - 44;
    const inserted = await call("table_insert", {
      rows: 2,
      cols: 2,
      header: true,
      x,
      y,
      width: 200,
      height: 88,
      zoom: 1,
    });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name, exact: true }).click();
    const item = p.locator(
      '[data-canvas="content"] [data-element-id="' + inserted.items[0].id + '"]',
    );
    await item.click();
    const btn = (name) => p.getByRole("button", { name, exact: true });
    await btn("编辑表格").click();
    const dialog = p.getByRole("dialog", { name: "编辑表格" });
    const scene = () => call("scene_get", { zoom: 1 });
    const command = async (click, cmd = "arrange") => {
      const wait = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await click();
      const response = await wait;
      assert(response.ok(), await response.text());
      await response.finished();
      return scene();
    };
    const op = (name) => command(() => btn(name).click());
    await dialog.locator("textarea").fill("名称\t数量\r\n钢笔\t12\r\n纸\t3\r\n");
    assert.equal((await op("分列粘贴")).items.length, 6);
    await btn("A1").click();
    await btn("B1").click({ modifiers: ["Shift"] });
    const merged = await op("合并单元格");
    assert.equal(merged.items.length, 5);
    assert.equal(merged.items[0].raw_text, "名称\n数量");
    assert.equal(merged.items[0].width, 200);
    assert.equal((await op("拆分单元格")).items.length, 6);
    assert.equal((await op("右侧插入列")).items.length, 9);
    await btn("B1").click();
    assert.equal((await op("删除列")).items.length, 6);
    assert.equal((await op("下方插入行")).items.length, 8);
    await btn("A2").click();
    assert.equal((await op("删除行")).items.length, 6);
    await btn("A1").click();
    const width = dialog.getByRole("slider", { name: "列宽" });
    const resized = await command(() => width.press("ArrowRight"));
    assert.equal(resized.items[0].width, 101);
    await btn("B2").click();
    const single = await command(() => btn("选中单元格").click(), "selection_set");
    assert.equal(single.selection.ids.length, 1);
    assert.equal(single.items.find((i) => i.id === single.selection.ids[0]).raw_text, "12");
    await p.close();
    const styled = await call("element_style_set", {
      fill: { kind: "solid", color: "#ffaabb" },
      zoom: 1,
    });
    assert.equal(styled.items.filter((i) => i.fill === "#ffaabb").length, 1);
    await call("undo", { zoom: 1 });
    assert.equal((await call("undo", { zoom: 1 })).items[0].width, 100);
    await call("redo", { zoom: 1 });
    await call("selection_set", { ids: inserted.items.map((i) => i.id).slice(0, 1), zoom: 1 });
    const rotated = await call("arrange", { action: { kind: "rotate", degrees: 37 }, zoom: 1 });
    assert(rotated.items.every((i) => i.rotation === 37));
    const view = await browser.newPage({ locale: "zh-CN", viewport: { width: 1320, height: 900 } });
    view.setDefaultTimeout(5000);
    await view.goto(url);
    await view.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    await view.locator('[data-canvas="content"] [data-element-id="' + rotated.items[0].id + '"]').click();
    const button = (name) => view.getByRole("button", { name, exact: true });
    await button("编辑表格").click();
    const pending = view.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
    await button("下方插入行").click();
    const grown = await (await pending).json();
    assert.equal(grown.items.length, 8);
    assert(grown.items.every((i) => i.rotation === 37));
    await view.close();
    const undo = await call("undo", { zoom: 1 });
    assert.deepEqual(undo.items, rotated.items);
    assert.deepEqual(errors, []);
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", { zoom: 1 });
    assert.equal(restored.items.length, 6);
    assert(restored.items.every((i) => i.rotation === 37));
    assert.equal(restored.items[0].table_cell.widths[0], 101);
    assert(restored.items.some((i) => i.raw_text === "钢笔"));
    const svg = await call("export_svg", {});
    assert(svg.toString().includes("钢笔"));
    console.log("旋转表格、跨格、增删、分列、尺寸、单格样式、历史、重启与导出通过");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
