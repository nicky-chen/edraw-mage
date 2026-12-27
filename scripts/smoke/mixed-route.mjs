// 混选时，绑定两端的手工路线只沿两个节点都能平移的方向移动。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "混选连线" });
    const box = async (x, y) =>
      (
        await run("element_insert", {
          shape: "rectangle",
          x,
          y,
          width: 80,
          height: 46,
          exact: true,
        })
      ).selection.ids[0];
    const a = await box(210, 180);
    const b = await box(540, 260);
    await run("selection_set", { ids: [a, b] });
    await run("arrange", { action: { kind: "set_protection", aspect: "x", on: true } });
    const other = await box(360, 380);
    const line = (
      await run("connector_insert", {
        start: { x: 290, y: 203 },
        end: { x: 540, y: 283 },
        connector: "orthogonal",
      })
    ).selection.ids[0];
    await run("element_style_set", { connector_kind: "freehand", flow_animation: true });
    await run("selection_set", { ids: [other, line] });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1550, height: 1050 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const sheet = p.locator("[data-canvas=page]");
    await sheet.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const act = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(r.ok(), await r.text());
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      return r.json();
    };
    const key = async (cmd, code) => {
      await p.locator("[data-canvas-viewport]").focus();
      return act(cmd, () => p.keyboard.press(code));
    };
    const item = (s, id) => s.items.find((e) => e.id === id);
    const original = await run("scene_get");
    const wire = item(original, line);
    assert.equal(wire.connector_kind, "freehand");
    const checkFlow = async (s, id = line) => {
      const current = item(s, id);
      const pulse = p.locator('[data-flow-line="' + id + '"]');
      assert.equal(await pulse.count(), 1);
      assert.equal(
        await pulse.getAttribute("transform"),
        "translate(" + current.x + " " + current.y + ")",
      );
      assert.equal(
        await pulse.locator("animateMotion").getAttribute("path"),
        current.path.slice(0, current.flow_path_end),
      );
    };
    const undoRedo = async (s, before = original, id = line) => {
      for (const [cmd, code, expected] of [
        ["undo", "z", before],
        ["redo", "Shift+z", s],
        ["undo", "z", before],
      ]) {
        const changed = await key(cmd, mod + "+" + code);
        assert.deepEqual(changed.items, expected.items);
        assert.deepEqual(changed.selection.ids, s.selection.ids);
        await checkFlow(changed, id);
      }
    };
    const unchangedWire = async (s) => {
      assert(item(s, other).x > item(original, other).x);
      assert.deepEqual(item(s, line).ends, wire.ends);
      assert.equal(item(s, line).path, wire.path, "两个端点均未移动，线身不应漂移");
      assert.equal(s.history.undo.length, original.history.undo.length + 1);
      await checkFlow(s);
      await undoRedo(s);
    };
    assert.deepEqual(original.selection.ids, [other, line]);
    // 排列无关节点时，已绑定的手工线不能单独占位或移动采样点。
    await p.locator('[data-ribbon-tab="home"]').getByRole("button", { name: "对齐", exact: true }).click();
    const alignment = p.getByRole("menu", { name: "对齐", exact: true });
    await alignment.getByRole("checkbox", { name: "相对页面" }).check();
    const right = await act("arrange", () =>
      alignment.getByRole("menuitem", { name: "右对齐", exact: true }).click(),
    );
    assert.equal(right.history.undo[0].count, 1);
    await unchangedWire(right);
    const transform = async (handle) => {
      const h = await p.locator('[data-handle="' + handle + '"]').boundingBox();
      const from = [Math.round(h.x + h.width / 2), Math.round(h.y + h.height / 2)];
      await p.mouse.move(...from);
      await p.mouse.down();
      const dest = [from[0] + 42, from[1] + 24];
      const target = await sheet.evaluate((el, xy) => {
        const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM().inverse());
        return [pt.x, pt.y];
      }, dest);
      const frame = p.waitForResponse((r) => {
        if (!r.url().endsWith("/ipc/gesture_frame")) return false;
        const { point } = r.request().postDataJSON().req;
        return Math.hypot(point.x - target[0], point.y - target[1]) * point.zoom < 1;
      });
      await p.mouse.move(...dest, { steps: 8 });
      assert((await frame).ok());
      const last = await run("scene_get");
      const result = await act("gesture_end", () => p.mouse.up());
      assert.deepEqual(result.items, last.items, "松手时不能对预览结果再次变换");
      assert.equal(result.history.undo.length, original.history.undo.length + 1);
      await checkFlow(result);
      await undoRedo(result);
      return result;
    };
    for (const handle of ["se", "rotate"]) {
      const changed = await transform(handle);
      assert.deepEqual(item(changed, line), wire, "无关图形不能带走固定线上的采样点");
      assert.notDeepEqual(item(changed, other), item(original, other));
      assert.equal(changed.history.undo[0].count, 1);
    }
    const [x, y] = await sheet.evaluate((el) => {
      const pt = new DOMPoint(400, 403).matrixTransform(el.getScreenCTM());
      return [pt.x, pt.y];
    });
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.mouse.move(x + 58, y + 20, { steps: 6 });
    await p.locator("[data-move-preview]").waitFor();
    const preview = await run("scene_get");
    const moved = await act("gesture_end", () => p.mouse.up());
    assert.equal(item(preview, line).path, wire.path, "拖动无关图形不应拉扯自由曲线采样点");
    await unchangedWire(moved);
    await key("selection_all", mod + "+a");
    // 让引擎下一帧在途，检查即时预览不能把受保护节点先拉走再回弹。
    await p.mouse.move(x, y);
    await p.mouse.down();
    await p.keyboard.down("Alt");
    await act("gesture_begin", () => p.mouse.move(x + 14, y + 10));
    const previewX = () =>
      p.locator('[data-moving-id="' + a + '"]').evaluate((el) => el.getBoundingClientRect().x);
    const initialX = await previewX();
    const match = /\/ipc\/gesture_(frame|update)$/;
    let unblock;
    const gate = new Promise((resolve) => {
      unblock = resolve;
    });
    await p.route(
      match,
      async (route) => {
        await gate;
        await route.continue();
      },
      { times: 1 },
    );
    const pending = p.waitForRequest(match);
    const received = p.waitForResponse(match);
    await p.mouse.move(x + 74, y + 10);
    await pending;
    const earlyX = await previewX();
    unblock();
    await received;
    const dropped = await act("gesture_end", () => p.mouse.up());
    await p.keyboard.up("Alt");
    assert(Math.abs(earlyX - initialX) < 0.5, JSON.stringify({ earlyX, initialX }));
    assert.equal(item(dropped, a).x, item(original, a).x);
    assert(item(dropped, other).x > item(original, other).x);
    await undoRedo(dropped);

    await p
      .locator('[data-ribbon-tab="home"]')
      .getByRole("button", { name: "大小", exact: true })
      .click();
    const menu = p.getByRole("menu", { name: "大小", exact: true });
    await menu.getByRole("combobox", { name: "单位", exact: true }).selectOption("pt");
    const field = menu.getByRole("textbox", { name: "X", exact: true });
    assert.equal(Number(await field.inputValue()), 400);
    await field.fill("435");
    const placed = await act("arrange", () => field.press("Enter"));
    assert.equal(Number(await field.inputValue()), 435);
    assert.equal(item(placed, other).x, 395);
    await p.keyboard.press("Escape");
    await unchangedWire(placed);
    await key("selection_all", mod + "+a");
    await unchangedWire(await key("arrange", "Shift+ArrowRight"));
    await key("selection_all", mod + "+a");
    const down = await key("arrange", "Shift+ArrowDown");
    const dy = item(down, a).y - item(original, a).y;
    assert(dy > 0);
    assert.equal(item(down, b).y, item(original, b).y + dy);
    assert.equal(item(down, line).path, wire.path);
    assert.equal(item(down, line).y, wire.y + dy);
    await checkFlow(down);
    await undoRedo(down);
    // 同一条线随多个手势帧缩放。松手不再把最后一帧的倍率乘第二遍。
    await key("selection_all", mod + "+a");
    const resized = await transform("se");
    assert(item(resized, line).width > wire.width);

    // 只选两个节点，未选中的手工线及流向也要保持形状，撤销后仍然只选节点。
    await key("selection_set", "Escape");
    const center = (id) => sheet.evaluate((el, box) => {
      const pt = new DOMPoint(box.x + box.width / 2, box.y + box.height / 2)
        .matrixTransform(el.getScreenCTM());
      return [pt.x, pt.y];
    }, item(original, id));
    const start = await center(a);
    const second = await center(b);
    await act("selection_pick", () => p.mouse.click(...start));
    await p.keyboard.down("Shift");
    await act("selection_pick", () => p.mouse.click(...second));
    await p.keyboard.up("Shift");
    const followsNodes = async (s) => {
      assert.deepEqual(s.selection.ids, [a, b]);
      const delta = item(s, a).y - item(original, a).y;
      assert(delta > 0);
      assert.equal(item(s, b).y, item(original, b).y + delta);
      assert.equal(item(s, line).path, wire.path);
      assert.equal(item(s, line).y, wire.y + delta);
      await checkFlow(s);
    };
    const nudged = await key("arrange", "Shift+ArrowDown");
    await followsNodes(nudged);
    await undoRedo(nudged);
    assert.deepEqual((await run("scene_get")).selection.ids, [a, b]);
    await p.mouse.move(...start);
    await p.mouse.down();
    await p.keyboard.down("Alt");
    await p.mouse.move(start[0] + 48, start[1] + 40, { steps: 8 });
    await p.locator('[data-route-preview="' + line + '"]').waitFor();
    const translated = await act("gesture_end", () => p.mouse.up());
    await p.keyboard.up("Alt");
    await followsNodes(translated);
    await undoRedo(translated);
    assert.deepEqual((await run("scene_get")).selection.ids, [a, b]);
    // 单节点自环沿节点本地坐标变换。数值旋转与快捷旋转应得到相同的路线。
    const loopDoc = await run("doc_new", { title: "自环与排列" });
    const node = await box(210, 180);
    const loop = (await run("connector_insert", {
      start: { x: 290, y: 203 },
      end: { x: 250, y: 180 },
      connector: "orthogonal",
    })).selection.ids[0];
    await run("element_style_set", { connector_kind: "freehand", flow_animation: true });
    const initial = await run("selection_set", { ids: [node] });
    await p.reload();
    await p.locator('[data-doc-id="' + loopDoc.doc.id + '"]').click();
    await sheet.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const originalLoop = item(initial, loop);
    const dx = originalLoop.x + originalLoop.width / 2 - 250;
    const offsetY = originalLoop.y + originalLoop.height / 2 - 203;
    for (const [title, label, value, expectedX, expectedY] of [
      ["大小", "宽度", "160", 2 * dx, offsetY],
      ["大小", "角度", "90", -offsetY, dx],
      ["旋转", "顺时针旋转 90°", null, -offsetY, dx],
      ["翻转", "水平翻转", null, -dx, offsetY],
      ["翻转", "垂直翻转", null, dx, -offsetY],
      ["对齐", "水平居中", null, dx, offsetY],
    ]) {
      await p.locator('[data-ribbon-tab="home"]').getByRole("button", { name: title, exact: true }).click();
      const panel = p.getByRole("menu", { name: title, exact: true });
      let result;
      if (value) {
        await panel.getByRole("combobox", { name: "单位", exact: true }).selectOption("pt");
        const input = panel.getByRole("textbox", { name: label, exact: true });
        await input.fill(value);
        result = await act("arrange", () => input.press("Enter"));
        await p.keyboard.press("Escape");
      } else {
        if (title === "对齐") await panel.getByRole("checkbox", { name: "相对页面" }).check();
        result = await act("arrange", () =>
          panel.getByRole("menuitem", { name: label, exact: true }).click(),
        );
      }
      const shape = item(result, node);
      const route = item(result, loop);
      assert.notDeepEqual(shape, item(initial, node), label);
      // 非等比缩放后曲线重新平滑，极值位置允许小于 0.2pt 的偏差。
      assert(Math.abs(route.x + route.width / 2 - shape.x - shape.width / 2 - expectedX) < 0.2, label);
      assert(Math.abs(route.y + route.height / 2 - shape.y - shape.height / 2 - expectedY) < 0.2, label);
      await checkFlow(result, loop);
      await undoRedo(result, initial, loop);
    }
    const saved = await key("redo", mod + "+Shift+z");
    await run("doc_close", { id: loopDoc.doc.id });
    const { scene: reopened } = await run("doc_open", { id: loopDoc.doc.id });
    assert.deepEqual(reopened.items, saved.items);
    assert.equal(reopened.history.undo.length, 0);
    assert.deepEqual(errors, []);
    await p.close();
    console.log("混选拖动、缩放、受保护轴微调、自由曲线流向与撤销重做通过");
  });
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "跨页复制线" });
    const ids = [];
    for (const [i, connector] of ["straight", "orthogonal", "curved", "freehand"].entries()) {
      const y = 62 + i * 126;
      for (const [x, cy] of [[150, y], [510, y + 56]]) {
        await run("element_insert", {
          shape: "rectangle", x, y: cy - 20, width: 80, height: 40, exact: true,
        });
      }
      const result = await run("connector_insert", {
        start: { x: 230, y }, end: { x: 510, y: y + 56 },
        connector: connector === "freehand" ? "orthogonal" : connector,
      });
      ids.push(result.selection.ids[0]);
      await run("element_style_set", { connector_kind: connector, flow_animation: true });
    }
    const source = await run("selection_set", { ids });
    const wires = source.items.filter((item) => ids.includes(item.id));
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1550, height: 1050 } });
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: {
          readText: async () => window.savedWire,
          writeText: async (text) => { window.savedWire = text; },
        },
      });
    });
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const viewport = p.locator("[data-canvas-viewport]");
    const act = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(r.ok(), await r.text());
      return r.json();
    };
    const key = async (cmd, code) => {
      await viewport.focus();
      return act(cmd, () => p.keyboard.press(mod + "+" + code));
    };
    // 四类线均钉在原图形上。独立排列应移动真实路线，并保持流向、端口切向及转角。
    const home = p.locator('[data-ribbon-tab="home"]');
    await home.getByRole("button", { name: "对齐", exact: true }).click();
    const align = p.getByRole("menu", { name: "对齐", exact: true });
    await align.getByRole("checkbox", { name: "相对页面" }).check();
    const aligned = await act("arrange", () =>
      align.getByRole("menuitem", { name: "左对齐", exact: true }).click(),
    );
    assert.equal(aligned.history.undo.length, source.history.undo.length + 1);
    const nodes = (scene) => scene.items.filter((item) => !ids.includes(item.id));
    assert.deepEqual(nodes(aligned), nodes(source));
    for (const wire of wires) {
      const moved = aligned.items.find((item) => item.id === wire.id);
      assert(Math.abs(moved.x - 72 / 2.54) < 1e-5, wire.connector_kind);
      assert(Math.abs(moved.y - wire.y) < 1e-5);
      assert.equal(moved.path, wire.path, wire.connector_kind);
      const flow = p.locator('[data-flow-line="' + wire.id + '"]');
      await p.waitForFunction(
        ({ id, x, y }) =>
          document.querySelector('[data-flow-line="' + id + '"]')?.getAttribute("transform") ===
          "translate(" + x + " " + y + ")",
        { id: wire.id, x: moved.x, y: moved.y },
      );
      assert.equal(await flow.count(), 1);
      assert.equal(
        await flow.locator("animateMotion").getAttribute("path"),
        moved.path.slice(0, moved.flow_path_end),
      );
    }
    assert.deepEqual((await key("undo", "z")).items, source.items);
    assert.deepEqual((await key("redo", "Shift+z")).items, aligned.items);
    assert.deepEqual((await key("undo", "z")).items, source.items);
    await key("clipboard", "c");
    await p.waitForFunction(() => !!window.savedWire);
    await act("page", () => p.getByRole("button", { name: "新建页面", exact: true }).click());
    const pasted = await key("clipboard_import", "v");
    assert.equal(pasted.items.length, 4);
    for (const [i, copy] of pasted.items.entries()) {
      const wire = wires[i];
      assert.equal(copy.connector_kind, wire.connector_kind);
      assert.equal(copy.path, wire.path, wire.connector_kind);
      assert(Math.abs(copy.x - wire.x - 20) < 1e-5);
      assert(Math.abs(copy.y - wire.y - 20) < 1e-5);
      const flow = p.locator('[data-flow-line="' + copy.id + '"] animateMotion');
      assert.equal(await flow.getAttribute("path"), copy.path.slice(0, copy.flow_path_end));
    }
    assert.deepEqual((await key("undo", "z")).items, []);
    assert.deepEqual((await key("redo", "Shift+z")).items, pasted.items);
    assert.deepEqual(errors, []);
    await p.close();
    await run("doc_close", { id: doc.id });
    const { scene } = await run("doc_open", { id: doc.id });
    assert.deepEqual(scene.items, pasted.items);
    console.log("四类连接线单独对齐、跨页粘贴保留端点、线型、路径与流向，撤销重做及重开通过");
  });
} finally {
  await browser.close();
}
