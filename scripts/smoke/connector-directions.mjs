import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const undo = process.platform === "darwin" ? "Meta+z" : "Control+z";
try {
  for (const locale of ["zh-CN", "zh-TW", "en"])
    for (const width of [1100, 1454]) {
      await withBridge(":memory:", async (call, url) => {
        if (!native) await useSvgFixture(call);
        const title = "四向出线";
        const doc = await call("doc_new", { title });
        const x = doc.page.width / 2,
          y = doc.page.height / 2;
        await call("element_insert", {
          shape: "rectangle",
          x: x - 50,
          y: y - 40,
          width: 100,
          height: 80,
          exact: true,
          zoom: 1,
        });
        const p = await browser.newPage({ locale, viewport: { width, height: 902 } });
        p.setDefaultTimeout(6000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        await p.goto(url);
        await p.getByRole("tab", { name: title, exact: true }).click();
        const page = p.locator('[data-canvas="page"]');
        await page.waitFor();
        if (native)
          await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
        const center = await page.evaluate(
          (el, [x, y]) => {
            const pt = new DOMPoint(x, y).matrixTransform(el.getScreenCTM());
            return [pt.x, pt.y];
          },
          [x, y],
        );
        const response = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
        const revert = async () => {
          const done = response("undo");
          await p.keyboard.press(undo);
          return (await done).json();
        };
        const dirs = [
          [0, -1],
          [1, 0],
          [0, 1],
          [-1, 0],
        ];
        for (const [index, [dx, dy]] of dirs.entries()) {
          await p.mouse.move(...center);
          const check = (line) => {
            const [a, b] = line.ends;
            assert.equal(a.x, x + dx * 50);
            assert.equal(a.y, y + dy * 40);
            assert((b.x - a.x) * dx + (b.y - a.y) * dy > 20);
            assert(Math.abs((b.x - a.x) * dy - (b.y - a.y) * dx) < 1e-6);
            assert.equal(line.path.split("L").length, 2);
            // 三角形尖端必须与线尾重合，底边中点在来线方向。
            const [tx, ty, x1, y1, x2, y2] = line.marker_path.match(/-?[\d.]+/g).map(Number);
            assert(Math.hypot(tx + line.x - b.x, ty + line.y - b.y) < 0.01);
            assert(Math.abs(tx - (x1 + x2) / 2 - 6 * dx) < 0.01);
            assert(Math.abs(ty - (y1 + y2) / 2 - 6 * dy) < 0.01);
          };
          const drag = async (handle, distance, offset) => {
            const loc = p.locator(handle);
            await loc.hover();
            const box = await loc.boundingBox();
            const sx = box.x + box.width / 2,
              sy = box.y + box.height / 2;
            await p.mouse.move(sx, sy);
            const started = response("gesture_begin");
            await p.mouse.down();
            await p.mouse.move(sx + dx * 15, sy + dy * 15);
            await (await started).finished();
            await p.mouse.move(sx + distance * dx + offset * dy, sy + distance * dy - offset * dx, {
              steps: 4,
            });
            await p.waitForFunction(
              ([x, y]) => {
                const r = document.querySelector('[data-endpoint="1"]')?.getBoundingClientRect();
                return r && Math.hypot(r.x + r.width / 2 - x, r.y + r.height / 2 - y) < 2;
              },
              [sx + distance * dx, sy + distance * dy],
            );
            const line = (await call("scene_get", { zoom: 1 })).items.at(-1);
            check(line);
            const ended = response("gesture_end");
            await p.mouse.up();
            const result = (await (await ended).json()).items.at(-1);
            check(result);
            // 非整数缩放时按下和松开帧的浮点精度不同，误差须小于路径输出的最小单位。
            const a = line.ends[1],
              b = result.ends[1];
            assert(
              Math.hypot(a.x - b.x, a.y - b.y) < 0.001,
              JSON.stringify({ index, handle, a, b, sx, sy }),
            );
            return result;
          };
          // 窄窗口缩短行程，避免触发边缘自动平移，确保两帧使用同一个文档坐标系。
          const initial = await drag(
            '[data-glue="' + index + '"]',
            width === 1100 ? 40 : 132,
            -2.4,
          );
          const extended = await drag('[data-endpoint="1"]', width === 1100 ? 22 : 40, 3.3);
          assert.notDeepEqual(initial.ends, extended.ends);
          assert.deepEqual((await revert()).items.at(-1).ends, initial.ends);
          assert.equal((await revert()).items.length, 1);
        }
        assert.deepEqual(errors, []);
        await p.close();
        console.log("四向新建、重拖、箭头、撤销通过", native ? "GPU" : "SVG", locale, width);
      });
    }
} finally {
  await browser.close();
}
