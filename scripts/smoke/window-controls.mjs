// 在真实 Chromium 中检查三灯样式、拖动边界和窗口 API 请求。窗口事件由测试桩提供。
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(":memory:", async (_, url) => {
    const page = await browser.newPage({ viewport: { width: 1100, height: 700 }, locale: "zh-CN" });
    page.setDefaultTimeout(12000);
    await page.addInitScript(() => {
      Object.defineProperty(navigator, "platform", { value: "Win32" });
      window.isTauri = true;
      const handlers = [];
      let resized;
      let maximized = false;
      window.actions = [];
      window.__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: "main" }, currentWebview: { label: "main" } },
        transformCallback(fn) { return handlers.push(fn) - 1; },
        unregisterCallback() {},
        async invoke(command, args) {
          if (command === "plugin:event|listen") {
            if (args.event === "tauri://resize") resized = handlers[args.handler];
            return args.handler;
          }
          if (command === "plugin:window|is_maximized") return maximized;
          if (command.startsWith("plugin:window|")) {
            window.actions.push(command.split("|")[1]);
            if (command.endsWith("toggle_maximize")) {
              maximized = !maximized;
              resized({ payload: { width: 1100, height: 700 } });
            }
            return;
          }
          if (command.startsWith("plugin:")) return;
          const response = await fetch("/ipc/" + command, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify(args ?? {}),
          });
          if (!response.ok) throw Error(command);
          const result = await response.json();
          if (command === "app_info") result.os = "windows";
          return result;
        },
      };
    });
    await page.goto(url);
    const lights = page.locator("header > [data-tauri-drag-region=false] > [data-window-action]");
    await lights.first().waitFor();
    const style = await lights.evaluateAll(nodes => nodes.map(node => {
      const { width, height, x } = node.getBoundingClientRect();
      return [node.dataset.windowAction, x, width, height, getComputedStyle(node).backgroundColor];
    }));
    assert.deepEqual(style, [
      ["minimize", 12, 14, 14, "rgb(254, 188, 46)"],
      ["maximize", 34, 14, 14, "rgb(40, 200, 64)"],
      ["close", 56, 14, 14, "rgb(255, 95, 87)"],
    ]);
    const icons = lights.locator("svg");
    assert.equal(await icons.first().evaluate(node => getComputedStyle(node).opacity), "0");
    await lights.first().hover();
    await page.waitForFunction(() => [...document.querySelectorAll("[data-window-action] svg")]
      .every(node => getComputedStyle(node).opacity === "1"));
    if (process.env.EM_WINDOW_PREVIEW) {
      await page.locator("header").first().screenshot({ path: process.env.EM_WINDOW_PREVIEW });
    }
    await lights.first().click();
    await lights.nth(1).click();
    await page.getByTitle("还原", { exact: true }).waitFor();
    await lights.nth(1).click();
    await page.getByTitle("最大化", { exact: true }).waitFor();
    await lights.last().click();
    assert.deepEqual(await page.evaluate(() => window.actions), [
      "minimize", "toggle_maximize", "toggle_maximize", "close",
    ]);
    console.log("Windows window controls OK (Chromium with simulated window events)");
  });
} finally {
  await browser.close();
}
