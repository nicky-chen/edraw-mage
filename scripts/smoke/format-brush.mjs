import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  await withBridge(":memory:", async (call, url) => {
    if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "Brush" });
    const shapes = [];
    for (let i = 0; i < 4; i++) {
      const result = await run("element_insert", {
        shape: "rectangle",
        x: 210 + i * 105,
        y: 215,
        width: 70,
        height: 50,
        exact: true,
      });
      shapes.push(result.selection.ids[0]);
    }
    const [source, a, b, locked] = shapes;
    await run("arrange", { action: { kind: "set_protection", aspect: "style", on: true } });
    await run("selection_set", { ids: [source] });
    const color = "#ea4912";
    const initial = await run("element_style_set", { fill: { kind: "solid", color, opacity: 1 } });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 940 } });
    p.setDefaultTimeout(5000);
    const errors = [],
      calls = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (r.url().endsWith("/ipc/style_copy")) calls.push(r.postDataJSON().req.targets);
    });
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const page = p.locator('[data-canvas="page"]');
    const ribbon = p.getByRole("button", { name: "格式刷", exact: true });
    const quick = p.locator("[data-format-tools]").getByRole("button", { name: /格式刷/ });
    const click = async (id) => {
      const item = initial.items.find((i) => i.id === id);
      const [x, y] = await page.evaluate(
        (el, point) => {
          const pt = new DOMPoint(...point).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        item ? [item.x + 35, item.y + 25] : [270, 390],
      );
      await p.mouse.click(x, y);
    };
    const scene = () => run("scene_get");
    const apply = async (id) => {
      const res = p.waitForResponse((r) => r.url().endsWith("/ipc/style_copy"));
      await click(id);
      assert((await res).ok());
      await p.waitForTimeout(180);
      console.log("style_copy", calls.length);
    };
    const historyKey = async (redo = false) => {
      const command = redo ? "redo" : "undo";
      const response = p.waitForResponse((r) =>
        r.url().endsWith("/ipc/" + command) ||
        (r.url().endsWith("/ipc/scene_interaction") && r.request().postDataJSON().req.action.kind === command),
      );
      await p.keyboard.press(mod + (redo ? "+Shift+z" : "+z"));
      assert((await response).ok());
      await p.waitForTimeout(180);
    };
    const fill = async (id) => (await scene()).items.find((i) => i.id === id).fill;
    await quick.waitFor();
    await ribbon.dblclick();
    // 引擎已刷到 a，但先不让界面收到结果，模拟快速连续点选时的迟到响应。
    let release;
    const delay = new Promise((resolve) => { release = resolve; });
    let applied;
    const ready = new Promise((resolve) => { applied = resolve; });
    await p.route("**/ipc/style_copy", async (route) => {
      const response = await route.fetch();
      applied();
      await delay;
      await route.fulfill({ response });
    }, { times: 1 });
    const late = p.waitForResponse((r) =>
      r.url().endsWith("/ipc/style_copy") && r.request().postDataJSON().req.targets.includes(a),
    );
    await click(a);
    await ready;
    assert.deepEqual(calls, [[a]]);
    assert.equal(await fill(a), color);
    await p.keyboard.down("Shift");
    await apply(b);
    assert.deepEqual((await scene()).selection.ids, [a, b]);
    assert.deepEqual(calls, [[a], [b]]);
    // 从选区移除 a 后不能再刷剩下的 b。
    await click(a);
    await p.keyboard.up("Shift");
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [b]);
    assert.deepEqual(calls, [[a], [b]]);
    assert.equal(await fill(b), color);
    await historyKey();
    release();
    assert((await late).ok());
    await p.waitForTimeout(180);
    assert.notEqual(await fill(b), color);
    assert.equal((await scene()).history.redo.length, 1);
    assert.equal(calls.length, 2);
    // 连续撤销跨过两个不同的目标。历史恢复的选区不能反过来触发格式刷、清空重做。
    await historyKey();
    assert.deepEqual((await scene()).selection.ids, [a]);
    assert.notEqual(await fill(a), color);
    assert.deepEqual(calls, [[a], [b]]);
    assert.equal((await scene()).history.redo.length, 2);
    await historyKey(true);
    assert.equal(await fill(a), color);
    assert.equal((await scene()).history.redo.length, 1);
    await historyKey(true);
    assert.deepEqual((await scene()).selection.ids, [b]);
    assert.equal(await fill(b), color);
    assert.deepEqual(calls, [[a], [b]]);
    const jump = async (dir, name) => {
      await p.getByRole("button", { name, exact: true }).press("ArrowDown");
      const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + dir + "_to"));
      await p.locator(".ribbon-popup:visible").getByRole("menuitem").nth(1).click();
      assert((await response).ok());
      await p.waitForTimeout(180);
      assert.deepEqual(calls, [[a], [b]]);
    };
    await jump("undo", "撤销历史");
    assert.notEqual(await fill(a), color);
    assert.notEqual(await fill(b), color);
    assert.equal((await scene()).history.redo.length, 2);
    await jump("redo", "重做历史");
    assert.equal(await fill(a), color);
    assert.equal(await fill(b), color);
    assert.equal(await ribbon.getAttribute("aria-pressed"), "true");
    await p.locator("[data-canvas-viewport]").focus();
    await historyKey();
    await p.keyboard.press("Escape");
    await p.waitForTimeout(100);
    assert.deepEqual((await scene()).selection.ids, [b]);
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await quick.click();
    await apply(b);
    assert.equal(await fill(b), color);
    assert.equal(await quick.getAttribute("aria-pressed"), "false");
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await quick.dblclick();
    await click(null);
    await quick.waitFor({ state: "hidden" });
    assert.equal(calls.length, 3);
    const before = (await scene()).history;
    await apply(locked);
    assert.notEqual(await fill(locked), color);
    assert.deepEqual((await scene()).history, before);
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await quick.waitFor();
    await apply(locked);
    assert.deepEqual(calls, [[a], [b], [b], [locked], [locked]]);
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await p.waitForTimeout(120);
    await p.keyboard.press("Delete");
    await p.waitForTimeout(150);
    assert(!(await scene()).items.some((i) => i.id === source));
    await click(a);
    assert.equal(await quick.getAttribute("aria-pressed"), "false");
    assert.equal(calls.length, 5);
    assert.deepEqual(errors, []);
    await p.close();
  });
  for (const sourceKind of ["shape", "connector"]) {
    await withBridge(":memory:", async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "格式刷跨类型" });
      const wire = (y) => run("connector_insert", {
        start: { x: 230, y }, end: { x: 510, y }, connector: "straight",
      });
      const target = await run("text_insert", {
        x: 240, y: 225, width: 170, height: 45, content: "保留这段正文",
      });
      const box = target.selection.ids[0];
      await run("element_style_set", {
        fill: { kind: "solid", color: "#ffe477", opacity: 1 },
        stroke: { width: 2, color: "#236911" },
      });
      const other = (await wire(365)).selection.ids[0];
      const source = (sourceKind === "shape"
        ? await run("element_insert", {
            shape: "rectangle", x: 240, y: 88, width: 145, height: 50, exact: true,
          })
        : await wire(120)).selection.ids[0];
      await run("text_commit", { id: source, content: "源" });
      const label = { font_size: 22, bold: true, color: "#6434ad" };
      if (sourceKind === "connector") {
        label.text_path = "above";
        await run("element_style_set", { flow_animation: true });
      }
      const before = await run("text_style_set", { style: label });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1550, height: 1050 } });
      p.setDefaultTimeout(7500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      const paper = p.locator("[data-canvas=page]");
      await paper.waitFor();
      if (process.env.EM_NATIVE === "1")
        await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      const item = (scene, id) => scene.items.find((e) => e.id === id);
      const act = async (cmd, fn) => {
        const [r] = await Promise.all([p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)), fn()]);
        assert(r.ok(), await r.text());
        await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        return r.json();
      };
      const key = async (cmd, k) => {
        await p.locator("[data-canvas-viewport]").focus();
        return act(cmd, () => p.keyboard.press(mod + "+" + k));
      };
      const brush = p.getByRole("button", { name: "格式刷", exact: true });
      await brush.dblclick();
      const paint = async (id) => {
        const pt = await paper.evaluate((el, e) => {
          const point = new DOMPoint(e.x + e.width * 0.36, e.y + e.height / 2)
            .matrixTransform(el.getScreenCTM());
          return [point.x, point.y];
        }, item(before, id));
        return act("style_copy", () => p.mouse.click(...pt));
      };
      const copied = await paint(box);
      const text = item(copied, box);
      assert.equal(text.text_style.font_size, label.font_size, sourceKind);
      assert.equal(text.text_style.color, label.color);
      assert.equal(text.text_style.bold, true);
      assert(!text.text_style.text_path);
      assert.equal(text.raw_text, "保留这段正文");
      assert.equal(text.fill, "#ffe477");
      assert.equal(text.stroke, "#236911");
      assert(text.height > item(before, box).height);
      assert.equal(copied.history.undo.length, before.history.undo.length + 1);
      assert.deepEqual((await key("undo", "z")).items, before.items);
      assert.deepEqual((await key("redo", "Shift+z")).items, copied.items);
      const painted = await paint(other);
      const line = item(painted, other);
      assert.deepEqual(line.ends, item(before, other).ends);
      assert.equal(line.path, item(before, other).path);
      assert.equal(line.text_style.font_size, label.font_size);
      assert(!line.raw_text);
      const pulse = p.locator('[data-flow-line="' + other + '"]');
      if (sourceKind === "connector") {
        assert.equal(line.flow_animation, true);
        assert.equal(line.text_style.text_path, "above");
        await pulse.waitFor({ state: "attached" });
        assert.equal(await pulse.count(), 1);
        assert.equal(await pulse.locator("animateMotion").getAttribute("path"), line.path.slice(0, line.flow_path_end));
      } else {
        assert(!line.flow_animation);
      }
      assert.deepEqual((await key("undo", "z")).items, copied.items);
      await pulse.waitFor({ state: "detached" });
      assert.deepEqual((await key("redo", "Shift+z")).items, painted.items);
      assert.deepEqual(errors, []);
      await p.close();
      await run("doc_close", { id: doc.id });
      const { scene } = await run("doc_open", { id: doc.id });
      assert.deepEqual(scene.items, painted.items);
      console.log(sourceKind, "跨类型文字、空标注预设、流向与撤销重开通过");
    });
  }
} finally {
  await browser.close();
}
