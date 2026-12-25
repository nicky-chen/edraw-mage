import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-native-"));
const browser = await launchSmokeBrowser();
try {
  await withBridge(join(root, "test.db"), async (call, url) => {
    const title = "本地画布验证";
    await call("doc_new", { title: "空白对照" });
    await call("doc_new", { title });
    // 让整页在双倍像素密度下超出纹理预算，覆盖视口补帧与边缘裁剪。
    const doc = await call("page", {
      action: { kind: "resize", width: 2500, height: 2000 }, zoom: 1,
    });
    const x = Math.round(doc.page.width / 2) - 160,
      y = Math.round(doc.page.height / 2) - 32;
    async function box(dx, dy, color, content) {
      const s = await call("element_insert", {
        shape: "rectangle",
        x: x + dx,
        y: y + dy,
        width: 120,
        height: 65,
        exact: true,
        zoom: 1,
      });
      const id = s.selection.ids[0];
      await call("element_style_set", { fill: { kind: "solid", color }, zoom: 1 });
      if (content) await call("text_commit", { id, content, zoom: 1 });
      return id;
    }
    const a = await box(0, 0, "#ffcc99", "提交订单");
    const b = await box(200, 0, "#cceeff", "审批通过");
    await box(260, 48, "#55cc66", "");
    const scene = await call("connector_insert", {
      start: { x: x + 120, y: y + 32 },
      end: { x: x + 200, y: y + 32 },
      connector: "straight",
      zoom: 1,
    });
    const req = {
      doc_id: doc.doc.id,
      page_id: doc.page.id,
      ids: scene.items.map((i) => i.id).reverse(),
      scale: 1,
      left: 80 - x,
      top: 80 - y,
      width: 1024,
      height: 600,
    };
    assert.equal(await call("scene_hit", { x: x + 16, y: y + 16, zoom: 1, additive: false }), a);
    assert.equal(await call("scene_hit", { x: x - 24, y: y - 24, zoom: 1, additive: false }), null);
    const times = [];
    for (let i = 0; i < 9; i++) {
      const t = performance.now();
      const pixels = await call("native_canvas", req);
      times.push(performance.now() - t);
      assert.equal(pixels.length, req.width * req.height * 4);
      const at = (u, v) => pixels.subarray((v * req.width + u) * 4, (v * req.width + u + 1) * 4);
      assert.deepEqual([...at(0, 0)], [0, 0, 0, 0]);
      assert.deepEqual([...at(90, 90)], [255, 204, 153, 255]);
      assert.deepEqual([...at(350, 136)], [85, 204, 102, 255]);
      assert(at(240, 112)[3] > 0 || at(240, 111)[3] > 0, "连线");
      let ink = 0;
      for (let u = 95; u < 185; u++) for (let v = 92; v < 134; v++) if (at(u, v)[0] < 150) ink++;
      assert(ink > 30, "缺少文字");
    }
    console.log(
      "1024×600 RGBA",
      req.width * req.height * 4,
      "bytes",
      "cold ms",
      times[0].toFixed(1),
      "warm median ms",
      times
        .slice(1)
        .sort((a, b) => a - b)[4]
        .toFixed(1),
    );
    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      if (r.url().endsWith("/native_canvas") && !r.ok()) console.log("fallback", r.status());
    });
    await p.goto(url);
    const tab = (name) => p.getByRole("tab", { name, exact: true });
    await tab(title).click();
    const control = p.locator("[data-renderer]");
    async function mode(native) {
      await control.click();
      await p
        .getByText(native ? /原生 GPU/ : /兼容模式（SVG）/)
        .last()
        .click();
    }
    const gpu = () => p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const target = p.locator('[data-canvas="content"] [data-element-id="' + a + '"]');
    const path = target.locator("path").first();
    const opacity = () => path.evaluate((el) => getComputedStyle(el).opacity);
    // 首次启动不手动切换，确认 GPU 已真正呈现，且没有隐藏的普通图形副本。
    await gpu();
    assert.equal(await control.getAttribute("data-renderer"), "gpu");
    assert.equal(await target.count(), 0);
    await mode(false);
    await target.waitFor();
    assert.equal(await opacity(), "1");
    await mode(true);
    await gpu();
    assert.equal(await target.count(), 0);
    const screen = (item) =>
      p.locator('[data-canvas="page"]').evaluate((el, item) => {
        const m = el.getScreenCTM();
        const pt = new DOMPoint(item.x, item.y).matrixTransform(m);
        return { x: pt.x, y: pt.y, width: m.a * item.width, height: m.d * item.height };
      }, item);
    const initial = scene.items.find((i) => i.id === a);
    const checkPixel = async (item = initial) => {
      await gpu();
      const pixel = await p.evaluate(
        (r) => {
          const canvas = document.querySelector("canvas[data-native-canvas]");
          const cr = canvas.getBoundingClientRect();
          return [
            ...canvas
              .getContext("2d")
              .getImageData(
                ((r.x + r.width * 0.12 - cr.x) * canvas.width) / cr.width,
                ((r.y + r.height * 0.15 - cr.y) * canvas.height) / cr.height,
                1,
                1,
              ).data,
          ];
        },
        await screen(item),
      );
      assert.deepEqual(pixel, [255, 204, 153, 255]);
    };
    await checkPixel();
    // 非整数缩放下，截取屏幕上的文字与原始物理像素比较，避免浏览器二次平滑。
    async function checkTextPixels() {
      const r = await screen(initial);
      const clip = {
        x: Math.floor(r.x + r.width * 0.25),
        y: Math.floor(r.y + r.height * 0.32),
        width: Math.floor(r.width * 0.5),
        height: Math.floor(r.height * 0.36),
      };
      const png = (await p.screenshot({ clip })).toString("base64");
      const difference = await p.evaluate(async ({ clip, png }) => {
        const canvas = document.querySelector("canvas[data-native-canvas]");
        const box = canvas.getBoundingClientRect();
        const image = await createImageBitmap(
          new Blob([Uint8Array.from(atob(png), (ch) => ch.charCodeAt(0))], { type: "image/png" }),
        );
        const { width, height } = image;
        const ctx = new OffscreenCanvas(width, height).getContext("2d");
        ctx.drawImage(image, 0, 0);
        image.close();
        const actual = ctx.getImageData(0, 0, width, height).data;
        const source = canvas.getContext("2d").getImageData(
          Math.round((clip.x - box.x) * devicePixelRatio),
          Math.round((clip.y - box.y) * devicePixelRatio),
          width, height,
        ).data;
        let ink = 0, delta = 0;
        for (let i = 0; i < source.length; i += 4) {
          if (source[i] < 240) {
            ink++;
            for (let c = i; c < i + 3; c++) delta += Math.abs(source[c] - actual[c]);
          }
        }
        return { ink, error: delta / (ink * 3) };
      }, { clip, png });
      console.log("文字像素", difference);
      assert(difference.ink > 30 && difference.error < 3, "文字发生二次采样");
    }
    await checkTextPixels();
    if (process.env.EM_GPU_SCREENSHOT) await p.screenshot({ path: process.env.EM_GPU_SCREENSHOT });
    // 延迟第一张平移帧，继续纵移、横移和折返。每次纸面变化后立即检查
    // GPU 缓冲与纸面同步移动，等帧时文字不切换到浏览器。
    const pixels = p.locator("canvas[data-native-canvas]");
    const start = await pixels.boundingBox();
    const beforePan = await screen(initial);
    const page = p.locator('[data-canvas="page"]');
    const gate = Promise.withResolvers();
    const blocked = p.waitForRequest("**/ipc/native_canvas");
    const delayFrame = async (route) => {
      await gate.promise;
      await route.continue();
    };
    await p.route("**/ipc/native_canvas", delayFrame, { times: 1 });
    try {
      await p.mouse.move(beforePan.x + 10, beforePan.y + 10);
      for (const [dx, dy] of [[72, 0], [0, 64], [-72, 0], [0, -64]]) {
        const prior = await page.boundingBox();
        await p.evaluate(() => {
          window.lastWheel = null;
          window.addEventListener("wheel", ({ deltaX, deltaY }) => {
            window.lastWheel = { deltaX, deltaY };
          }, { once: true });
        });
        await p.mouse.wheel(dx, dy);
        await p.waitForFunction(({ x, y }) => {
          const r = document.querySelector('[data-canvas="page"]').getBoundingClientRect();
          return Math.abs(r.x - x) + Math.abs(r.y - y) > 2;
        }, prior);
        await p.locator("[data-pan-preview]").waitFor();
        assert.equal(await p.locator("[data-present],[data-native-overlay],[data-pan-edge]").count(), 0);
        assert.equal(await target.count(), 0);
        // 同一帧读取纸面与缓冲。WebKit 的大步滚轮可能仍在移动，跨帧读会误报错位。
        const drift = await page.evaluate((el, { initial, beforePan, start }) => {
          const expected = new DOMPoint(initial.x, initial.y).matrixTransform(el.getScreenCTM());
          const actual = el.querySelector("canvas[data-native-canvas]").getBoundingClientRect();
          return [actual.x - start.x - (expected.x - beforePan.x),
            actual.y - start.y - (expected.y - beforePan.y)];
        }, { initial, beforePan, start });
        assert(drift.every(value => Math.abs(value) < 1), JSON.stringify(drift));
        // 截图与读回是两次异步操作，先等待实际输入的 CSS 像素位移完成。
        await p.waitForFunction(({ x, y }) => {
          const d = window.lastWheel;
          const r = document.querySelector('[data-canvas="page"]').getBoundingClientRect();
          return d && Math.abs(r.x - x + d.deltaX) < 0.05 && Math.abs(r.y - y + d.deltaY) < 0.05;
        }, prior);
        await checkTextPixels();
        if (dx > 0) await blocked;
      }
      // 大幅平移越过预绘范围，只有新露出的窄条需要补绘。原区域文字仍用原像素。
      await p.keyboard.down("Space");
      await p.mouse.down();
      await p.mouse.move(beforePan.x + 152, beforePan.y + 12, { steps: 5 });
      await p.locator("[data-pan-edge]").waitFor({ state: "attached" });
      await checkTextPixels();
      await p.mouse.move(beforePan.x + 10, beforePan.y + 10, { steps: 5 });
      await p.mouse.up();
      await p.keyboard.up("Space");
      await p.locator("[data-pan-edge]").waitFor({ state: "detached" });
    } finally {
      gate.resolve();
    }
    await checkPixel();
    const afterPan = await screen(initial);
    assert(Math.abs(afterPan.x - beforePan.x) < 1 && Math.abs(afterPan.y - beforePan.y) < 1);
    await p.locator("input.status-zoom").focus();
    await p.keyboard.press("ArrowRight");
    await checkPixel();
    const bounds = await screen(initial);
    await p.mouse.click(bounds.x + 18, bounds.y + 18);
    await p.locator('[data-handle="rotate"]').waitFor();
    await checkPixel();

    const cx = bounds.x + bounds.width / 2,
      cy = bounds.y + bounds.height / 2;
    const response = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
    await p.mouse.move(cx, cy);
    await p.mouse.down();
    const begin = response("gesture_begin");
    await p.mouse.move(cx + 40, cy + 20, { steps: 5 });
    await begin;
    assert.equal(await target.count(), 0);
    await gpu();
    const end = response("gesture_end");
    await p.mouse.up();
    const moved = await (await end).json();
    assert.notEqual(moved.items.find((i) => i.id === a).x, x);
    await checkPixel(moved.items.find((i) => i.id === a));
    const undo = response("undo");
    await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    assert.equal((await (await undo).json()).items.find((i) => i.id === a).x, x);
    await checkPixel();
    async function dragHandle(selector, dx, dy) {
      const h = p.locator(selector).first();
      await h.waitFor();
      const r = await h.boundingBox();
      const u = r.x + r.width / 2,
        v = r.y + r.height / 2;
      await p.mouse.move(u, v);
      await p.mouse.down();
      const started = response("gesture_begin");
      await p.mouse.move(u + dx, v + dy, { steps: 4 });
      await started;
      const done = response("gesture_end");
      await p.mouse.up();
      const result = await (await done).json();
      await gpu();
      assert.equal(await target.count(), 0);
      return result;
    }
    async function back() {
      const reverted = response("undo");
      await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await (await reverted).finished();
      await checkPixel();
      await p.mouse.click(cx, cy);
    }
    await p.mouse.click(cx, cy);
    const resized = await dragHandle('[data-handle="se"]', 26, 22);
    assert(resized.items.find((i) => i.id === a).width > initial.width);
    await back();
    const rotated = await dragHandle('[data-handle="rotate"]', 46, 16);
    assert.notEqual(rotated.items.find((i) => i.id === a).rotation, 0);
    await back();
    const linked = await dragHandle('[data-glue="1"][data-for="' + a + '"]', 48, 68);
    assert.equal(linked.items.length, scene.items.length + 1);
    await back();
    await p.mouse.move(bounds.x - 30, bounds.y - 30);
    await p.mouse.down();
    const boxEnd = response("gesture_end");
    await p.mouse.move(bounds.x + bounds.width + 25, bounds.y + bounds.height + 30, { steps: 6 });
    await p.mouse.up();
    assert((await (await boxEnd).json()).selection.ids.includes(a));
    await tab("空白对照").click();
    await p.locator('[data-renderer="idle"]').waitFor();
    await p.locator("canvas[data-native-canvas]").waitFor({ state: "detached" });
    assert.equal(await p.locator("canvas[data-native-canvas]").count(), 0);
    await tab(title).click();
    await checkPixel();
    await mode(false);
    assert.equal(await opacity(), "1");
    await p.reload();
    await tab(title).click();
    await p.locator('[data-renderer="svg"]').waitFor();
    assert.equal(await opacity(), "1");
    await p.route("**/ipc/native_canvas", (route) =>
      route.fulfill({ status: 503, body: "unavailable" }),
    );
    await mode(true);
    await p.locator('[data-renderer="fallback"]').waitFor();
    assert.equal(await opacity(), "1");
    await p.unroute("**/ipc/native_canvas");
    const retry = Promise.withResolvers();
    const retrying = p.waitForRequest("**/ipc/native_canvas");
    await p.route("**/ipc/native_canvas", async (route) => {
      await retry.promise;
      await route.continue();
    });
    try {
      await p.locator('[data-element-id="' + b + '"]').first().click();
      await retrying;
      assert.match(await control.innerText(), /SVG 回退/);
      assert.equal(await opacity(), "1");
    } finally {
      retry.resolve();
    }
    await gpu();
    await p.unroute("**/ipc/native_canvas");
    await p.reload();
    await tab(title).click();
    await gpu();
    assert.deepEqual(errors, []);
    await p.close();
    console.log(
      "GPU 内容、透明度、层叠、文字、连线、缩放、拖动、旋转、改尺寸、拉线、框选、撤销、切文档和回退通过",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
