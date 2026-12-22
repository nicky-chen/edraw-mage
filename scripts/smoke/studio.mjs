import assert from "node:assert/strict";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(":memory:", async (call, url) => {
    await useSvgFixture(call);
    const doc = await call("doc_new_from_template", { template: "mind_tree", zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 595, height: 740 } });
    p.setDefaultTimeout(7000);
    const button = (name) => p.getByRole("button", { name, exact: true });
    const scene = () => call("scene_get", { zoom: 1 });
    const shot = async (name) => {
      if (process.env.EM_SHOTS)
        await p.screenshot({
          animations: "disabled",
          path: join(process.env.EM_SHOTS, name + ".png"),
        });
    };
    const settle = () =>
      p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
          ),
      );
    const key = (k) => p.keyboard.press(k);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    const card = p.locator("button[data-template]").first();
    await card.hover();
    assert(await p.locator("main").evaluate((m) => m.scrollWidth <= m.clientWidth + 1));
    await p.locator("button[data-star]").first().click();
    await p.locator("[data-preview]").first().click();
    await button("放大预览").click();
    await p.locator(".template-magnified").waitFor();
    await button("对比模板").click();
    await button("结束对比").waitFor();
    await shot("compare");
    await key("Escape");
    await button("收藏模板").click();
    assert.equal(await p.locator("button[data-template]").count(), 1);
    assert.equal((await scene()).doc.id, doc.doc.id);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    await p.locator("g[data-element-id]").first().waitFor();
    const field = p.locator("[data-command-search]");
    const canvas = p.locator("[data-canvas-viewport]");
    const list = p.locator(".command-list");
    const open = () => key(process.platform === "darwin" ? "Meta+k" : "Control+k");
    await button("大纲").click();
    await p.getByRole("treeitem", { name: "账号体系", exact: true }).click();
    await button("重排分支").waitFor();
    const more = p.locator(".topic-disclosure");
    await more.click();
    assert.equal(await more.getAttribute("aria-expanded"), "true");
    await more.click();
    await settle();
    await shot("mind");
    for (const control of [field, button("放大到选区"), button("缩放"), more]) {
      const b = await control.boundingBox();
      assert(b && b.x >= 0 && b.x + b.width <= 596 && b.width > 15, JSON.stringify(b));
    }
    const original = await scene();
    const element = p.locator('g[data-element-id="' + original.selection.ids[0] + '"]').first();
    const initial = await element.boundingBox();
    await key("Shift+2");
    await button("返回原视角").waitFor();
    await settle();
    assert((await element.boundingBox()).width > initial.width);
    await shot("zoom");
    await button("返回原视角").click();
    await settle();
    assert.deepEqual(await element.boundingBox(), initial);
    await key("Shift+1");
    await button("返回原视角").waitFor();
    await button("返回原视角").click();
    await open();
    await list.waitFor();
    const active = () => field.getAttribute("aria-activedescendant");
    const first = await active();
    assert(first);
    await key("ArrowDown");
    assert.notEqual(await active(), first);
    await shot("commands");
    await key("Escape");
    assert(await canvas.evaluate((n) => n === document.activeElement));
    await field.click();
    await list.waitFor();
    await field.fill("K8s");
    await list.getByText(/在图库/).waitFor();
    await key("Enter");
    const search = p.getByRole("searchbox", { name: "搜索符号" });
    await p.locator('button[data-symbol-id="container_cluster"]').first().waitFor();
    assert(await search.evaluate((n) => n === document.activeElement && n.value === "K8s"));
    await shot("symbols");
    await p.setViewportSize({ width: 1454, height: 902 });
    await canvas.focus();
    const flow = async () => {
      await open();
      await field.fill("流向动效");
      const result = list.getByRole("option").filter({ hasText: "流向动效" }).first();
      const status = await result.locator("[aria-label^=已]").getAttribute("aria-label");
      await key("Enter");
      await list.waitFor({ state: "hidden" });
      return status;
    };
    assert.notEqual(await flow(), await flow());
    await key("Shift+2");
    await settle();
    const rect = await element.boundingBox();
    const x = rect.x + rect.width / 2,
      y = rect.y + rect.height / 2;
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + 70, y + 40, { steps: 8 });
    const readout = p.locator('[data-canvas="gesture-readout"]');
    await readout.waitFor();
    assert.match(await readout.innerText(), /X.*Y/);
    await shot("drag");
    await key("Escape");
    await p.mouse.up();
    await readout.waitFor({ state: "detached" });
    const restored = await scene();
    assert.deepEqual(restored.items, original.items);
    assert.deepEqual(restored.history, original.history);
    const pos = await element.boundingBox();
    await p.keyboard.down("Shift");
    await p.mouse.wheel(0, -65);
    await p.keyboard.up("Shift");
    await settle();
    const moved = await element.boundingBox();
    assert.equal(moved.y, pos.y);
    assert.notEqual(moved.x, pos.x);
    assert.deepEqual(errors, []);
    await p.close();
    console.log("收藏、对比、视角、命令、跨库检索、流向和拖动取消通过");
  });
} finally {
  await browser.close();
}
