import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-native-"));
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(join(root, "test.db"), async (call, url) => {
    const title = "本地画布验证";
    await call("doc_new", { title: "空白对照" });
    const doc = await call("doc_new", { title });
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
    if (process.env.EM_GPU_SCREENSHOT) await p.screenshot({ path: process.env.EM_GPU_SCREENSHOT });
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
    await p
      .locator('[data-element-id="' + b + '"]')
      .first()
      .click();
    assert.match(await control.innerText(), /SVG 回退/);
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
