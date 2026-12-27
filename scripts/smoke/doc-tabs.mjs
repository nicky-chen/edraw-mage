import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";
const root = mkdtempSync(join(tmpdir(), "em-tabs-"));
const browser = await launchSmokeBrowser();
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
  // B 已被引擎打开，但场景仍在传输。快速点回 A 或切到 C 时不能用迟到的 B 覆盖当前画布。
  await withBridge(":memory:", async (call, url) => {
    const ids = {};
    for (const title of ["甲", "乙", "丙"]) {
      const created = await call("doc_new", { title });
      ids[title] = created.doc.id;
      await call("page", { action: { kind: "rename", index: 0, name: "页面" + title }, zoom: 1 });
    }
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1200, height: 800 } });
    p.setDefaultTimeout(6000);
    await p.goto(url);
    const tab = (title) => p.locator('[data-doc-id="' + ids[title] + '"]');
    const page = p.locator('[data-page-tab="0"]');
    await tab("甲").click();
    await page.waitFor();
    // 从甲改选丙、点回当前标签、最后一次打开失败而停留在已打开的乙。
    for (const [from, dest, expected] of [["甲", "丙", "丙"], ["丙", "丙", "丙"], ["丙", "甲", "乙"]]) {
      assert.equal(await tab(from).getAttribute("aria-selected"), "true");
      let release, loaded;
      const paused = new Promise((resolve) => { release = resolve; });
      const ready = new Promise((resolve) => { loaded = resolve; });
      await p.route("**/ipc/doc_open", async (route) => {
        const response = await route.fetch();
        loaded();
        await paused;
        await route.fulfill({ response });
      }, { times: 1 });
      const late = p.waitForResponse((r) =>
        r.url().endsWith("/ipc/doc_open") && r.request().postDataJSON().req.id === ids["乙"]);
      await tab("乙").click();
      await ready;
      if (expected !== dest) {
        await p.route("**/ipc/doc_open", (route) => route.fulfill({
          status: 400,
          json: { code: "not_found", message: "无法读取目标文档" },
        }), { times: 1 });
      }
      const latest = p.waitForResponse((r) =>
        r.url().endsWith("/ipc/doc_open") && r.request().postDataJSON().req.id === ids[dest]);
      await tab(dest).click();
      release();
      assert((await late).ok());
      assert.equal((await latest).ok(), expected === dest);
      await p.getByRole("tab", { name: "页面" + expected, exact: true }).waitFor();
      assert.equal(await tab(expected).getAttribute("aria-selected"), "true");
      assert.equal(await page.getAttribute("aria-label"), "页面" + expected);
      assert.equal((await call("scene_get", { zoom: 1 })).doc.id, ids[expected]);
    }
    await p.close();
  });
  const orderDb = join(root, "order.db");
  const order = [];
  const openTabs = async (url, ids) => {
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 700 } });
    p.setDefaultTimeout(6500);
    await p.goto(url);
    const tabs = p.locator("[data-doc-strip] [data-doc-id]");
    await tabs.nth(ids.length - 1).waitFor();
    assert.deepEqual(await tabs.evaluateAll((nodes) => nodes.map((n) => n.dataset.docId)), ids);
    return { p, tabs };
  };
  await withBridge(orderDb, async (call, url) => {
    for (const title of ["A", "B", "C"]) {
      const scene = await call("doc_new_from_template", { template: "order", title, zoom: 1 });
      order.push(scene.doc.id);
    }
    const { p, tabs } = await openTabs(url, order);
    order.unshift(order.pop());
    const saved = p.waitForResponse((r) => r.url().endsWith("/ipc/view_preferences") &&
      r.request().postDataJSON().req.edits.some(([key, value]) =>
        key === "editor.tabOrder" && value === JSON.stringify(order)));
    await tabs.nth(2).dragTo(tabs.first());
    assert((await saved).ok());
    await p.close();
  });
  await withBridge(orderDb, async (call, url) => {
    const prefs = new Map(await call("view_preferences", { edits: [] }));
    assert.deepEqual(JSON.parse(prefs.get("editor.tabOrder")), order);
    await (await openTabs(url, order)).p.close();
    await call("doc_close", { id: order[1], zoom: 1 });
    await (await openTabs(url, [order[0], order[2]])).p.close();
    await call("doc_open", { id: order[1], zoom: 1 });
    await (await openTabs(url, order)).p.close();
    const { p, tabs } = await openTabs(url, order);
    const activate = async (index) => {
      await tabs.nth(index).click();
      await p.locator('[data-doc-strip] [aria-selected="true"][data-doc-id="' + order[index] + '"]').waitFor();
      await p.locator("[data-canvas-viewport]").waitFor();
    };
    // 视觉次序是 C A B。关闭首项 C 应切到 A，按打开次序计算会错误切到 B。
    await activate(1);
    const zoom = p.waitForRequest((r) => r.url().endsWith("/ipc/scene_get") ||
      (r.url().endsWith("/ipc/scene_interaction") && r.postDataJSON().req.action.kind === "zoom"));
    await p.getByRole("button", { name: "放大", exact: true }).click();
    const req = (await zoom).postDataJSON().req;
    const expectedZoom = req.zoom ?? req.action.request.zoom;
    await activate(0);
    const closing = p.waitForResponse((r) => r.url().endsWith("/ipc/doc_close"));
    await tabs.first().getByRole("button").click();
    const response = await closing;
    const next = (await response.json()).scene;
    assert.equal(next.doc.title, "A");
    assert.equal(response.request().postDataJSON().req.zoom, expectedZoom);
    await p.locator('[data-doc-strip] [aria-selected="true"][data-doc-id="' + order[1] + '"]').waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).doc.id, order[1]);
    assert.equal(await tabs.count(), 2);
    await p.close();
    console.log("拖动排序、同库重启、关闭与重开顺序、相邻标签及其缩放通过");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
