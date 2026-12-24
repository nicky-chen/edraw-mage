import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-capture-"));
const browser = await launchSmokeBrowser();
try {
  await withBridge(join(root, "capture.db"), async (call, url) => {
    await call("doc_new_from_template", { template: "order", title: "截屏测试", zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 975, height: 720 } });
    p.setDefaultTimeout(4500);
    p.on("pageerror", (error) => console.error(error));
    // 只提供测试卡视频流，剪贴板只写入当前测试页内存。
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "mediaDevices", {
        value: {
          getDisplayMedia: async () => {
            const frame = document.createElement("canvas");
            frame.width = 480;
            frame.height = 280;
            const ctx = frame.getContext("2d");
            const paint = () => {
              ctx.fillStyle = "white";
              ctx.fillRect(0, 0, 480, 280);
              ctx.fillStyle = "navy";
              ctx.font = "20px sans-serif";
              ctx.fillText("Order #001", 120, 95);
            };
            paint();
            const stream = frame.captureStream(15);
            window.testTrack = stream.getVideoTracks()[0];
            requestAnimationFrame(paint);
            return stream;
          },
        },
      });
      Object.defineProperty(navigator, "clipboard", {
        value: {
          write: async ([item]) => {
            window.png = await (await item.getType("image/png")).arrayBuffer();
          },
        },
      });
    });
    await p.goto(url);
    await p.getByRole("tab", { name: "截屏测试", exact: true }).click();
    await p.getByRole("tab", { name: "高级", exact: true }).click();
    const button = (root, name) => root.getByRole("button", { name, exact: true });
    const dialog = p.getByRole("dialog", { name: "截取屏幕" });
    const canvas = dialog.locator("canvas");
    const scene = () => call("scene_get", { zoom: 1 });
    const before = (await scene()).items;
    assert(
      await p.evaluate(() =>
        ["mediaDevices", "clipboard"].every((k) => Object.hasOwn(navigator, k)),
      ),
    );
    await button(p, "截取屏幕").click();
    await canvas.waitFor();
    assert.equal(await p.evaluate(() => window.testTrack.readyState), "ended");
    async function drag(x1, y1, x2, y2) {
      const box = await canvas.boundingBox();
      await p.mouse.move(box.x + x1, box.y + y1);
      await p.mouse.down();
      await p.mouse.move(box.x + x2, box.y + y2, { steps: 4 });
      await p.mouse.up();
    }
    await drag(440, 240, 40, 40);
    await dialog.getByText("400 × 200 px").waitFor();
    await button(dialog, "撤销").click();
    await dialog.getByText("480 × 280 px").waitFor();
    await button(dialog, "框选区域").click();
    await drag(40, 40, 440, 240);
    await dialog.getByLabel("线宽").selectOption("4");
    await dialog.getByLabel("颜色").fill("#ff0000");
    await drag(60, 20, 225, 75);
    await button(dialog, "椭圆").click();
    await drag(240, 90, 350, 180);
    await button(dialog, "箭头").click();
    await drag(330, 45, 228, 48);
    await button(dialog, "线条").click();
    await drag(80, 100, 170, 100);
    await button(dialog, "文本").click();
    await canvas.click({ position: { x: 80, y: 130 } });
    const input = dialog.getByRole("textbox", { name: "文本" });
    await input.fill("Review");
    await input.press("Enter");
    const hasInk = (x, y, w, h) =>
      canvas.evaluate(
        (c, r) =>
          c
            .getContext("2d")
            .getImageData(...r)
            .data.some((n, i, a) => i % 4 === 0 && n > 220 && a[i + 1] < 50),
        [x, y, w, h],
      );
    for (const rect of [
      [60, 20, 10, 10],
      [238, 130, 10, 10],
      [278, 40, 10, 10],
      [84, 96, 10, 10],
      [80, 130, 105, 45],
    ])
      assert(await hasInk(...rect), rect.join(","));
    if (process.env.EM_SHOTS)
      await p.screenshot({ path: join(process.env.EM_SHOTS, "capture.png") });
    await p.keyboard.press("Control+z");
    assert(!(await hasInk(80, 130, 105, 45)), "一次撤销移除文字");
    await button(dialog, "复制").click();
    await dialog.getByText("已复制").waitFor();
    const downloading = p.waitForEvent("download");
    await button(dialog, "保存").click();
    const png = readFileSync(await (await downloading).path());
    assert.equal(png.readUInt32BE(16), 400);
    assert.equal(png.readUInt32BE(20), 200);
    assert.deepEqual(
      png,
      Buffer.from(await p.evaluate(() => Array.from(new Uint8Array(window.png)))),
    );
    assert.deepEqual((await scene()).items, before);
    const inserted = p.waitForResponse((r) => r.url().endsWith("/image_insert"));
    await button(dialog, "确定").click();
    assert((await inserted).ok());
    const items = (await scene()).items;
    assert.equal(items.length, before.length + 1);
    assert.equal(items.at(-1).kind, "image");
    const undone = p.waitForResponse((r) => r.url().endsWith("/undo"));
    await button(p, "撤销").click();
    await undone;
    assert.deepEqual((await scene()).items, before);
    await p.setViewportSize({ width: 595, height: 740 });
    await button(p, "截取屏幕更多选项").click();
    const picker = p.waitForEvent("filechooser");
    await p.getByRole("menuitem", { name: "标注本地图片…" }).click();
    await (await picker).setFiles({ name: "local.png", mimeType: "image/png", buffer: png });
    await dialog.getByText("400 × 200 px").waitFor();
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual((await scene()).items, before);
    console.log(
      "合成取帧、停止共享、反向裁剪、五种标注、局部撤销、复制、下载、插入撤销与窄窗本地图片取消通过",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
