import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-quick-tools-"));
const safari = process.env.EM_BROWSER === "webkit";
const browser = safari
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(join(root, "test.db"), async (call, url) => {
    await useSvgFixture(call);
    const before = await call("doc_new_from_template", { template: "order", zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    const requests = [];
    p.on("request", (r) => {
      if (r.url().endsWith("/ipc/local_ai")) requests.push(r.postDataJSON().req.kind);
    });
    const tab = p.locator('[data-doc-id="' + before.doc.id + '"]');
    const bar = p.locator("[data-canvas-quick-tools]");
    const canvas = p.locator("[data-canvas-viewport]");
    const wand = bar.getByRole("button", { name: "一键美化" });
    const assistant = bar.getByRole("button", { name: /打开图示助手/ });
    const panel = p.locator("[data-local-ai]");
    const close = () => panel.getByRole("button", { name: "关闭", exact: true }).click();
    const space = () => p.keyboard.press("Space");
    const fire = async (name, fn) => {
      const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + name));
      await fn();
      return (await response).json();
    };
    await p.goto(url);
    await tab.click();
    await bar.waitFor();
    // 侧栏跨过收展断点时可能正好重排。必须在同一帧测量两个矩形，还要检查中间帧。
    const bounds = () =>
      bar.evaluate((el) => {
        const viewport = document.querySelector("[data-canvas-viewport]").getBoundingClientRect();
        const rect = el.getBoundingClientRect();
        return {
          width: rect.width,
          height: rect.height,
          left: rect.left - viewport.left,
          right: viewport.right - rect.right,
          top: rect.top - viewport.top,
          bottom: viewport.bottom - rect.bottom,
        };
      });
    const check = (b, width) => {
      assert.equal(b.width, 89);
      assert.equal(b.height, 40);
      assert.ok(
        b.left >= 0 && b.top >= 0 && b.right > 0 && b.bottom > 0,
        JSON.stringify({ width, b }),
      );
    };
    for (const width of [1440, 820, 959, 960, 1100, 440, 480, 595, 1440, 820, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      const first = await bounds();
      if (first.width) check(first, width);
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      if (width === 440) {
        await bar.waitFor({ state: "hidden" });
        assert.equal(await bar.count(), 1);
        continue;
      }
      await bar.waitFor({ state: "visible" });
      check(await bounds(), width);
      if (width === 480 || width === 595) {
        await assistant.hover();
        const tip = assistant.locator("span");
        await tip.waitFor({ state: "visible" });
        assert(
          await tip.evaluate(
            (el) =>
              el.getBoundingClientRect().left >=
              document.querySelector("[data-canvas-viewport]").getBoundingClientRect().left,
          ),
        );
      }
    }
    await wand.hover();
    await wand.locator("span").waitFor();
    assert.notEqual(
      await wand.locator("svg").evaluate((e) => getComputedStyle(e).animationName),
      "none",
    );
    const after = await fire("theme_apply", () => wand.click());
    assert.notEqual(after.doc.theme?.id, before.doc.theme?.id);
    assert.notDeepEqual(
      after.items.map((i) => i.fill),
      before.items.map((i) => i.fill),
    );
    assert.equal(after.history.undo.length, 1);
    const undone = await fire("undo", () =>
      p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z"),
    );
    assert.deepEqual(undone.doc.theme, before.doc.theme);
    assert.deepEqual(
      undone.items.map((i) => i.fill),
      before.items.map((i) => i.fill),
    );
    await p.emulateMedia({ reducedMotion: "reduce" });
    await assistant.hover();
    assert.equal(
      await assistant.locator("svg").evaluate((e) => getComputedStyle(e).animationName),
      "none",
    );
    await assistant.click();
    await panel.locator("textarea").waitFor();
    assert.ok(await panel.locator("textarea").evaluate((e) => document.activeElement === e));
    assert.equal(await bar.count(), 0);
    await panel.getByRole("button", { name: "图片生成", exact: true }).click();
    await panel.locator("strong").getByText("图片生成").waitFor();
    await close();
    await bar.waitFor();
    const search = p.getByRole("searchbox", { name: /搜索功能/ });
    await search.focus();
    await space();
    await space();
    assert.equal(await panel.count(), 0);
    await search.press("Escape");
    await canvas.focus();
    await p.keyboard.down("Space");
    await p.keyboard.down("Space");
    await p.keyboard.up("Space");
    await space();
    assert.equal(await panel.count(), 0);
    await p.keyboard.press("Escape");
    const c = await canvas.boundingBox();
    await p.mouse.move(c.x + 40, c.y + 50);
    const paper = p.locator('[data-canvas="page"]');
    const x = (await paper.boundingBox()).x;
    await p.keyboard.down("Space");
    await p.mouse.down();
    await p.mouse.move(c.x + 100, c.y + 65, { steps: 6 });
    await p.mouse.up();
    await p.keyboard.up("Space");
    await space();
    assert.equal(await panel.count(), 0);
    assert.notEqual((await paper.boundingBox()).x, x);
    await p.keyboard.press("Escape");
    await canvas.focus();
    await space();
    await space();
    await panel.locator("strong").getByText("图片生成").waitFor();
    await close();
    await assistant.hover();
    const persisted = p.waitForResponse(
      (r) =>
        r.url().endsWith("/ipc/view_preferences") &&
        r.request().postData().includes("canvasQuickTools"),
    );
    await bar.getByRole("button", { name: /隐藏美化/ }).click();
    await bar.waitFor({ state: "hidden" });
    await persisted;
    await p.reload();
    await tab.click();
    await canvas.waitFor();
    assert.equal(await bar.count(), 0);
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    await p.getByRole("button", { name: "更多视图选项" }).click();
    await p.getByRole("menuitemcheckbox", { name: "美化与 AI 浮栏" }).click();
    await bar.waitFor();
    assert.ok(
      requests.every((k) => k === "preferences"),
      JSON.stringify(requests),
    );
    assert.deepEqual(errors, []);
    console.log(safari ? "WebKit" : "Chromium", "浮栏、主题撤销、任务恢复、拖动、偏好通过");
  });
} finally {
  await browser.close();
  rmSync(root, { force: true, recursive: true });
}
