import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

await withBridge(":memory:", async (call, url) => {
  const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
  try {
    const p = await browser.newPage({ locale: "en-US" });
    p.setDefaultTimeout(4000);
    const button = (name) => p.getByRole("button", { name, exact: true }).first();
    await useSvgFixture(call);
    await p.goto(url);
    await button("New").click();
    const bar = p.locator('[data-ribbon-tab="home"]');
    await bar.waitFor();
    await button("Rectangle").click();
    await p.locator("[data-element-id]").first().waitFor();
    for (const width of [
      1100, 1180, 1280, 1320, 1360, 1400, 1420, 1440, 1454, 1480, 1520, 1536, 1560, 1600,
    ]) {
      await p.setViewportSize({ width, height: 900 });
      const excess = await bar.evaluate((el) => el.scrollWidth - el.clientWidth);
      assert.equal(excess, 0, width + "px 开始工具栏溢出");
      const labels = await p.locator("nav.w-rail button[aria-pressed]").evaluateAll((buttons) =>
        buttons.map((button) => {
          const { left, right } = button.getBoundingClientRect();
          const label = button.lastElementChild.getBoundingClientRect();
          return label.left >= left && label.right <= right;
        }),
      );
      assert.equal(labels.length, 8);
      assert.ok(labels.every(Boolean));
      assert.ok(
        await p
          .getByText("My libraries", { exact: true })
          .first()
          .evaluate((el) => el.scrollWidth <= el.clientWidth),
      );
      if (width === 1100 || width === 1440) {
        for (const name of ["Rotate", "Replace shape"]) {
          await button(name).click();
          await p.getByRole("menu").first().waitFor();
          await p.keyboard.press("Escape");
          await p.getByRole("menu").first().waitFor({ state: "hidden" });
        }
      }
    }
    console.log("英文开始工具栏、左侧符号栏及旋转、替换菜单通过");
  } finally {
    await browser.close();
  }
});
