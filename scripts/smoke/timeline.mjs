import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-timeline-"));
const db = join(dir, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
page.setDefaultTimeout(5500);
const btn = (name) => page.getByRole("button", { name, exact: true }).first();
const edit = () => btn("编辑时间线").click();
const modal = page.getByRole("dialog", { name: "编辑时间线" });
const field = (name) => modal.getByLabel(name, { exact: true });
const after = async (cmd, action) => {
  const r = page.waitForResponse((res) => res.url().endsWith("/ipc/" + cmd));
  await action();
  return (await r).json();
};
try {
  let series, doc;
  await withBridge(db, async (call, url) => {
    await page.goto(url);
    await btn("新建").click();
    await page.getByRole("tab", { name: "插入", exact: true }).click();
    await btn("时间线").click();
    const picker = page.getByRole("dialog", { name: "插入时间线" });
    await picker.getByRole("radio").first().waitFor();
    const count = picker.getByLabel("节点数");
    assert.equal(await count.inputValue(), "5");
    await picker.getByRole("radio").last().check();
    assert.equal(await count.inputValue(), "3");
    await picker.getByRole("radio").first().check();
    await count.fill("65");
    assert(await picker.getByRole("button", { name: "确定" }).isDisabled());
    await count.fill("8");
    const first = await after("template_insert", () =>
      picker.getByRole("button", { name: "确定" }).click(),
    );
    doc = first.doc.id;
    const before = first.selection.timeline;
    series = before.series;
    assert.equal(before.rows.length, 8);
    await edit();
    await field("起始日期").fill("2028-01-31");
    await btn("填充日期").click();
    assert.equal(await field("日期 2").inputValue(), "2028-02-29");
    await field("事件 1").fill("取消测试");
    await btn("下移事件 1").click();
    assert.equal(await field("事件 2").inputValue(), "取消测试");
    assert.equal(await field("日期 1").inputValue(), "2028-02-29");
    const draft = modal.getByRole("region", { name: "时间线预览" });
    await draft.locator("svg").getByText("取消测试", { exact: true }).waitFor();
    assert(await field("事件 2").evaluate((input) => input === document.activeElement));
    await draft.locator('[data-timeline-field="event"]').nth(3).click();
    assert(await field("事件 4").evaluate((input) => input === document.activeElement));
    await draft.locator('[data-timeline-field="date"]').nth(2).click();
    assert(await field("日期 3").evaluate((input) => input === document.activeElement));
    await btn("查看原尺寸").click();
    await btn("显示全图").click();
    const unchanged = await call("scene_get", { zoom: 1 });
    assert.deepEqual(unchanged.items, first.items);
    assert.deepEqual(unchanged.history, first.history);
    await btn("取消").click();
    await edit();
    assert.equal(await field("事件 1").inputValue(), before.rows[0].event);
    await field("起始日期").fill("2028-01-31");
    await btn("填充日期").click();
    await field("事件 1").evaluate((input) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "启动会\t目标\n筛选\t评估");
      input.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }),
      );
    });
    assert.equal(await field("备注 2").inputValue(), "评估");
    await btn("上移事件 8").click();
    assert.equal(await field("日期 7").inputValue(), "2028-08-31");
    await draft.locator("svg").getByText("启动会", { exact: true }).waitFor();
    if (process.env.EM_SHOTS)
      await page.screenshot({ path: join(process.env.EM_SHOTS, "timeline-data.png") });
    const changed = await after("arrange", () =>
      modal.getByRole("button", { name: "确定" }).click(),
    );
    assert.deepEqual(
      changed.items.map((i) => i.id),
      first.items.map((i) => i.id),
    );
    assert.equal(changed.history.undo.length, first.history.undo.length + 1);
    assert.equal(changed.selection.timeline.rows[1].event, "筛选");
    const feb = changed.items.find((i) => i.raw_text === "2028-02-29");
    assert.ok(feb);
    await modal.waitFor({ state: "hidden" });
    if (process.env.EM_SHOTS)
      await page.screenshot({ path: join(process.env.EM_SHOTS, "timeline-result.png") });
    const undo = await after("undo", () => btn("撤销").click());
    assert.ok(undo.items.some((i) => i.raw_text === before.rows[0].event));
    const redo = await after("redo", () => btn("重做").click());
    assert.ok(redo.items.some((i) => i.raw_text === "筛选"));
  });
  await withBridge(db, async (call) => {
    await call("doc_open", { id: doc, zoom: 1 });
    const current = await call("selection_all", { zoom: 1 });
    assert.equal(current.selection.timeline.series, series);
    assert.equal(current.selection.timeline.rows.length, 8);
    assert.equal(current.selection.timeline.rows[6].date, "2028-08-31");
    assert.equal(current.selection.timeline.rows[1].date, "2028-02-29");
    console.log("时间线填充、粘贴、取消、撤销重做、重开通过");
  });
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
