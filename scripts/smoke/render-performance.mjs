import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { checkSceneTimings } from "../performanceLimits.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const large = process.env.EM_LARGE === "1";
const side = large ? 400 : Number(process.env.EM_GRID ?? 50);
assert(Number.isInteger(side) && side >= 25 && side <= 400);
const root = mkdtempSync(join(tmpdir(), "em-render-"));
const db = join(root, "render.db");
const rows = large ? 250 : Number(process.env.EM_ROWS ?? side);
assert(Number.isInteger(rows) && rows >= 25 && rows <= 400);
const count = side * rows;
assert(count <= 100000);
const baseline = process.env.EM_BASELINE === "1";
const gate = process.env.EM_PERF_GATE === "1";
if (gate)
  assert(!large && !baseline && count === 5000 && process.env.EM_SNAP === "1", "性能验收参数不符");
const metrics = { count };
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  // 从当前版本生成合法模型，联调桥退出后只批量写入临时测试库。
  await withBridge(db, async (call) => {
    await call("doc_new", { title: "大图回归" });
    const page = await call("element_insert", {
      shape: "rectangle",
      x: 20,
      y: 20,
      width: 96,
      height: 48,
      zoom: 1,
    });
    await call("text_commit", { id: page.selection.ids[0], content: "步骤", zoom: 1 });
  });
  execFileSync("python3", [
    "-c",
    `
import sys,json,sqlite3,copy
n=int(sys.argv[2])
rows=int(sys.argv[3])
with sqlite3.connect(sys.argv[1]) as db:
    proto=json.loads(db.execute("select content from pages").fetchone()[0])[0]
    shapes=[]
    for i in range(n*rows):
        e=copy.deepcopy(proto)
        e['base'].update(id=f"{i+1:032x}",x=20+(i%n)*144,y=20+(i//n)*90,shape_number=101+i)
        e['text']['content']="步骤 "+str(i+1)
        shapes.append(e)
    db.execute("update pages set content=?,width=?,height=?",(json.dumps(shapes),144*n,90*rows))
`,
    db,
    String(side),
    String(rows),
  ]);
  await withBridge(
    db,
    async (call, url, _crash, pid) => {
      const memory = () => {
        if (process.platform === "win32") return undefined;
        const kb = Number(execFileSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }));
        assert(kb > 0);
        return +(kb / 1024).toFixed(1);
      };
      const native = process.env.EM_NATIVE === "1";
      if (!native && !baseline) await useSvgFixture(call);
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
      p.setDefaultTimeout(large ? 90000 : 15000);
      let restores = 0;
      let opens = 0;
      p.on("request", (request) => {
        if (request.url().endsWith("/ipc/doc_restore")) restores++;
        if (request.url().endsWith("/ipc/doc_open")) opens++;
      });
      const restoreStart = performance.now();
      p.on("response", (response) => {
        if (!response.url().endsWith("/ipc/doc_restore")) return;
        const length = Number(response.headers()["content-length"]);
        if (length > 0) metrics.restoreBytes = length;
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      const tab = p.getByRole("tab", { name: "大图回归", exact: true });
      // 按浏览器绘制帧采样，避免定位器重试间隔给首屏计时附加约半秒。
      await p.waitForFunction(() =>
        document.querySelector('[data-doc-id][aria-label="大图回归"]')?.getClientRects().length,
      );
      assert(await tab.isVisible());
      metrics.startupMs = Math.round(performance.now() - restoreStart);
      const start = performance.now();
      let paints = 0;
      p.on("request", (request) => {
        if (request.url().endsWith("/native_canvas")) paints++;
      });
      const ready = () => p.waitForFunction(() =>
        !!document.querySelector('canvas[data-native-canvas="gpu"][data-current="true"]')?.getClientRects().length,
      );
      if (native) {
        await p.evaluate(() => {
          window.peakSvg = 0;
          const observer = new MutationObserver(() => {
            window.peakSvg = Math.max(window.peakSvg,
              document.querySelectorAll('[data-canvas="content"] g[data-element-id]').length);
          });
          observer.observe(document.body,{subtree:true,childList:true});
          window.stopSampling = () => observer.disconnect();
        });
      }
      await tab.click();
      const selector = '[data-canvas="content"] g[data-element-id]';
      const nodes = p.locator(selector);
      if (native) await ready();
      else await p.waitForFunction((css) => document.querySelector(css) !== null, selector);
      const painted = () =>
        p.evaluate(
          () =>
            new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true)))),
        );
      await painted();
      metrics.openMs = Math.round(performance.now() - start);
      metrics.startToOverviewMs = Math.round(performance.now() - restoreStart);
      metrics.overviewMounted = await nodes.count();
      metrics.overviewBridgeRssMiB = memory();
      if (native) {
        metrics.peakSvg = await p.evaluate(() => {
          window.stopSampling();
          return window.peakSvg;
        });
      }
      if (!baseline) assert.deepEqual({restores, opens}, {restores: 1, opens: 0});
      const slider = p.locator("input.status-zoom");
      const percent = await slider.inputValue();
      if (percent !== "100") {
        const loaded = p.waitForResponse((r) =>
          r.url().endsWith(baseline ? "/scene_get" : "/scene_interaction"),
        );
        await p
          .getByRole("button", { name: await slider.getAttribute("aria-label"), exact: true })
          .filter({ hasText: percent + "%" })
          .click();
        await p.getByText("100%", { exact: true }).last().click();
        await (await loaded).finished();
        await painted();
      }
      assert.equal(await slider.inputValue(), "100");
      if (native) await ready();
      metrics.mounted = await nodes.count();
      if (native) {
        assert.equal(metrics.overviewMounted, 0);
        assert.equal(metrics.mounted, 0);
        assert(paints > 0);
      }
      const beforeHover = paints;
      const viewport = p.locator("[data-canvas-viewport]");
      // GPU 模式不再挂载图形 DOM。通过夹具的网格位置取样，再由引擎核对命中。
      const centerId = async () => {
        if (native) {
          const pt = await viewport.evaluate((el) => {
            const page = el.querySelector('[data-canvas="page"]');
            const m = page.getScreenCTM();
            const rect = el.getBoundingClientRect();
            const center = new DOMPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            ).matrixTransform(m.inverse());
            const u = Math.round((center.x - 68) / 144) * 144 + 68,
              v = Math.round((center.y - 44) / 90) * 90 + 44;
            const { x, y } = new DOMPoint(u, v).matrixTransform(m);
            return { x, y, u, v, origin: page.getBoundingClientRect().left };
          });
          const id = await call("scene_hit", { x: pt.u, y: pt.v, zoom: 1, additive: false });
          assert(id);
          return { ...pt, id };
        }
        return viewport.evaluate((el) => {
          const { left, top, width, height } = el.getBoundingClientRect();
          const bounds = el.querySelector('[data-canvas="page"]').getBoundingClientRect();
          for (const g of el.querySelectorAll('[data-canvas="content"] g[data-element-id]')) {
            const r = g.getBoundingClientRect();
            if (
              r.x > left + width / 4 &&
              r.x < left + width * 0.68 &&
              r.y > top + height / 4 &&
              r.y < top + height * 0.68
            )
              return {
                id: g.dataset.elementId,
                x: r.x + r.width / 2,
                y: r.y + r.height / 2,
                origin: bounds.left,
              };
          }
        });
      };
      const before = await centerId();
      assert(before, "viewport is empty");
      await p.mouse.move(before.x, before.y);
      if (!baseline) {
        const hover = p.locator('[data-canvas="hover-guides"] line');
        await hover.first().waitFor({ state: "attached" });
        assert.equal(await hover.count(), 4, "网格内部四个方向都应有短线");
        const samples = [];
        for (let i = 0; i < 11; i++) {
          const start = performance.now();
          const lines = await call("hover_guides", { id: before.id });
          samples.push(performance.now() - start);
          assert.equal(lines.length, 4);
          assert(
            lines.every(
              ([a, b]) =>
                (a.x === b.x && Math.abs(a.y - b.y) === 42) ||
                (a.y === b.y && Math.abs(a.x - b.x) === 48),
            ),
            "提示线应停在最近的相邻图形边界",
          );
        }
        metrics.hoverMedianMs = +samples.sort((a, b) => a - b)[5].toFixed(2);
      }
      if (native) {
        await painted();
        assert.equal(await p.locator("[data-renderer]").getAttribute("data-renderer"), "gpu");
        assert.equal(paints, beforeHover);
      }
      await p.evaluate(() => {
        const page = document.querySelector('[data-canvas="page"]');
        const frames = [];
        const sample = t => {
          frames.push([t, page.getBoundingClientRect().left]);
          if (frames.length < 120) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        window.finishPan = () => {
          const gaps = [];
          for (let i = 1; i < frames.length; i++) {
            if (frames[i][1] !== frames[i-1][1]) gaps.push(frames[i][0] - frames[i-1][0]);
          }
          return gaps;
        };
        return new Promise(done => requestAnimationFrame(() => done()));
      });
      await p.mouse.wheel(1650, 1120);
      await p.waitForFunction(
        (x) => document.querySelector('[data-canvas="page"]').getBoundingClientRect().left !== x,
        before.origin,
      );
      await painted();
      await p.mouse.move(120, 120);
      if (!baseline) await p.locator('[data-canvas="hover-guides"]').waitFor({ state: "hidden" });
      await painted();
      // 先等滚轮插值结束，再量图元的屏幕坐标。高刷屏上的两帧可能只过去 16 ms。
      await p.waitForFunction(() => {
        const page = document.querySelector('[data-canvas="page"]');
        const { left, top } = page.getBoundingClientRect();
        const prev = window.panSample;
        const still = prev && left === prev.left && top === prev.top ? prev.still + 1 : 0;
        window.panSample = { left, top, still };
        return still >= 3;
      });
      if (native) await ready();
      const gaps = await p.evaluate(() => window.finishPan());
      metrics.panFrames = gaps.length;
      metrics.panP95Ms = +gaps.sort((a,b) => a-b)[Math.ceil(gaps.length * 0.95) - 1]?.toFixed(2);
      assert(gaps.length > 0 && Number.isFinite(metrics.panP95Ms));
      const hit = await centerId();
      assert(hit && hit.id !== before.id);
      if (!baseline) {
        assert(metrics.mounted < count / 2);

        assert.equal(
          await nodes.evaluateAll(
            (list, id) => list.some((e) => e.dataset.elementId === id),
            before.id,
          ),
          false,
        );
      }
      let restored;
      {
        // 用真实指针走拾取、开拖、预览、松手、撤销。直接 IPC 的测量不包含这些耗时。
        const response = (command) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + command));
        const node = p.locator('[data-canvas="content"] g[data-element-id="' + hit.id + '"]');
        const left = async () => {
          if (!native) return node.evaluate((e) => e.getBoundingClientRect().left);
          await ready();
          assert.equal(await nodes.count(), 0);
          return p.locator("canvas[data-native-canvas]").evaluate((el, hit) => {
            const rect = el.getBoundingClientRect();
            const ctx = el.getContext("2d");
            const k = el.width / rect.width;
            const x = Math.round((hit.x - rect.x) * k);
            const y = Math.round((hit.y - rect.y + 10) * k);
            const row = ctx.getImageData(x - 65, y, 90, 1).data;
            for (let j = 0; j < 90; j++) if (row[j * 4 + 3] > 10) return j;
            throw Error("图元没有出现在预期的像素区域");
          }, hit);
        };
        const startX = await left();
        await p.mouse.move(hit.x, hit.y);
        const pick = response(baseline ? "selection_pick" : "scene_interaction");
        const press = performance.now();
        await p.mouse.down();
        assert.deepEqual((await (await pick).json()).selection.ids, [hit.id]);
        await painted();
        metrics.pickMs = Math.round(performance.now() - press);
        const frameCommand = baseline ? "gesture_update" : "gesture_frame";
        const first = response(frameCommand);
        const opening = response(baseline ? "gesture_begin" : "scene_interaction");
        const down = performance.now();
        await p.mouse.move(hit.x + 25, hit.y + 20, { steps: 3 });
        const opened = await (await opening).json();
        if (!baseline) assert.deepEqual(opened.items, []);
        const delta = await (await first).json();
        assert(delta.items.some((item) => item.id === hit.id));
        await painted();
        metrics.firstFrameMs = Math.round(performance.now() - down);
        const changed = response(frameCommand);
        await p.mouse.move(hit.x + 45, hit.y + 25, { steps: 5 });
        await (await changed).finished();
        await painted();
        if (baseline) {
          assert((await left()) > startX + 10, "拖动时内容层没有刷新");
        } else {
          const preview = p.locator('[data-move-preview] [data-moving-id="' + hit.id + '"]');
          const box = await preview.boundingBox();
          assert(box && box.x + box.width / 2 > hit.x + 10, "拖动时落点预览没有刷新");
          assert(Math.abs((await left()) - startX) < 2, "落位前原图不应移动");
        }
        const end = response(baseline ? "gesture_end" : "scene_interaction");
        const release = performance.now();
        await p.mouse.up();
        const settled = await (await end).json();
        if (!baseline) {
          assert.equal(settled.items.length, 1);
          assert(settled.scene_key);
          assert.equal(settled.history.undo.length, 1);
        }
        await painted();
        metrics.releaseMs = Math.round(performance.now() - release);
        assert((await left()) > startX + 30, "收尾丢失位移");
        assert.equal(await p.locator("[data-move-preview]").count(), 0);
        const undoStart = performance.now();
        const undo = response(baseline ? "undo" : "scene_interaction");
        await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
        restored = await (await undo).json();
        if (!baseline) {
          assert.equal(restored.items.length, 1);
          assert.equal(restored.history.redo.length, 1);
        }
        await painted();
        assert(Math.abs((await left()) - startX) < 1, "撤销后位置错误");
        metrics.undoMs = Math.round(performance.now() - undoStart);
        if (native) {
          await ready();
          metrics.nativeRequests = paints;
        }
        metrics.pointerDragUndo = true;
      }
      // 十万项直接复用撤销后的场景基准，避免辅助测量本身反复创建整页副本。
      const zoom = 1;
      let original, fullSceneMs, begin;
      if (large && !baseline) {
        original = restored.items.find(i => i.id === hit.id);
        assert(original && restored.scene_key);
        const interact = (kind, request) => call("scene_interaction", {
          key: restored.scene_key, doc_id: restored.doc_id, page_id: restored.page_id,
          action: { kind, request },
        });
        const point = { x: original.x + 48, y: original.y + 24, zoom };
        const picked = await interact("pick", { ...point, additive: false });
        assert.deepEqual(picked.selection.ids, [hit.id]);
        const opening = await interact("begin", { kind: { kind: "move" }, ...point });
        begin = { gesture_token: opening.token };
      } else {
        const fullStart = performance.now();
        const page = await call("scene_get", { zoom });
        fullSceneMs = performance.now() - fullStart;
        metrics.fullSceneMs = Math.round(fullSceneMs);
        original = page.items.find((i) => i.id === hit.id);
        assert.equal(page.items.length, count);
        assert(original);
        await call("selection_set", { ids: [hit.id], zoom });
        begin = await call("gesture_begin", {
          kind: { kind: "move" },
          x: original.x,
          y: original.y,
          zoom,
        });
      }
      const times = [];
      const snapping = process.env.EM_SNAP === "1";
      metrics.snap = snapping;
      const offset = large && !baseline;
      const iterations = baseline ? 14 : 42;
      for (let i = 1; i <= iterations; i++) {
        const req = {
          x: original.x + i + (offset ? 48 : 0),
          y: original.y + i + (offset ? 24 : 0),
          zoom, shift: false, snap: snapping,
        };
        const t = performance.now();
        const frame = begin.gesture_token
          ? await call("gesture_frame", { token: begin.gesture_token, point: req })
          : await call("gesture_update", req);
        const elapsed = performance.now() - t;
        if (i > 2) times.push(elapsed);
        if (i === iterations) {
          metrics.frameBytes = Buffer.byteLength(JSON.stringify(frame));
          metrics.frameItems = frame.items.length;
          const x = frame.items.find((e) => e.id === hit.id).x;
          if (snapping) assert(Math.abs(x - original.x - i) <= 8);
          else assert.equal(x, original.x + i);
        }
      }
      times.sort((a, b) => a - b);
      const middle = Math.floor(times.length / 2);
      const roundTripMedianMs = (times[middle] + times[times.length - middle - 1]) / 2;
      metrics.roundTripMedianMs = +roundTripMedianMs.toFixed(2);
      metrics.samples = times.length;
      metrics.roundTripP95Ms = +times[Math.ceil(times.length * 0.95) - 1].toFixed(2);
      metrics.dragBridgeRssMiB = memory();
      if (large && !baseline) {
        const cancelled = await call("scene_interaction", {
          key: begin.gesture_token, doc_id: restored.doc_id, page_id: restored.page_id,
          action: { kind: "cancel", request: { zoom } },
        });
        assert(cancelled);
      } else {
        await call("gesture_cancel", { zoom });
      }

      if (!baseline) {
        assert.equal(metrics.frameItems, 1);
        assert(metrics.frameBytes < 50000);
      }
      assert.deepEqual(errors, []);
      console.log(JSON.stringify(metrics));
      if (gate) checkSceneTimings({ count, snap: snapping, fullSceneMs, roundTripMedianMs });
      await p.close();
    },
    undefined,
    large ? 180000 : 60000,
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
