import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";
const root = mkdtempSync(join(tmpdir(), "em-find-"));
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(join(root, "find.db"), async (call, url) => {
    await call("doc_new_from_template", { template: "order", title: "范围测试", zoom: 1 });
    await call("page", { action: { kind: "duplicate", index: 0 }, zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 975, height: 720 } });
    p.setDefaultTimeout(4500);
    await p.goto(url);
    await p.getByRole("tab", { name: "范围测试", exact: true }).click();
    await p.getByRole("tab", { name: "高级", exact: true }).click();
    await p.getByRole("button", { name: "查找和替换", exact: true }).click();
    const dialog = p.getByRole("dialog", { name: "查找和替换" });
    await dialog.getByRole("searchbox").fill("提交订单");
    await dialog.getByText("第 1 / 2 个").waitFor();
    await dialog.getByLabel("所有页面").uncheck();
    await dialog.getByText("第 1 / 1 个").waitFor();
    const input = dialog.getByLabel("替换为");
    await input.fill("提交采购单");
    await input.press("Enter");
    await dialog.getByText("替换完成，没有剩余的匹配").waitFor();
    const find = (query) => call("text_find", { query, case_sensitive: false, whole_word: false });
    assert.deepEqual(
      (await find("提交订单")).map((h) => h.page_index),
      [0],
    );
    assert.deepEqual(
      (await find("提交采购单")).map((h) => h.page_index),
      [1],
    );
    await dialog.getByRole("button", { name: "关闭" }).click();
    const undone = p.waitForResponse((r) => r.url().endsWith("/undo"));
    await p.getByRole("button", { name: "撤销", exact: true }).click();
    await undone;
    assert.equal((await find("提交订单")).length, 2);
    await p.getByRole("button", { name: "查找和替换", exact: true }).click();
    await dialog.getByText("第 1 / 1 个").waitFor();
    console.log("跨页查找、限本页回车替换、撤销及重开重查通过");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
