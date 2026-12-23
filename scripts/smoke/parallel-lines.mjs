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
    await checkFlow([current[0], current[2]]);
    await right(-16);
    const both = await fire("arrange", () => menu("重置路线").click());
    assert.deepEqual(paths(both), paths(before));
    await checkFlow([old[0], old[2]]);
    assert.deepEqual(paths(await undo()), paths(separated));
    await checkFlow([current[0], current[2]]);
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
    assert.deepEqual(errors, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    assert.deepEqual(paths(await call("doc_restore", { zoom: 1 })), expected);
  });
  console.log(
    native ? "GPU" : "SVG",
    "正反向同端连线、间距、右键拾取、单线重置、撤销重做、导出与重开通过",
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
