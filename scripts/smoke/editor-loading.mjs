import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(":memory:", async (call, url) => {
    await useSvgFixture(call);
    const { doc } = await call("doc_new_from_template", { template: "order", zoom: 1 });
    for (const failures of [0, 1, 2]) {
      const p = await browser.newPage({ locale: "zh-CN" });
      p.setDefaultTimeout(5000);
      const home = p.getByRole("tab", { name: "首页", exact: true });
      const order = p.locator('[data-doc-id="' + doc.id + '"]');
      const start = p.locator('[data-view="start"]');
      const editor = p.locator("[data-ribbon-tab=home]");
      let release;
      const hold = new Promise(resolve => { release = resolve; });
      let count = 0;
      let toolReads = 0;
      let deliver;
      const ready = new Promise((resolve) => { deliver = resolve; });
      const tools = [];
      p.on("request", (r) => {
        if (/\/assets\/(?:\w+Dialog|EChartForm|ThemeStudio|TimelineEditor)-/.test(r.url())) tools.push(r.url());
      });
      await p.route(/\/assets\/MapDialog-[^/]+\.js(?:\?retry=\d+)?$/, async route => {
        if (++toolReads <= failures) return route.abort();
        await ready;
        await route.continue();
      });
      await p.route(/\/assets\/EditorView-[^/]+\.js(?:\?retry=\d+)?$/, async route => {
        count++;
        if (count <= failures) return route.abort();
        await hold;
        await route.continue();
      });
      await p.goto(url);
      await start.waitFor();
      await order.waitFor();
      assert.equal(count, 0);
      await order.click();
      if (failures === 2) {
        await p.getByRole("alert").filter({ hasText: "编辑器加载失败" }).waitFor();
        release();
        await p.getByRole("button", { name: "重试", exact: true }).click();
      } else if (failures === 1) {
        release();
      } else {
        await p.getByRole("status").filter({ hasText: "正在打开编辑器" }).waitFor();
        await home.click();
        await start.waitFor();
        const finished = p.waitForResponse(r => r.url().includes("/assets/EditorView-"));
        release();
        await (await finished).finished();
        assert(await start.isVisible());
        assert(!(await editor.isVisible()));
        await order.click();
      }
      await editor.waitFor();
      const loaded = count;
      await home.click();
      await start.waitFor();
      await order.click();
      await editor.waitFor();
      assert.equal(count, loaded);
      if (failures < 2) assert.equal(count, failures + 1);
      else assert(count === 3 || count === 4, String(count));
      assert.deepEqual(tools, [], "打开文档时不提前请求专用工具");
      await p.getByRole("tab", { name: "插入", exact: true }).click();
      const button = (name) => p.getByRole("button", { name, exact: true });
      const maps = p.getByRole("dialog", { name: "插入地图" });
      const opened = p.waitForResponse((r) => r.url().includes("/assets/MapDialog-"));
      await button("地图").click();
      if (failures === 0) {
        await p.getByRole("progressbar", { name: "正在打开工具…" }).waitFor();
        await p.keyboard.press("Escape");
        await p.getByRole("dialog", { name: "正在打开工具…" }).waitFor({ state: "hidden" });
        deliver();
        await (await opened).finished();
        assert(!(await maps.isVisible()));
        await button("地图").click();
      } else if (failures === 2) {
        const failure = p.getByRole("dialog", { name: "工具加载失败" });
        await failure.waitFor();
        deliver();
        await failure.getByRole("button", { name: "重试" }).click();
      } else {
        deliver();
      }
      await maps.waitFor();
      await opened;
      const reads = toolReads;
      await p.keyboard.press("Escape");
      await maps.waitFor({ state: "hidden" });
      await button("地图").click();
      await maps.waitFor();
      assert.equal(toolReads, reads);
      assert(reads >= failures + 1 && reads <= failures + 2);
      await p.keyboard.press("Escape");
      await maps.waitFor({ state: "hidden" });
      const scene = await call("scene_get", { zoom: 1 });
      assert.equal(scene.doc.id, doc.id);
      assert.equal(scene.history.undo.length, 0);
      console.log(["加载中返回首页", "首次读取失败自动恢复", "连续失败后原地重试"][failures], "和编辑器、地图按需加载及缓存复用通过");
      await p.close();
    }
  });
} finally {
  await browser.close();
}
