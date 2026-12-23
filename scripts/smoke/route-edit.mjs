import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-route-edit-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const zoom = 1;
let expected;
try {
  await withBridge(db, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const title = "直角连接线拖动";
    const doc = await call("doc_new", { title });
    const x = doc.page.width / 2,
      y = doc.page.height / 2;
    for (const dx of [-192, 120]) {
      await call("element_insert", {
        shape: "rectangle",
        x: x + dx,
        y: y - 22,
        width: 72,
        height: 44,
        exact: true,
        zoom,
      });
    }
    // 额外图形留在框外，区分部分选择和全选。
    const outside = (
      await call("element_insert", {
        shape: "rectangle",
        x: x - 36,
        y: y - 140,
        width: 72,
        height: 44,
        exact: true,
        zoom,
      })
    ).selection.ids[0];
    const start = { x: x - 120, y },
      end = { x: x + 120, y };
    const line = (await call("connector_insert", { start, end, connector: "orthogonal", zoom }))
      .selection.ids[0];
    await call("selection_set", { ids: [], zoom });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const xy = (dx, dy) =>
      page.evaluate(
        (node, [cx, cy]) => {
          const pt = new DOMPoint(cx, cy).matrixTransform(node.getScreenCTM());
          return [pt.x, pt.y];
        },
        [x + dx, y + dy],
      );
    const scene = () => call("scene_get", { zoom });
    const item = (s) => s.items.find((i) => i.id === line);
    const segments = p.locator("[data-route-index]:not([data-route-corner])");
    const corners = p.locator("[data-route-corner]");
    const response = (cmd) =>
      p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd), { timeout: 6000 });
    const key = async (keys, cmd) => {
      const received = response(cmd);
      await p.keyboard.press(keys);
      await received;
    };
    const drag = async (from, to, cancel = false) => {
      await p.mouse.move(...(await xy(...from)));
      await p.mouse.down();
      const begin = response("gesture_begin");
      await p.mouse.move(...(await xy(...to)), { steps: 5 });
      assert((await begin).ok());
      if (cancel) await key("Escape", "gesture_cancel");
      const done = cancel ? null : response("gesture_end");
      await p.mouse.up();
      if (done) assert((await done).ok());
      return scene();
    };
    const initial = await scene();
    const memberCount = async (count) =>
      p.waitForFunction(
        (n) => document.querySelectorAll("[data-selection-member]").length === n,
        count,
        { timeout: 3000 },
      );
    const click = async (dx, dy) => {
      const picked = response("selection_pick");
      await p.mouse.click(...(await xy(dx, dy)));
      await picked;
    };
    await p.mouse.move(...(await xy(-155, 0)));
    await p.locator("[data-hover-frame]").waitFor();
    await p.locator("[data-glue]").nth(3).waitFor();
    assert.equal(await p.locator("[data-glue] line").count(), 0);
    assert.equal(await p.locator("[data-glue] circle:last-child").count(), 4);
    assert.equal(await p.locator("[data-quick-add]").count(), 4);
    await click(-155, 0);
    await p.keyboard.down("Shift");
    await p.mouse.move(...(await xy(132, -44)));
    await p.mouse.down();
    await p.mouse.move(...(await xy(218, 48)), { steps: 6 });
    await p.locator("[data-marquee]").waitFor({ state: "attached" });
    await memberCount(2);
    const finish = response("gesture_end");
    await p.mouse.up();
    await finish;
    await p.keyboard.up("Shift");
    const tools = p.locator("[data-selection-tools]");
    await tools.waitFor();
    assert.deepEqual((await scene()).items, initial.items);
    assert.equal((await scene()).selection.ids.length, 2);
    await p.mouse.move(...(await xy(155, 0)));
    assert.equal(await p.locator("[data-glue],[data-quick-add]").count(), 0);
    await p.keyboard.down("Shift");
    await click(155, 0);
    await p.keyboard.up("Shift");
    await memberCount(0);
    assert.equal((await scene()).selection.ids.length, 1);
    const partial = await drag([-210, -48], [204, 48]);
    await memberCount(3);
    assert(!partial.selection.ids.includes(outside));
    assert.equal(await p.locator("path[data-selection-member]").count(), 1);
    assert.equal(await p.locator("[data-route-index]").count(), 0);
    const play = tools.getByRole("button", { name: "流向动效" });
    await play.click();
    await p.locator("[data-flow-head]").waitFor();
    assert.equal(await p.locator("[data-flow-head]").count(), 1);
    await play.click();
    await p.locator("[data-flow-head]").waitFor({ state: "detached" });
    const border = p.locator("[data-selection-border]");
    await border.waitFor();
    const top = partial.selection.geometry.bounds.min_y - y;
    for (const [dx, dy] of [
      [-156, 0],
      [33, 0],
      [57, top],
    ]) {
      const translated = await drag([dx, dy], [dx + 28, dy + 36]);
      assert.deepEqual(translated.selection.ids, partial.selection.ids);
      assert.deepEqual(
        translated.items.find((i) => i.id === outside),
        initial.items.find((i) => i.id === outside),
      );
      for (const [index, original] of [start, end].entries()) {
        const pt = item(translated).ends[index];
        assert(Math.abs(pt.x - original.x - 28) < 2 && Math.abs(pt.y - original.y - 36) < 2);
      }
      await key(mod + "+z", "undo");
      assert.deepEqual((await scene()).items, initial.items);
      await drag([-210, -48], [204, 48]);
      await memberCount(3);
    }
    await click(-224, 0);
    await memberCount(0);
    await p.mouse.move(...(await xy(-64, 0)));
    await p.locator('[data-connector-highlight="hover"]').waitFor({ state: "attached" });
    assert.equal(await segments.count(), 1);
    assert.deepEqual((await scene()).selection, initial.selection);
    await p.mouse.move(...(await xy(0, -70)));
    await segments.waitFor({ state: "hidden" });
    // 抓线身平移整条线，双方脱开，拖回两个端口附近仍保持自由。只有菱形调整线段。
    const detached = await drag([-64, 0], [-35, 86]);
    assert.deepEqual(detached.selection.bound_ends, [false, false]);
    assert.equal(item(detached).segments.length, 1);
    for (const [i, from] of [start, end].entries()) {
      assert(Math.abs(item(detached).ends[i].x - from.x - 29) < 1);
      assert(Math.abs(item(detached).ends[i].y - from.y - 86) < 1);
    }
    const reverted = await drag([-35, 86], [-12, 140], true);
    assert.deepEqual(item(reverted).ends, item(detached).ends);
    // 单独抓端点仍能接回，整线即使压回两个连接点也不会重连。
    const reconnected = await drag([-91, 86], [-120, 0]);
    assert.deepEqual(reconnected.selection.bound_ends, [true, false]);
    await key(mod + "+z", "undo");
    const exact = await drag([-35, 86], [-64, 0]);
    assert.deepEqual(exact.selection.bound_ends, [false, false]);
    await key(mod + "+z", "undo");
    const restored = await drag([-35, 86], [-63, 2]);
    assert.deepEqual(restored.selection.bound_ends, [false, false]);
    for (const [i, from] of [start, end].entries()) {
      assert(Math.abs(item(restored).ends[i].x - from.x - 1) < 1);
      assert(Math.abs(item(restored).ends[i].y - from.y - 2) < 1);
    }
    await key(mod + "+z", "undo");
    assert.deepEqual(item(await scene()).ends, item(detached).ends);
    await key(mod + "+Shift+z", "redo");
    assert.deepEqual(item(await scene()).ends, item(restored).ends);
    await key(mod + "+z", "undo");
    await key(mod + "+z", "undo");
    assert.deepEqual(item(await scene()).ends, [start, end]);
    await p.mouse.move(...(await xy(-50, 0)));
    await segments.first().waitFor();
    const bent = await drag([0, 0], [29, 86]);
    assert.deepEqual(item(bent).ends, [start, end]);
    assert.equal(item(bent).segments.length, 5);
    await corners.nth(3).waitFor();
    assert.equal(await segments.count(), 5);
    assert.equal(await p.locator('[data-endpoint][data-bound="true"]').count(), 2);
    const middle = item(bent).segments[2].midpoint.y - y;
    assert(Math.abs(middle - 86) < 2);
    // 缩短的出线段中点已经贴着红色端点，偏置后的菱形仍能单独抓住。
    const short = await segments.first().boundingBox();
    const point = [short.x + short.width / 2, short.y + short.height / 2];
    const port = await xy(-120, 0);
    assert(Math.abs(point[1] - port[1]) > 10);
    await p.mouse.move(...point);
    await p.mouse.down();
    const firstEdit = response("gesture_begin");
    await p.mouse.move(point[0], point[1] - 36, { steps: 5 });
    const editRequest = (await firstEdit).request().postDataJSON().req.kind;
    assert.deepEqual(editRequest, { kind: "route_edit", connector: line, corner: false, index: 0 });
    const firstEnd = response("gesture_end");
    await p.mouse.up();
    await firstEnd;
    const edited = item(await scene());
    assert.deepEqual(edited.ends, [start, end]);
    assert(edited.segments.some((s) => s.horizontal && s.midpoint.y < y - 12));
    await key(mod + "+z", "undo");
    await p.waitForFunction(() => document.querySelectorAll("[data-route-corner]").length === 4);
    const shifted = await drag([-108, middle / 2], [-63, middle / 2 + 15]);
    const left = item(shifted).segments[1].midpoint.x - x;
    assert(Math.abs(left + 63) < 2);
    assert.equal(item(shifted).segments[2].midpoint.y - y, middle);
    const changed = await drag([left, middle], [left + 25, middle + 28]);
    const c = item(changed).segments[2].start;
    assert(Math.abs(c.x - x - left - 25) < 2 && Math.abs(c.y - y - middle - 28) < 2);
    assert.deepEqual(item(changed).ends, [start, end]);
    const mid = item(changed).segments[2].midpoint;
    const loose = await drag([mid.x - x - 25, mid.y - y], [mid.x - x - 3, mid.y - y + 50]);
    assert.deepEqual(loose.selection.bound_ends, [false, false]);
    assert.equal(item(loose).segments.length, item(changed).segments.length);
    for (const [i, segment] of item(changed).segments.entries()) {
      const moved = item(loose).segments[i];
      assert(Math.abs(moved.start.x - segment.start.x - 22) < 2);
      assert(Math.abs(moved.start.y - segment.start.y - 50) < 2);
    }
    await key(mod + "+z", "undo");
    assert.deepEqual(item(await scene()).segments, item(changed).segments);
    await corners.first().waitFor();
    const canceled = await drag([mid.x - x, mid.y - y], [mid.x - x, 65], true);
    assert.deepEqual(item(canceled).segments, item(changed).segments);
    await key(mod + "+z", "undo");
    assert.deepEqual(item(await scene()).segments, item(shifted).segments);
    await key(mod + "+Shift+z", "redo");
    assert.deepEqual(item(await scene()).segments, item(changed).segments);
    await key(mod + "+a", "selection_all");
    await corners.first().waitFor({ state: "hidden" });
    const moved = await drag([mid.x - x, mid.y - y], [mid.x - x + 32, mid.y - y + 38]);
    assert.equal(moved.selection.ids.length, 4);
    await memberCount(4);
    const delta = item(moved).ends[0].x - start.x;
    assert(Math.abs(delta - 32) < 2);
    assert(Math.abs(item(moved).segments[2].start.x - c.x - delta) < 0.01);
    assert(Math.abs(item(moved).segments[2].start.y - c.y - 38) < 2);
    expected = item(moved).segments;
    assert.deepEqual(errors, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    const saved = await call("doc_restore", { zoom });
    assert.deepEqual(saved.items.find((i) => i.kind === "connector").segments, expected);
  });
  console.log(
    (native ? "GPU" : "SVG") +
      " 空心胶点、Shift 框选与减选、多选拖动、直角线悬停、线身、菱形、方角、取消、撤销重做、全选拖动与重启恢复通过",
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
