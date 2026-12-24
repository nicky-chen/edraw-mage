import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-route-"));
const native = process.env.EM_NATIVE === "1";
const browser = await launchSmokeBrowser();
const paths = (scene) => scene.items.filter((e) => e.kind === "connector")
  .map(({ id, x, y, ends, path, marker_path, raw_text, text_box }) =>
    ({ id, x, y, ends, path, marker_path, raw_text, text_box }));
const node = (scene, text) => scene.items.find((e) => e.raw_text === text);
const zoom = 1;
async function check(large) {
  const db = join(root, large ? "large.db" : "flow.db");
  const expected = await withBridge(db, async (call, url) => {
    const title = "流程图移动回归";
    let state = await call("doc_new_from_template", { template: "order", title, zoom });
    if (large) {
      // 13 组独立的图，超过轻量手势和局部连线索引的两个门槛。
      for (let i = 1; i <= 12; i++) {
        state = await call("template_insert", { template: "order", at: { x: 297.5 + (i % 5) * 680, y: 421 + Math.floor(i / 5) * 900 }, zoom });
      }
      assert.equal(state.items.length, 208);
      assert.equal(paths(state).length, 104);
    }
    async function place(text, x, y) {
      const e = node(state, text);
      await call("selection_set", { ids: [e.id], zoom });
      await call("gesture_begin", { kind: { kind: "move" }, x: e.x, y: e.y, zoom });
      state = await call("gesture_end", { x, y, zoom, shift: false, snap: false });
    }
    await place("在线支付", 350.7, 449);
    await place("仓库拣货", 90.3, 314.6);
    await place("通知客户预计发货时间", 350.7, 314.6);
    const before = paths(state);
    const pay = node(state, "在线支付");
    const pick = node(state, "仓库拣货");
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1540, height: 1220 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    if (!native) await useSvgFixture(call);
    await p.goto(url);
    await p.locator('[data-doc-id="' + state.doc.id + '"]').click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    const gpu = p.locator('canvas[data-native-canvas="gpu"][data-current="true"]');
    if (native) {
      await gpu.waitFor();
    }
    const xy = (x, y) => page.evaluate((n, [a, b]) => {
      const pt = new DOMPoint(a, b).matrixTransform(n.getScreenCTM());
      return [pt.x, pt.y];
    }, [x, y]);
    const response = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
    const finish = (kind) => large
      ? p.waitForResponse((r) => r.url().endsWith("/ipc/scene_interaction") &&
          r.request().postDataJSON().req.action.kind === kind)
      : response("gesture_" + kind);
    const merge = (frame) => {
      if (!large) return frame;
      assert(frame && frame.items.length < 16, "大图拖动只应返回局部变化");
      const updates = new Map(frame.items.map((e) => [e.id, e]));
      return { ...frame, items: state.items.map((e) => updates.get(e.id) ?? e) };
    };
    // WebKit 的指针事件按整数 CSS 像素上报。缩小到 23% 时，1px 已超过 4pt。
    // 从 SVG 变换独立还原拖动量，保留 0.01pt 的布局子像素舍入余量。
    await page.evaluate((svg) => {
      const capture = (event) => {
        const pt = new DOMPoint(event.clientX, event.clientY).matrixTransform(svg.getScreenCTM().inverse());
        (window.routeDragPoints ??= {})[event.type] = [pt.x, pt.y];
      };
      document.addEventListener("pointerdown", capture, true);
      document.addEventListener("pointerup", capture, true);
    });
    const drag = async () => {
      await p.mouse.move(...await xy(pay.x + 45, pay.y + 22));
      await p.mouse.down();
      await p.keyboard.down("Alt");
      const finalFrame = p.waitForResponse((r) => r.url().endsWith("/ipc/gesture_frame") &&
        Math.abs(r.request().postDataJSON().req.point.x - 149.3) < 1.5);
      await p.mouse.move(...await xy(104.3 + 45, 449 + 22), { steps: 6 });
      const frame = await (await finalFrame).json();
      const changed = paths(frame).filter(item => {
        const old = before.find(prev => prev.id === item.id);
        return old.path !== item.path || JSON.stringify(old.ends) !== JSON.stringify(item.ends);
      });
      assert(changed.length >= 2);
      await p.locator("[data-move-preview]").waitFor();
      await p.waitForFunction((lines) => lines.every(({ id, path }) => {
        const g = document.querySelector('[data-route-preview="' + id + '"]');
        return g && !g.closest("[data-move-preview]") &&
          [...g.querySelectorAll("path")].some(el => el.getAttribute("d") === path);
      }), changed);
      return paths(merge(frame));
    };
    await drag();
    const cancelled = finish("cancel");
    await p.keyboard.press("Escape");
    await p.mouse.up();
    await p.keyboard.up("Alt");
    assert.deepEqual(paths(merge(await (await cancelled).json())), before);
    await p.locator("[data-move-preview]").waitFor({ state: "detached" });
    assert.equal(await p.locator("[data-route-preview]").count(), 0);
    const preview = await drag();
    const shot = async (phase) => {
      if (process.env.EM_SHOTS) await page.screenshot({
        path: join(process.env.EM_SHOTS, (native ? "gpu-" : "svg-") + (large ? "large-" : "") + phase + ".png"),
      });
    };
    await shot("rerouting");
    const released = finish("end");
    await p.mouse.up();
    await p.keyboard.up("Alt");
    const after = merge(await (await released).json());
    assert.equal(after.history.undo.length, state.history.undo.length + 1);
    assert.equal(after.history.undo[0].count, 1);
    const moved = node(after, "在线支付");
    const [start, end] = await p.evaluate(() => [window.routeDragPoints.pointerdown, window.routeDragPoints.pointerup]);
    assert(Math.abs(moved.x - pay.x - (end[0] - start[0])) < 0.01);
    assert(Math.abs(moved.y - pay.y - (end[1] - start[1])) < 0.01);
    const [actualX, actualY] = await xy(moved.x, moved.y);
    const [targetX, targetY] = await xy(104.3, 449);
    assert(Math.hypot(actualX - targetX, actualY - targetY) < 1, "落点与目标相差不到一个屏幕像素");
    const lines = paths(after);
    assert.deepEqual(preview, lines, "松手不能改变预览的端口、路径、箭头指向或标注");
    await p.locator("[data-route-preview]").first().waitFor({ state: "detached" });
    if (native) await gpu.waitFor();
    await shot("routed");
    assert.deepEqual(lines.map((e) => e.id), before.map((e) => e.id));
    const up = lines.find(({ ends: [a,b] }) =>
      Math.abs(a.y - moved.y) < 0.01 && Math.abs(b.y - pick.y - pick.height) < 0.01);
    assert(up && up.ends[0].y > up.ends[1].y);
    assert.equal(up.path.split("L").length, 4);
    assert.equal(node(after, "到货后").path.split("L").length, 2);
    const notice = node(after, "到货后").ends[1];
    const delivery = node(after, "物流配送");
    const outgoing = lines.find(({ ends: [a, b] }) =>
      Math.abs(a.x - pick.x - pick.width) < 0.01 &&
      Math.abs(b.x - delivery.x - delivery.width) < 0.01);
    assert(outgoing && outgoing.ends[0].y - notice.y >= 12, "进线与出线分开");
    assert.equal(outgoing.path.split("L").length, 4);
    const branch = node(after, "是");
    assert.equal(branch.path.split("L").length, 4);
    assert(Math.abs(branch.ends[1].x - moved.x) < 0.01, "从左侧进入支付，给拣货方向留出空间");
    if (large) assert.deepEqual(lines.slice(8), before.slice(8), "其余十二组订单的路线保持不变");
    const undo = response("undo");
    await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
    assert.deepEqual(paths(await (await undo).json()), before);
    const redo = response("redo");
    await p.keyboard.press(process.platform === "darwin" ? "Meta+Shift+z" : "Control+Shift+z");
    assert.deepEqual(paths(await (await redo).json()), lines);
    if (native) await gpu.waitFor();
    assert.deepEqual(errors, []);
    await p.close();
    return lines;
  });
  await withBridge(db, async (call) => {
    assert.deepEqual(paths(await call("doc_restore", { zoom })), expected);
  });
  console.log(native ? "GPU" : "SVG", large ? 208 : 16, "流程图换位、取消、撤销、重做和重启恢复通过");
}
try {
  await check(false);
  await check(true);
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
