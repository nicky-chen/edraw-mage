import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";
const root = mkdtempSync(join(tmpdir(), "em-tabs-"));
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(join(root, "test.db"), async (call, url) => {
    for (let i = 1; i <= 7; i++)
      await call("doc_new_from_template", { template: "order", title: "订单流程" + i, zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 595, height: 740 } });
    p.setDefaultTimeout(4500);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(() =>
      Object.defineProperty(navigator.clipboard, "writeText", {
        value: async (name) => {
          window.testName = name;
        },
      }),
    );
    await p.goto(url);
    const tab = (name) => p.getByRole("tab", { name, exact: true });
    const b = (name) => p.getByRole("button", { name, exact: true });
    const menu = p.getByRole("menu", { name: "文档标签" });
    const item = (name) => menu.getByRole("menuitem", { name, exact: true });
    const right = async (name) => {
      await tab(name).click({ button: "right" });
      await menu.waitFor();
    };
    const strip = p.locator("[data-doc-strip]");
    const last = "订单流程7";
    await tab(last).click();
    await b("向左滚动文档标签").waitFor();
    await p.waitForFunction(() => {
      const s = document.querySelector("[data-doc-strip]");
      return s.scrollLeft > 0 && s.scrollLeft + s.clientWidth >= s.scrollWidth - 1;
    });
    const box = await tab(last).boundingBox();
    assert(box.width >= 112);
    assert(box.x + box.width <= (await b("新建文档").boundingBox()).x);
    await b("向左滚动文档标签").click();
    await p.waitForFunction(() => {
      const s = document.querySelector("[data-doc-strip]");
      return s.scrollLeft + s.clientWidth < s.scrollWidth - 20;
    });
    await b("向右滚动文档标签").click();
    await right("订单流程6");
    assert.equal(await item("打开文件所在目录").getAttribute("aria-disabled"), "true");
    if (process.env.EM_SHOTS)
      await p.screenshot({ path: join(process.env.EM_SHOTS, "doc-menu.png") });
    await item("重命名").click();
    const edit = p.getByRole("textbox", { name: "重命名" });
    await edit.fill("采购流程");
    await edit.press("Enter");
    await tab("采购流程").waitFor();
    assert.equal(await tab(last).getAttribute("aria-selected"), "true");
    await right("采购流程");
    await item("拷贝文件名到剪贴板").click();
    await p.waitForFunction(() => window.testName === "采购流程");
    await right("采购流程");
    const download = p.waitForEvent("download");
    await item("另存为").click();
    assert.equal((await download).suggestedFilename(), "采购流程.emage");
    await right("采购流程");
    await item("创建副本").click();
    await tab("副本 - 采购流程").waitFor();
    await right("采购流程");
    await item("关闭右侧文件").click();
    await tab("副本 - 采购流程").waitFor({ state: "detached" });
    assert.equal(await strip.getByRole("tab").count(), 6);
    await right("订单流程5");
    await item("关闭左侧文件").click();
    await tab("订单流程4").waitFor({ state: "detached" });
    await b("向左滚动文档标签").waitFor({ state: "detached" });
    await right("订单流程5");
    await item("关闭其他文件").click();
    await tab("采购流程").waitFor({ state: "detached" });
    assert.equal(await tab("订单流程5").getAttribute("aria-selected"), "true");
    await right("订单流程5");
    await item("关闭所有文件").click();
    await tab("订单流程5").waitFor({ state: "detached" });
    assert.equal(await tab("首页").getAttribute("aria-selected"), "true");
    const docs = await call("doc_list");
    assert.equal(docs.length, 8);
    assert(docs.every((d) => !d.open));
    assert.deepEqual(errors, []);
    console.log("窄窗滚动、标签右键、后台改名、拷贝名称、另存为、副本、关闭各范围与回首页通过");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
