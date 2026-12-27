import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-control-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
try {
  await withBridge(db, async (call, url) => {
    const name = "选中控件回归";
    const doc = await call("doc_new", { title: name });
    const x = Math.floor(doc.page.width / 2) - 34;
    const y = Math.floor(doc.page.height / 2) - 19;
    const node = async (left) => {
      const result = await call("element_insert", {
        shape: "rectangle",
        x: left,
        y,
        width: 68,
        height: 38,
        zoom: 1,
        exact: true,
      });
      await call("element_style_set", { stroke: { width: 1, color: "#1a1a1a" }, zoom: 1 });
      return result.selection.ids[0];
    };
    const left = await node(x - 160);
    const right = await node(x + 160);
    const id = await node(x);
    await call("text_commit", { id, content: "X", zoom: 1 });
    await call("text_style_set", {
      style: { bold: true, font_family: "Arial Black", font_size: 22, color: "#1a1a1a" },
      zoom: 1,
    });
    for (const a of [x - 160, x]) {
      await call("connector_insert", {
        start: { x: a + 68, y: y + 19 },
        end: { x: a + 160, y: y + 19 },
        connector: "straight",
        zoom: 1,
      });
    }
    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    let ends = 0;
    p.on("request", (r) => {
      if (r.url().endsWith("/gesture_end")) ends++;
    });
    const paint = () =>
      p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
          ),
      );
    const response = (cmd) =>
      p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd), { timeout: 6000 });
    const scene = () => call("scene_get", { zoom: 1 });
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name, exact: true }).click();
    const target = p.locator('[data-canvas="content"] [data-element-id="' + id + '"]');
    await target.waitFor();
    const setZoom = async (value) => {
      const slider = p.locator("input.status-zoom");
      const current = await slider.inputValue();
      if (current === String(value)) return;
      await p
        .getByRole("button", { name: await slider.getAttribute("aria-label"), exact: true })
        .filter({ hasText: current + "%" })
        .click();
      await p
        .getByText(value + "%", { exact: true })
        .last()
        .click();
      await p.waitForFunction(
        (n) => document.querySelector("input.status-zoom").value === String(n),
        value,
      );
      await paint();
    };
    await setZoom(100);
    await target.click();
    const fold = (side) => p.locator('[data-fold="' + side + '"]');
    const handle = (h) => p.locator('[data-handle="' + h + '"]');
    const link = (i) => p.locator('[data-glue="' + i + '"]');
    await handle("rotate").waitFor();
    const center = async (loc) => {
      const r = await loc.boundingBox();
      return [r.x + r.width / 2, r.y + r.height / 2];
    };
    const near = (a, b) => assert(Math.abs(a - b) < 0.6, JSON.stringify({ a, b }));
    const shapeBox = () =>
      target.evaluate((el) => {
        const r = el.getBBox(),
          m = el.getScreenCTM();
        return {
          x: r.x * m.a + m.e,
          y: r.y * m.d + m.f,
          width: r.width * m.a,
          height: r.height * m.d,
        };
      });
    const controls = async () => {
      await paint();
      const box = await shapeBox();
      assert.equal(await p.locator("[data-selection] [data-handle]").count(), 9);
      assert.equal(await p.locator("[data-glue]").count(), 4);
      near((await handle("nw").boundingBox()).width, 9);
      near((await center(handle("e")))[0], box.x + box.width);
      near((await center(handle("rotate")))[1], box.y - 25);
      near((await center(link(1)))[0], box.x + box.width + 12);
      near((await center(fold("up")))[0], box.x + box.width - 9);
      near((await center(fold("down")))[1], box.y + box.height + 8);
    };
    await controls();
    if (process.env.EM_SELECTION_IMAGE) {
      const box = await shapeBox();
      await p.screenshot({
        path: process.env.EM_SELECTION_IMAGE,
        clip: { x: Math.round(box.x) - 21, y: Math.round(box.y) - 45, width: 121, height: 110 },
      });
    }
    await setZoom(150);
    await controls();
    await setZoom(100);
    const toggle = async (side) => {
      const pending = response("arrange");
      await fold(side).click();
      const result = await (await pending).json();
      await paint();
      return result;
    };
    const undo = async () => {
      const pending = response("undo");
      await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      const s = await (await pending).json();
      await paint();
      return s;
    };
    let s = await toggle("up");
    assert.equal(s.items.length, 3);
    assert(!s.items.some((i) => i.id === left));
    assert.equal(await fold("up").getAttribute("data-folded"), "true");
    assert.equal((await toggle("up")).items.length, 5);
    s = await toggle("down");
    assert.equal(s.items.length, 3);
    assert(!s.items.some((i) => i.id === right));
    assert.equal((await undo()).items.length, 5);
    const drag = async (loc, dx, dy, cancel = false) => {
      const [cx, cy] = await center(loc);
      const previousEnds = ends;
      await p.mouse.move(cx, cy);
      await p.mouse.down();
      const begin = response("gesture_begin");
      await p.mouse.move(cx + dx, cy + dy, { steps: 5 });
      await (await begin).finished();
      const end = response(cancel ? "gesture_cancel" : "gesture_end");
      if (cancel) await p.keyboard.press("Escape");
      await p.mouse.up();
      await (await end).finished();
      await paint();
      assert.equal(ends, previousEnds + (cancel ? 0 : 1));
      return scene();
    };
    const shape = (s) => s.items.find((i) => i.id === id);
    const scale = 96 / 72; // 100% 时每个文档点对应的 CSS 像素。
    near(shape(await drag(handle("e"), 32 * scale, 0)).width, 100);
    near(shape(await undo()).width, 68);
    const rotated = shape(await drag(handle("rotate"), 45, 19 * scale + 25));
    assert(Math.abs(rotated.rotation) > 65);
    await target.hover();
    const arrow = p.locator('[data-quick-add="0"][data-for="' + id + '"]');
    await arrow.waitFor();
    const [midX, midY] = await center(target);
    const angle = (rotated.rotation * Math.PI) / 180;
    const [ax, ay] = await center(arrow);
    near(ax, midX + (40 + 19 * scale) * Math.sin(angle));
    near(ay, midY - (40 + 19 * scale) * Math.cos(angle));
    await p.mouse.move(120, 120);
    await undo();
    await controls();
    assert.equal((await drag(link(2), 0, 68, true)).items.length, 5);
    await target.click();
    s = await drag(link(2), 0, 68);
    assert.equal(s.items.length, 6);
    const wire = s.items.at(-1);
    near(wire.ends[0].x, x + 34);
    near(wire.ends[0].y, y + 38);
    await undo();
    await p.mouse.move(120, 120);
    await target.hover();
    const add = p.locator('[data-quick-add="2"][data-for="' + id + '"]');
    await add.waitFor();
    const start = await call("scene_get", { zoom: 1 });
    for (const mode of ["escape", "away"]) {
      await target.hover();
      const [px, py] = await center(add);
      await p.mouse.move(px, py);
      await p.mouse.down();
      assert.deepEqual((await call("scene_get", { zoom: 1 })).items, start.items);
      if (mode === "escape") await p.keyboard.press("Escape");
      else await p.mouse.move(px + 85, py + 55, { steps: 6 });
      await p.mouse.up();
      const canceled = await call("scene_get", { zoom: 1 });
      assert.deepEqual(canceled.items, start.items);
      assert.deepEqual(canceled.history, start.history);
      assert.deepEqual(canceled.selection?.ids, start.selection?.ids);
    }
    await target.hover();
    const inserted = response("connected_shape_insert");
    await add.click();
    assert.equal((await (await inserted).json()).items.length, 7);
    assert.equal((await undo()).items.length, 5);
    await target.click();
    await toggle("down");
    assert.deepEqual(errors, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    const s = await call("doc_restore", { zoom: 1 });
    assert.equal(s.items.length, 3);
    const id = s.items.find((i) => i.raw_text === "X").id;
    const selected = await call("selection_pick", {
      x: s.page.width / 2,
      y: s.page.height / 2,
      zoom: 1,
      additive: false,
    });
    assert.equal(selected.selection.ids[0], id);
    const result = await call("arrange", {
      action: { kind: "set_branch_fold", source: id, upstream: false, folded: false },
      zoom: 1,
    });
    assert.equal(result.items.length, 5);
  });
  // 选框边缘盖住第三个图形时，拖动仍移动原选区，原地松手才拾取下层。
  await withBridge(":memory:", async (call, url) => {
    const native = process.env.EM_NATIVE === "1";
    if (!native) await useSvgFixture(call);
    const { doc, page } = await call("doc_new", { title: "多选边框拾取" });
    const x = page.width / 2, y = page.height / 2;
    const insert = async (dx, dy) => (await call("element_insert", {
      x: x + dx - 36, y: y + dy - 22, width: 72, height: 44,
      shape: "rectangle", zoom: 1, exact: true,
    })).selection.ids[0];
    const left = await insert(-150, 22);
    const right = await insert(150, 22);
    const behind = await insert(-64, 0);
    const initial = await call("selection_set", { ids: [], zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1580, height: 980 } });
    p.setDefaultTimeout(5000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const paper = p.locator('[data-canvas="page"]');
    await paper.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const point = (dx, dy) => paper.evaluate((el, coords) => {
      const pt = new DOMPoint(...coords).matrixTransform(el.getScreenCTM());
      return [pt.x, pt.y];
    }, [x + dx, y + dy]);
    const response = (name) => p.waitForResponse(r => r.url().endsWith("/ipc/" + name)).then(r => r.json());
    const click = async (at, shift = false) => {
      if (shift) await p.keyboard.down("Shift");
      const picked = response("selection_pick");
      await p.mouse.click(...at);
      const result = await picked;
      if (shift) await p.keyboard.up("Shift");
      return result;
    };
    const border = p.locator("[data-selection-border]");
    const selectPair = async () => {
      await click(await point(-150, 22));
      const pair = await click(await point(150, 22), true);
      assert.deepEqual(pair.selection.ids, [left, right]);
      await border.waitFor();
    };
    const through = await point(-64, 0);
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    await selectPair();
    assert(await p.evaluate(([x,y]) => document.elementFromPoint(x,y).hasAttribute("data-selection-border"), through));
    await p.mouse.move(...through);
    await p.mouse.down();
    const moved = response("gesture_end");
    await p.mouse.move(through[0] + 45, through[1] + 60, { steps: 5 });
    await p.mouse.up();
    const result = await moved;
    assert.deepEqual(result.selection.ids, [left, right]);
    assert.deepEqual(result.items.find(i => i.id === behind), initial.items.find(i => i.id === behind));
    assert.notEqual(result.items.find(i => i.id === left).x, initial.items.find(i => i.id === left).x);
    const undo = response("undo");
    await p.keyboard.press(mod + "+z");
    const restored = await undo;
    assert.deepEqual(restored.items, initial.items);
    await border.waitFor();
    await p.mouse.click(...(await point(65, 0)));
    const scene = () => call("scene_get", { zoom: 1 });
    assert.deepEqual((await scene()).selection.ids, [left, right]);
    await p.mouse.click(...through);
    await border.waitFor({ state: "detached" });
    assert.deepEqual((await scene()).selection.ids, [behind]);
    await selectPair();
    const added = await click(through, true);
    assert.deepEqual(added.selection.ids, [left, right, behind]);
    assert.deepEqual(added.history, restored.history);
    await p.close();
  });
  console.log("选框、缩放、收展、拖动手柄、旋转、连接与取消、撤销和重开通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
