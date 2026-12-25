import { pickWorksheet } from "./workbook.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-table-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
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
    await useSvgFixture(call);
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
    await btn("编辑表格").click();
    assert.equal(await btn("B2").getAttribute("aria-pressed"), "true");
    await btn("B2").press("Shift+ArrowDown");
    assert.equal(
      (await command(() => btn("选中单元格").click(), "selection_set")).selection.ids.length,
      2,
    );
    await btn("编辑表格").click();
    for (const cell of ["B2", "B3"])
      assert.equal(await btn(cell).getAttribute("aria-pressed"), "true");
    await btn("B2").click();
    await command(() => btn("选中单元格").click(), "selection_set");
    await p.close();
    const styled = await call("element_style_set", {
      fill: { kind: "solid", color: "#ffaabb" },
      zoom: 1,
    });
    assert.equal(styled.items.filter((i) => i.fill === "#ffaabb").length, 1);
    const edited = await call("arrange", {
      zoom: 1,
      action: {
        kind: "table",
        group: styled.items[0].group_id,
        action: { kind: "distribute", start: 0, end: 1, column: true },
      },
    });
    assert(edited.items.every((i) => i.width === 100.5));
    assert.deepEqual((await call("undo", { zoom: 1 })).items, styled.items);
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
    await view
      .locator('[data-canvas="content"] [data-element-id="' + rotated.items[0].id + '"]')
      .click();
    const button = (name) => view.getByRole("button", { name, exact: true });
    await button("编辑表格").click();
    const pending = view.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
    await button("下方插入行").click();
    const grown = await (await pending).json();
    assert.equal(grown.items.length, 8);
    assert(grown.items.every((i) => i.rotation === 37));
    // 从右下向左上扩选，范围大小与按下顺序无关。不能删光一个方向。
    await button("B4").click();
    await button("A3").click({ modifiers: ["Shift"] });
    assert(await button("删除列").isDisabled());
    const heights = view.getByRole("textbox", { name: "行高" });
    const widths = view.getByRole("textbox", { name: "列宽" });
    assert.equal(await widths.inputValue(), "");
    await heights.fill("63");
    const sizing = view.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
    await heights.press("Enter");
    const sized = await (await sizing).json();
    assert.equal(sized.items.filter(i => i.height === 63).length, 4);
    assert.equal(await view.locator("[data-cell][aria-pressed=true]").count(), 4);
    if (process.env.EM_SHOTS)
      await view.screenshot({ path: join(process.env.EM_SHOTS, "table-resize.png") });
    const deleting = view.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
    await button("删除行").click();
    const smaller = await (await deleting).json();
    assert.equal(smaller.items.length, 4);
    assert(smaller.items.every((i) => i.rotation === 37 && i.table_cell.row < 2));
    await view.locator('[data-cell][aria-pressed="true"][aria-label="A2"]').waitFor();
    await view.close();
    assert.deepEqual((await call("undo", { zoom: 1 })).items, sized.items);
    assert.deepEqual((await call("undo", { zoom: 1 })).items, grown.items);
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
  let dragged;
  await withBridge(db, async (call, url) => {
    const original = await call("doc_restore", { zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.locator(`[data-doc-id="${original.doc.id}"]`).click();
    await p.locator(`[data-canvas=content] [data-element-id="${original.items[0].id}"]`).click();
    await p.getByRole("button", { name: "编辑表格", exact: true }).click();
    for (const [name, key] of [["行高", "height"], ["列宽", "width"]]) {
      const slider = p.getByRole("slider", { name, exact: true });
      await slider.scrollIntoViewIfNeeded();
      const box = await slider.boundingBox();
      const before = await call("scene_get", { zoom: 1 });
      const resized = p.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
      await p.mouse.move(box.x + box.width * 0.25, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(box.x + box.width * 0.55, box.y + box.height / 2, { steps: 6 });
      await p.mouse.up();
      const after = await (await resized).json();
      assert.equal(after.history.undo.length, before.history.undo.length + 1);
      assert(after.items[0][key] > before.items[0][key]);
      assert.deepEqual((await call("undo", { zoom: 1 })).items, before.items);
      dragged = (await call("redo", { zoom: 1 })).items;
      assert.deepEqual(dragged, after.items);
    }
    await p.close();
  });
  await withBridge(db, async (call) => {
    assert.deepEqual((await call("doc_restore", { zoom: 1 })).items, dragged);
    console.log("行高列宽滑杆鼠标拖动、一步撤销、重做与重开通过");
  });
  await withBridge(join(root, "files.db"), async (call, url) => {
    const name = "表格交换";
    const doc = await call("doc_new", { title: name });
    const initial = await call("table_insert", {
      rows: 2,
      cols: 2,
      header: true,
      x: doc.page.width / 2 - 100,
      y: doc.page.height / 2 - 44,
      width: 200,
      height: 88,
      zoom: 1,
    });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 760 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (err) => errors.push(err.message));
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name, exact: true }).click();
    await p
      .locator('[data-canvas="content"] [data-element-id="' + initial.items[0].id + '"]')
      .click();
    const btn = (name) => p.getByRole("button", { name, exact: true });
    const scene = () => call("scene_get", { zoom: 1 });
    const apply = async (name) => {
      const pending = p.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
      await btn(name).click();
      const result = await pending;
      assert(result.ok(), await result.text());
      return result.json();
    };
    const shot = async (name) => {
      if (process.env.EM_SHOTS)
        await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
    };
    await btn("编辑表格").click();
    await btn("B").click();
    assert.equal(await p.locator("[data-cell][aria-pressed=true]").count(), 2);
    await btn("整张表格").click();
    assert.equal(await p.locator("[data-cell][aria-pressed=true]").count(), 4);
    assert(await btn("删除行").isDisabled());
    assert(await btn("删除列").isDisabled());
    await btn("A1").click();
    const upload = p.getByRole("dialog").locator('input[type="file"]');
    const file = {
      name: "清单.csv",
      mimeType: "text/csv",
      buffer: Buffer.from('\uFEFF编码,数量\r\n"001,\t""甲""\n乙",12\r\n002,3\r\n'),
    };
    const before = await scene();
    await upload.setInputFiles(file);
    await p.getByText("写入 A1:B3", { exact: false }).waitFor();
    await shot("table-import");
    await btn("取消").click();
    assert.deepEqual((await scene()).history, before.history);
    assert.deepEqual((await scene()).items, before.items);
    await upload.setInputFiles(file);
    const written = await apply("确认导入");
    assert.equal(written.items.length, 6);
    assert.equal(
      written.items.find((i) => i.table_cell.row === 1 && i.table_cell.col === 0).raw_text,
      '001,\t"甲"\n乙',
    );
    await btn("B2").click();
    await p.keyboard.press("Shift+ArrowDown");
    assert.equal(await btn("B3").getAttribute("aria-pressed"), "true");
    const modal = p.getByRole("dialog", { name: "编辑表格" });
    assert((await modal.boundingBox()).width >= 680);
    assert(await modal.locator("textarea").evaluate((e) => e.clientHeight >= e.scrollHeight));
    await shot("table-range");
    const summary = await apply("插入汇总行");
    assert.equal(summary.items.length, 8);
    assert(summary.items.some((i) => i.raw_text === "15" && i.table_cell.row === 3));
    await btn("B2").click();
    await p.keyboard.press("Shift+ArrowDown");
    await p.getByLabel("导出范围").selectOption("range");
    const saved = [];
    for (const format of ["CSV", "XLSX"]) {
      const download = p.waitForEvent("download");
      await btn("导出 " + format).click();
      const path = join(root, "data." + format.toLowerCase());
      await (await download).saveAs(path);
      saved.push(path);
    }
    assert.deepEqual((await scene()).history, summary.history);
    for (const [i, path] of saved.entries()) {
      await btn(i === 0 ? "A1" : "A3").click();
      if (i === 1) await pickWorksheet(modal, upload, path);
      else await upload.setInputFiles(path);
      const updated = await apply("确认导入");
      for (const [j, value] of ["12", "3"].entries())
        assert(
          updated.items.some(
            (cell) =>
              cell.table_cell.row === i * 2 + j &&
              cell.table_cell.col === 0 &&
              cell.raw_text === value,
          ),
        );
    }
    const imported = await scene();
    await btn("整张表格").click();
    await modal.getByRole("button", { name: "样式", exact: true }).click();
    const edges = await apply("外侧框线");
    assert(edges.items.every((c) => c.stroke_outline));
    assert.equal(edges.items[0].table_cell.edges, 9);
    const padded = await apply("宽");
    assert(padded.items.every((c) => c.text_box.min_x === 4));
    const bands = await apply("水平交替");
    for (const cell of bands.items) assert.equal(!!cell.fill, cell.table_cell.row % 2 === 0);
    await btn("B3").click();
    const diagonal = await apply("斜下框线");
    const changed = diagonal.items.find((c) => c.table_cell.row === 2 && c.table_cell.col === 1);
    assert.equal(changed.table_cell.edges, 18);
    assert((await call("export_svg", {})).toString().includes(changed.stroke_outline));
    await shot("table-style");
    await p.keyboard.press("Escape");
    await p.getByRole("dialog").waitFor({ state: "hidden" });
    for (const expected of [bands, padded, edges, imported, null, summary, written, before]) {
      const undo = await call("undo", { zoom: 1 });
      if (expected) assert.deepEqual(undo.items, expected.items);
    }
    assert.deepEqual(errors, []);
    await p.close();
    console.log("表格选区重开、键盘扩选、文件预览、取消、汇总、CSV 和 XLSX 往返、逐步撤销通过");
  });
  const cellsDb = join(root, "clipboard.db");
  let source, pasted;
  await withBridge(cellsDb, async (call) => {
    await call("doc_new", { title: "局部剪贴" });
    const grid = await call("table_insert", {
      rows: 2, cols: 2, header: false, x: 70, y: 100, width: 240, height: 96, zoom: 1,
    });
    const id = grid.items[3].id;
    source = grid.items[3].group_id;
    await call("text_commit", { id, content: "001", zoom: 1 });
    await call("selection_set", { ids: [id], zoom: 1 });
    await call("clipboard", { action: "copy", zoom: 1 });
    // 旧版局部剪贴板仍带 B2 的原地址，使用整表导出中的最后一格复现。
    const all = JSON.parse(await call("clipboard_export", {}));
    assert.equal(all.length, 4);
    await call("selection_set", { ids: [id], nested: true, zoom: 1 });
    const cut = await call("clipboard", { action: "cut", zoom: 1 });
    assert.equal(cut.items[3].raw_text, "");
    const copied = await call("clipboard_import", { json: JSON.stringify(all.slice(-1)), zoom: 1 });
    assert.equal(copied.items.length, 5);
    pasted = copied.items[4].group_id;
    assert.notEqual(pasted, source);
  });
  await withBridge(cellsDb, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    assert.equal(scene.items[3].raw_text, "");
    assert.equal(scene.items[4].raw_text, "001");
    assert.equal(scene.items[4].table_cell.row, 0);
    assert.equal(scene.items[4].table_cell.col, 0);
    for (const group of [source, pasted]) {
      const item = scene.items.find((i) => i.group_id === group);
      await call("selection_set", { ids: [item.id], zoom: 1 });
      const grown = await call("arrange", {
        action: { kind: "table", group, action: { kind: "insert", column: false, index: 1 } },
        zoom: 1,
      });
      assert.equal(grown.items.filter((i) => i.group_id === group).length, group === source ? 6 : 2);
    }
    console.log("局部剪切、旧版 B2 剪贴板导入、重启后原表和副本继续插行通过");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
