import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-parallel-"));
const db = join(root, "test.db");
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const lines = (scene) => scene.items.filter((i) => i.kind === "connector");
const paths = (scene) =>
  lines(scene).map(({ id, x, y, path, ends, stroke_width, begin_arrow, end_arrow }) => ({
    id,
    x,
    y,
    path,
    ends,
    stroke_width,
    begin_arrow,
    end_arrow,
  }));
// 本用例把右端图形拖到右下方，三条直角线的中间竖段应保持所选间距。
const lanePositions = (scene) => {
  const xs = lines(scene)
    .map(({ segments }) => {
      assert.equal(segments.length, 3);
      assert.equal(segments[1].horizontal, false);
      return segments[1].midpoint.x;
    })
    .sort((a, b) => a - b);
  assert.equal(xs.length, 3);
  for (let i = 1; i < xs.length; i++) assert(Math.abs(xs[i] - xs[i - 1] - 16) < 0.01, String(xs));
  return xs;
};
let expected;
try {
  await withBridge(db, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const doc = await call("doc_new", { title: "分开同端连线" });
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
        zoom: 1,
      });
    }
    const wall = await call("element_insert", {
      shape: "rectangle",
      x: x - 40,
      y: y - 174,
      width: 80,
      height: 78,
      exact: true,
      zoom: 1,
    });
    const wallId = wall.selection.ids[0];
    const a = { x: x - 120, y },
      b = { x: x + 120, y };
    for (const [start, end] of [
      [a, b],
      [b, a],
      [a, b],
    ]) {
      await call("connector_insert", { start, end, connector: "orthogonal", zoom: 1 });
    }
    const before = await call("selection_set", { ids: [], zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1560, height: 980 } });
    p.setDefaultTimeout(9000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const paper = p.locator('[data-canvas="page"]');
    const gpu = p.locator('canvas[data-native-canvas="gpu"][data-current="true"]');
    await paper.waitFor();
    if (native) await gpu.waitFor({ timeout: 20000 });
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    await p.getByRole("checkbox", { name: "流向动效" }).check();
    const checkFlow = (expected) =>
      p.waitForFunction(
        (routes) => {
          const pulses = Array.from(document.querySelectorAll(".flow-pulse"));
          return (
            pulses.length === routes.length &&
            pulses.every((pulse, i) => {
              const [transform, path, width] = routes[i];
              const trail = pulse.querySelector(".flow-direction");
              return (
                pulse.parentElement.getAttribute("transform") === transform &&
                pulse.querySelector("animateMotion").getAttribute("path") === path &&
                trail.getAttribute("d") === path &&
                Number(trail.getAttribute("stroke-width")) <= width
              );
            })
          );
        },
        expected.map((i) => [`translate(${i.x} ${i.y})`, i.path, i.stroke_width]),
      );
    await checkFlow(lines(before));
    const position = (dy) =>
      paper.evaluate(
        (el, pt) => {
          const point = new DOMPoint(...pt).matrixTransform(el.getScreenCTM());
          return [point.x, point.y];
        },
        [x - 48, y + dy],
      );
    const fire = async (cmd, action) => {
      const wait = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await action();
      const result = await wait;
      assert(result.ok(), await result.text());
      return result.json();
    };
    const right = async (dy) => p.mouse.click(...(await position(dy)), { button: "right" });
    const menu = (name) => p.getByRole("menuitem", { name, exact: true });
    await right(0);
    const group = menu("分开同端连线 (3)");
    await group.focus();
    await group.press("ArrowRight");
    const separated = await fire("arrange", () => menu("间距 16 pt").click());
    const old = lines(before),
      current = lines(separated);
    assert.equal(separated.history.undo.length, before.history.undo.length + 1);
    assert.equal(current.length, 3);
    assert.deepEqual(
      current.map((i) => i.ends),
      old.map((i) => i.ends),
    );
    assert.deepEqual(
      current.map((i) => i.stroke_width),
      old.map((i) => i.stroke_width),
    );
    assert.deepEqual(
      current.map((i) => i.end_arrow),
      old.map((i) => i.end_arrow),
    );
    assert.deepEqual(
      current.map((i) => Math.round(i.height)),
      [16, 1, 16],
    );
    assert(Math.abs(current[0].y - y + 16) < 0.01);
    assert(Math.abs(current[2].y - y) < 0.01);
    assert.deepEqual(paths(separated)[1], paths(before)[1]);
    if (native) await gpu.waitFor();
    const svg = await call("export_svg", {});
    for (const line of current) assert(svg.includes(line.path));
    const undo = () => fire("undo", () => p.keyboard.press(mod + "+z"));
    const redo = () => fire("redo", () => p.keyboard.press(mod + "+Shift+z"));
    assert.deepEqual(paths(await undo()), paths(before));
    assert.deepEqual(paths(await redo()), paths(separated));
    await checkFlow(current);
    await right(-16);
    const resetAll = await fire("arrange", () => menu("重置路线").click());
    assert.deepEqual(paths(resetAll), paths(before));
    await checkFlow(old);
    assert.deepEqual(paths(await undo()), paths(separated));
    await checkFlow(current);
    await p.locator("[data-selection-border]").waitFor();
    await p.mouse.move(...(await position(-16)));
    // 把清选回包扣到右键松开，稳定覆盖旧多选边框仍在时的拾取。
    const release = Promise.withResolvers();
    await p.route(
      "**/ipc/selection_set",
      async (route) => {
        const response = await route.fetch();
        await release.promise;
        await route.fulfill({ response });
      },
      { times: 1 },
    );
    try {
      await Promise.all([
        p.waitForRequest((r) => r.url().endsWith("/ipc/selection_set")),
        p.keyboard.press("Escape"),
      ]);
      await right(-16);
    } finally {
      release.resolve();
    }
    const reset = await fire("arrange", () => menu("重置路线").click());
    assert.deepEqual(reset.selection.ids, [current[0].id]);
    assert.deepEqual(paths(reset)[0], paths(before)[0]);
    assert.deepEqual(paths(reset)[2], paths(separated)[2]);
    await checkFlow([old[0]]);
    const restored = await undo();
    expected = paths(separated);
    assert.deepEqual(paths(restored), expected);
    await fire("selection_set", () => p.keyboard.press("Escape"));
    // 移动第三个图形，不能只让中间的自动线绕开它。
    const dragWall = async (from, to, cancel = false) => {
      const pos = (dy) =>
        paper.evaluate(
          (el, xy) => {
            const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
            return [pt.x, pt.y];
          },
          [x, y + dy],
        );
      await p.mouse.move(...(await pos(from)));
      await p.mouse.down();
      const dest = await pos(to);
      await fire("gesture_frame", () => p.mouse.move(...dest));
      await p.locator("[data-move-preview]").waitFor();
      const preview = await call("scene_get", { zoom: 1 });
      if (to === 0) {
        const box = preview.items.find((i) => i.id === wallId);
        assert(Math.abs(box.y + box.height / 2 - y) < 2);
        const offsets = lines(preview)
          .map((line) => {
            const crossing = line.segments.find(
              (s) => s.horizontal && Math.abs(s.midpoint.x - x) < s.length / 2,
            );
            assert(crossing, line.path);
            const cy = crossing.midpoint.y;
            assert(cy < box.y || cy > box.y + box.height, line.path);
            return cy;
          })
          .sort((a, b) => a - b);
        for (let i = 1; i < offsets.length; i++)
          assert(offsets[i] - offsets[i - 1] >= 15.99, String(offsets));
      }
      if (cancel) {
        await fire("gesture_cancel", () => p.keyboard.press("Escape"));
        await p.mouse.up();
        assert.deepEqual(paths(await call("scene_get", { zoom: 1 })), expected);
        return;
      }
      const dropped = await fire("gesture_end", () => p.mouse.up());
      assert.deepEqual(paths(dropped), paths(preview));
      return dropped;
    };
    await dragWall(-135, 0, true);
    const around = await dragWall(-135, 0);
    const removed = await fire("element_delete", () => p.keyboard.press("Delete"));
    assert(!removed.items.some((item) => item.id === wallId));
    assert.deepEqual(paths(removed), expected);
    assert.deepEqual(paths(await undo()), paths(around));
    assert.deepEqual(paths(await undo()), expected);
    assert.deepEqual(paths(await redo()), paths(around));
    await fire("selection_set", () => p.keyboard.press("Escape"));
    assert.deepEqual(paths(await dragWall(0, -135)), expected);
    await fire("selection_set", () => p.keyboard.press("Escape"));
    const [sx, sy] = await paper.evaluate(
      (el, xy) => {
        const q = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
        return [q.x, q.y];
      },
      [x + 156, y],
    );
    await p.mouse.move(sx, sy);
    await p.mouse.down();
    await fire("gesture_frame", () => p.mouse.move(sx + 56, sy + 104));
    await p.locator("[data-move-preview]").waitFor();
    const preview = await call("scene_get", { zoom: 1 });
    lanePositions(preview);
    await checkFlow(lines(preview));
    const moved = await fire("gesture_end", () => p.mouse.up());
    assert.deepEqual(paths(moved), paths(preview));
    await checkFlow(lines(moved));
    assert.deepEqual(paths(await undo()), expected);
    assert.deepEqual(paths(await redo()), paths(moved));
    expected = paths(moved);
    // 手调其中一条竖段，后续移动图形时该折点仍以用户位置为准。
    await fire("selection_set", () => p.keyboard.press("Escape"));
    const outer = lines(moved).reduce((a, b) =>
      a.segments[1].midpoint.x < b.segments[1].midpoint.x ? a : b,
    );
    const [mx, my] = await paper.evaluate((el, { x, y }) => {
      const q = new DOMPoint(x, y).matrixTransform(el.getScreenCTM());
      return [q.x, q.y];
    }, outer.segments[1].midpoint);
    await p.mouse.move(mx, my - 18);
    await p.locator('[data-route-index="1"]:not([data-route-corner])').waitFor();
    await p.mouse.move(mx, my);
    await p.mouse.down();
    await fire("gesture_begin", () => p.mouse.move(mx - 42, my, { steps: 4 }));
    const manual = await fire("gesture_end", () => p.mouse.up());
    const laneX = (s) => lines(s).find((i) => i.id === outer.id).segments[1].midpoint.x;
    assert(laneX(manual) < laneX(moved) - 12);
    const target = moved.items.find((i) => i.kind === "shape" && i.x > x);
    await call("selection_set", { ids: [target.id], zoom: 1 });
    const shifted = await call("arrange", { action: { kind: "nudge", dx: 40, dy: 0 }, zoom: 1 });
    assert.equal(laneX(shifted), laneX(manual));
    await call("undo", { zoom: 1 });
    assert.deepEqual(paths(await call("undo", { zoom: 1 })), expected);
    assert.deepEqual(errors, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    const reopened = await call("doc_restore", { zoom: 1 });
    assert.deepEqual(paths(reopened), expected);
    const right = reopened.items.find((i) => i.kind === "shape" && i.x > reopened.page.width / 2);
    await call("selection_set", { ids: [right.id], zoom: 1 });
    const nudged = await call("arrange", { action: { kind: "nudge", dx: 40, dy: 0 }, zoom: 1 });
    assert(Math.abs(lanePositions(nudged)[1] - lanePositions(reopened)[1] - 20) < 0.01);
  });
  console.log(
    native ? "GPU" : "SVG",
    "正反向同端连线、间距、右键拾取、单线重置、整束绕障与恢复、移动等距预览、手调菱形、撤销重做、导出、重开与微调通过",
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
