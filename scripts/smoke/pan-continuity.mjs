import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const browser =
  process.env.EM_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      const { doc, page } = await call("doc_new", { title: "平移连续性" });
      const x = Math.round(page.width / 2) - 60;
      const y = Math.round(page.height / 2) - 32;
      const made = await call("element_insert", {
        shape: "rectangle",
        x,
        y,
        width: 120,
        height: 64,
        exact: true,
        zoom: 1,
      });
      await call("element_style_set", { fill: { kind: "solid", color: "#ffcc99" }, zoom: 1 });
      await call("text_commit", { id: made.selection.ids[0], content: "平移测试", zoom: 1 });
      for (const dpr of [1, 2]) {
        const p = await browser.newPage({
          viewport: { width: 1330, height: 860 },
          locale: "zh-CN",
          deviceScaleFactor: dpr,
        });
        p.setDefaultTimeout(7000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.id + '"]').click();
        const gpu = p.locator('canvas[data-native-canvas="gpu"][data-current="true"]');
        await gpu.waitFor();
        await p.locator("#startup").waitFor({ state: "detached" });
        const center = await p.evaluate(
          ({ x, y }) => {
            const paper = document.querySelector('[data-canvas="page"]');
            const canvas = paper.querySelector("canvas[data-native-canvas]");
            const ctx = canvas.getContext("2d");
            const stats = {
              frames: 0,
              hidden: 0,
              wrong: 0,
              first: null,
              edge: 0,
              path: [],
              ink: 0,
              maxDrift: 0,
            };
            window.panStats = stats;
            const sample = () => {
              const m = paper.getScreenCTM();
              const r = canvas.getBoundingClientRect();
              stats.frames++;
              stats.path.push([m.e, m.f]);
              if (paper.querySelector("[data-pan-edge]")) stats.edge++;
              if (
                !r.width ||
                !canvas.isConnected ||
                getComputedStyle(canvas).visibility !== "visible"
              ) {
                stats.hidden++;
              } else {
                const px = Math.round(((m.e + m.a * (x + 60) - r.left) * canvas.width) / r.width);
                const py = Math.round(((m.f + m.d * (y + 12) - r.top) * canvas.height) / r.height);
                // 逐帧找矩形左边界，并在独立的文字区检查墨迹。只看中心色块会漏掉小位移。
                const scale = (m.a * canvas.width) / r.width;
                const left = px - Math.round(60 * scale);
                const row = ctx.getImageData(left - 6, py, 18, 1).data;
                const edge = row.findIndex((alpha, i) => i % 4 === 3 && alpha > 128) >> 2;
                const drift = Math.abs(edge - (stats.startEdge ??= edge));
                stats.maxDrift = Math.max(stats.maxDrift, drift);
                const w = Math.round(50 * scale);
                const glyphs = ctx.getImageData(
                  px - w,
                  py + Math.round(6 * scale),
                  w * 2,
                  Math.round(28 * scale),
                ).data;
                let ink = 0;
                for (let i = 0; i < glyphs.length; i += 4) {
                  if (glyphs[i] < 160 && glyphs[i + 3] > 200) ink++;
                }
                if (!stats.ink) stats.ink = ink;
                if (
                  edge < 0 ||
                  drift > 2 ||
                  row[68] !== 255 ||
                  row[69] !== 204 ||
                  row[70] !== 153 ||
                  row[71] !== 255 ||
                  !ink ||
                  ink < stats.ink * 0.9
                ) {
                  stats.wrong++;
                  stats.first ??= [stats.frames, px, py, edge, ink, ...row.slice(68)];
                }
              }
              if (!stats.done) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
            const m = paper.getScreenCTM();
            return { x: m.e + m.a * (x + 60), y: m.f + m.d * (y + 32) };
          },
          { x, y },
        );
        let paints = 0;
        p.on("request", (request) => {
          if (request.url().endsWith("/ipc/native_canvas")) paints++;
        });
        await p.mouse.move(center.x, center.y);
        await p.keyboard.down("Space");
        await p.mouse.down();
        for (const [dx, dy] of [
          [130, 75],
          [-130, -70],
          [132, -70],
          [-118, 70],
          [0, 0],
        ]) {
          await p.mouse.move(center.x + dx, center.y + dy, { steps: 10 });
        }
        await p.mouse.up();
        await p.keyboard.up("Space");
        await gpu.waitFor();
        const initial = await p.evaluate(
          () => document.querySelector('[data-canvas="page"]').getScreenCTM().f,
        );
        const wheelTo = async (delta) => {
          await p.evaluate(() => {
            window.wheelDelta = null;
            window.addEventListener("wheel", (e) => (window.wheelDelta = e.deltaY), { once: true });
          });
          const before = await p.evaluate(() => window.panStats.path.length);
          await p.mouse.wheel(0, delta);
          await p.waitForFunction(() => window.wheelDelta !== null);
          const dy = await p.evaluate(() => window.wheelDelta);
          const end = delta > 0 ? initial - dy : initial;
          // 浏览器注入滚轮在高像素密度下的换算不同，以实际事件的 CSS 像素为准。
          await p.waitForFunction(
            (y) =>
              Math.abs(document.querySelector('[data-canvas="page"]').getScreenCTM().f - y) < 0.1,
            end,
          );
          const path = await p.evaluate(
            (i) => window.panStats.path.slice(i).map(([, y]) => y),
            before,
          );
          const middle = new Set(
            path.filter(
              (y) => (end - y) * Math.sign(-delta) > 0.1 && Math.abs(end - y) < Math.abs(dy) - 0.1,
            ),
          );
          assert(middle.size >= 2, "大步滚动需要连续的中间位置 " + JSON.stringify(path));
          return middle.size;
        };
        const down = await wheelTo(120);
        const up = await wheelTo(-120);
        for (let i = 0; i < 4; i++) {
          await p.mouse.wheel(0, 84);
          await p.mouse.wheel(0, -84);
        }
        await p.waitForFunction(() => window.panStats.frames >= 40);
        // 让最后一次折返和缓冲换帧也进入采样范围。
        await p.evaluate(
          () =>
            new Promise((resolve) => {
              const start = performance.now();
              const wait = (now) => (now - start < 180 ? requestAnimationFrame(wait) : resolve());
              requestAnimationFrame(wait);
            }),
        );
        await gpu.waitFor();
        const stats = await p.evaluate(() => {
          window.panStats.done = true;
          return window.panStats;
        });
        const { path, ...report } = stats;
        console.log({ dpr, paints, down, up, ...report });
        assert.equal(paints, 0, "整页缓冲随纸面移动，纯平移不应重新取图");
        const xs = path.map(([x]) => x);
        assert(
          Math.max(...xs) - Math.min(...xs) >= 210 && new Set(xs).size >= 12,
          "往复拖拽缺少中间位置",
        );
        assert.equal(stats.hidden, 0);
        assert.equal(stats.wrong, 0);
        // 缓冲读回无法检查最终合成。给纸面另加一个中心标记，在第二次起拖、折返和松手时
        // 用屏幕像素对照 GPU 矩形与标记，避免二者同时停在旧坐标造成误判。
        await p.locator('[data-canvas="page"]').evaluate((paper, { x, y }) => {
          const mark = document.createElementNS(paper.namespaceURI, "rect");
          for (const [key, value] of Object.entries({
            x: x + 55, y: y + 27, width: 10, height: 10, fill: "#00ff00", "pointer-events": "none",
          })) mark.setAttribute(key, String(value));
          paper.append(mark);
        }, { x, y });
        const clip = { x: Math.floor(center.x) - 250, y: Math.floor(center.y) - 160, width: 500, height: 320 };
        await p.mouse.move(center.x, center.y);
        await p.keyboard.down("Space");
        await p.mouse.down();
        for (const [dx, dy] of [[125, 70], [-125, -70], [110, -60], [0, 0]]) {
          await p.mouse.move(center.x + dx, center.y + dy, { steps: 5 });
          if (!dx) {
            await p.mouse.up();
            await p.keyboard.up("Space");
          }
          const png = await p.screenshot({ clip, scale: "css" });
          const [shape, mark] = await p.evaluate(async (data) => {
            const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
            const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
            const { width, height } = image;
            const ctx = new OffscreenCanvas(width, height).getContext("2d");
            ctx.drawImage(image, 0, 0);
            image.close();
            const rgba = ctx.getImageData(0, 0, width, height).data;
            const boxes = [[width, height, -1, -1], [width, height, -1, -1]];
            // 保留选区与浮条。用矩形的宽色带辨认图形，排除工具栏里的同色小样。
            for (let y = 0; y < height; y++) {
              let left = width, right = -1, count = 0;
              for (let x = 0; x < width; x++) {
                const i = (y * width + x) * 4;
                const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
                if (r === 255 && g === 204 && b === 153) {
                  left = Math.min(left, x);
                  right = x;
                  count++;
                } else if (r === 0 && g === 255 && b === 0) {
                  const mark = boxes[1];
                  mark[0] = Math.min(mark[0], x);
                  mark[1] = Math.min(mark[1], y);
                  mark[2] = Math.max(mark[2], x);
                  mark[3] = y;
                }
              }
              if (count >= 32) {
                const shape = boxes[0];
                shape[0] = Math.min(shape[0], left);
                shape[1] = Math.min(shape[1], y);
                shape[2] = Math.max(shape[2], right);
                shape[3] = y;
              }
            }
            return boxes.map(([l, t, r, b]) => r < l ? null : [(l + r) / 2, (t + b) / 2]);
          }, png.toString("base64"));
          assert(shape && mark, "纸面或图形消失");
          assert(Math.hypot(mark[0] - 250 - dx, mark[1] - 160 - dy) < 3, JSON.stringify({ mark, dx, dy }));
          assert(Math.hypot(mark[0] - shape[0], mark[1] - shape[1]) < 2, JSON.stringify({ shape, mark }));
        }
        assert.equal(paints, 0, "二次起拖不应重新取图");
        // 用八分之一页避免触及滚动边界。Shift 转向后应取宽度，往返时两轴都精确归位。
        for (const shiftKey of [false, true]) {
          for (const deltaY of [0.125, -0.125]) {
            const goal = await p.evaluate(({ shiftKey, deltaY }) => {
              const viewport = document.querySelector("[data-canvas-viewport]");
              const before = document.querySelector('[data-canvas="page"]').getScreenCTM();
              viewport.dispatchEvent(new WheelEvent("wheel", {
                deltaY, shiftKey, deltaMode: WheelEvent.DOM_DELTA_PAGE, cancelable: true,
              }));
              return {
                x: before.e - (shiftKey ? viewport.clientWidth * deltaY : 0),
                y: before.f - (shiftKey ? 0 : viewport.clientHeight * deltaY),
              };
            }, { shiftKey, deltaY });
            await p.waitForFunction(({ x, y }) => {
              const m = document.querySelector('[data-canvas="page"]').getScreenCTM();
              return Math.abs(m.e - x) < 0.05 && Math.abs(m.f - y) < 0.05;
            }, goal);
          }
        }
        // 测试页模拟同尺寸窗口跨屏，记录真实 GPU 缓冲和纸面坐标，不改变操作系统显示设置。
        const readPaper = () => p.locator('[data-canvas="page"]').evaluate((paper) => {
          const { a, d, e, f } = paper.getScreenCTM();
          return [a, d, e, f];
        });
        const before = await readPaper();
        const originalWidth = await gpu.evaluate((c) => c.width);
        for (const ratio of [1.5, dpr === 1 ? 2 : 1, dpr]) {
          const painted = p.waitForResponse((r) => r.url().endsWith("/ipc/native_canvas") && r.ok());
          await p.evaluate((next) => {
            Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: next });
            window.dispatchEvent(new Event("resize"));
          }, ratio);
          await painted;
          await gpu.waitFor();
          const actualWidth = await gpu.evaluate((c) => c.width);
          assert(Math.abs(actualWidth - originalWidth * ratio / dpr) <= 4,
            "像素密度变化时应重建像素缓冲");
          assert.deepEqual(await readPaper(), before);
        }
        console.log("同尺寸窗口切换像素比再返回", dpr, "纸面与画布通过");
        assert.deepEqual(errors, []);
        await p.close();
      }
    },
    undefined,
    120000,
  );
} finally {
  await browser.close();
}
