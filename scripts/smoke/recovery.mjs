import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-recovery-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const list = async (call) => (await call("project", { kind: "recovery_list" })).docs;
try {
  await withBridge(db, async (call, url) => {
    for (const title of ["订单甲", "订单乙", "流程丙"])
      await call("doc_new_from_template", { template: "order", title, zoom: 1 });
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 595, height: 740 } });
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await page.getByRole("tab", { name: "流程丙", exact: true }).click();
    const show = async () => {
      await page.getByRole("tab", { name: "高级", exact: true }).click();
      await page.getByRole("button", { name: "文件恢复", exact: true }).click();
    };
    await show();
    const d = page.getByRole("dialog", { name: "文件恢复" });
    const search = d.getByRole("searchbox");
    const selectAll = d.getByRole("checkbox", { name: "全选搜索结果" });
    const remove = d.getByRole("button", { name: "移出列表", exact: true });
    await d.getByLabel("选择「流程丙」").check();
    await search.fill("订单");
    await d.getByText("已选 0 项").waitFor();
    await selectAll.check();
    await d.getByText("已选 2 项").waitFor();
    await d.getByLabel("选择「订单乙」").uncheck();
    assert(await selectAll.evaluate((el) => el.indeterminate));
    await selectAll.check();
    await remove.click();
    const confirm = d.getByRole("alertdialog");
    await confirm.waitFor();
    await page.keyboard.press("Escape");
    await confirm.waitFor({ state: "hidden" });
    assert.equal((await list(call)).length, 3);
    await d.getByRole("button", { name: "打开选中项" }).click();
    await d.waitFor({ state: "hidden" });
    const after = await call("doc_list");
    assert.deepEqual(
      after.map((d) => d.title),
      ["订单甲", "订单乙", "流程丙", "已恢复 - 订单甲", "已恢复 - 订单乙"],
    );
    assert.equal((await call("scene_get", { zoom: 1 })).doc.id, after[4].id);
    await show();
    await search.fill("已恢复");
    await selectAll.check();
    await remove.click();
    await confirm.waitFor();
    if (process.env.EM_SHOTS)
      await page.screenshot({ path: join(process.env.EM_SHOTS, "recover-narrow.png") });
    await confirm.getByRole("button", { name: "移出列表" }).click();
    await d.getByRole("status").filter({ hasText: "已恢复" }).waitFor();
    await search.fill("");
    await d.getByLabel("移出「流程丙」").click();
    await confirm.getByText(/流程丙/).waitFor();
    await confirm.getByRole("button", { name: "移出列表" }).click();
    await d.getByLabel("选择「流程丙」").waitFor({ state: "hidden" });
    assert.deepEqual(
      (await list(call)).map((r) => r.title),
      ["订单甲", "订单乙"],
    );
    assert.deepEqual(await call("doc_list"), after);
    await page.close();
  });
  await withBridge(db, async (call) => {
    assert.equal((await list(call)).length, 2);
    assert.equal((await call("doc_list")).length, 5);
    await call("doc_restore", { zoom: 1 });
    await call("page", { action: { kind: "duplicate", index: 0 }, zoom: 1 });
    assert.deepEqual(
      (await list(call)).map((d) => d.title),
      ["订单甲", "订单乙", "已恢复 - 订单乙"],
    );
  });
  console.log("恢复列表筛选、半选、批量打开、单项和批量移除、取消、重启和修改重新出现通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
