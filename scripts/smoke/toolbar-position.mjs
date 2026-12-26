import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(":memory:", async (call, url) => {
    if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "Position" });
    const scene = await run("element_insert", {
      shape: "rectangle",
      x: 370,
      y: 235,
      width: 100,
      height: 50,
      exact: true,
    });
    const page = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1670, height: 1040 },
    });
    page.setDefaultTimeout(6000);
    await page.goto(url);
    await page.locator('[data-doc-id="' + doc.id + '"]').click();
    const tools = page.locator("[data-format-tools]");
    const button = (name) => tools.getByRole("button", { name, exact: true });
    const paper = page.locator('[data-canvas="page"]');
    const getBox = async () => {
      const pos = await tools.boundingBox();
      const center = await paper.evaluate((el) => {
        const p = new DOMPoint(420, 235).matrixTransform(el.getScreenCTM());
        return { x: p.x, y: p.y };
      });
      return { ...pos, center };
    };
    await tools.waitFor();
    const close = (a, b) => assert(Math.abs(a - b) < 1.5, JSON.stringify({ a, b }));
    const near = (b) => {
      console.log("near", b);
      close(b.center.y - b.y - b.height, 60);
      close(b.center.x, b.x + b.width / 2);
    };
    const move = async (dx, dy) => {
      const before = await getBox();
      await page.mouse.move(before.center.x + 180, before.center.y + 120);
      await page.mouse.wheel(dx, dy);
      await page.waitForFunction(
        ([x, y]) => {
          const p = new DOMPoint(420, 235).matrixTransform(
            document.querySelector('[data-canvas="page"]').getScreenCTM(),
          );
          return Math.hypot(x - p.x, y - p.y) > 10;
        },
        [before.center.x, before.center.y],
      );
      await page.waitForTimeout(220);
      return getBox();
    };
    near(await getBox());
    const current = await move(-45, 50);
    near(current);
    await button("固定工具栏").click();
    const fixed = (b) => {
      close(b.x, current.x);
      close(b.y, current.y);
    };
    fixed(await getBox());
    fixed(await move(60, 75));
    await button("缩小工具栏").click();
    fixed(await getBox());
    await button("取消固定").click();
    near(await getBox());
    const top = await move(0, 200);
    console.log("top",top,await page.locator("[data-canvas-viewport]").boundingBox());
    assert(top.y > top.center.y + 60);
    const before = await run("scene_get");
    assert.deepEqual(before.history, scene.history);
    await page.close();
  });
} finally {
  await browser.close();
}
