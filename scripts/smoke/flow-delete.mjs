import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-flow-delete-"));
const native = process.env.EM_NATIVE === "1";
const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  // 隐藏描边后不留临时动效，撤销、重做时只恢复仍可见的线路。
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "Flow visibility" });
    const insert = async (y) => {
      const scene = await run("connector_insert", {
        start: { x: 150, y },
        end: { x: 330, y },
        connector: "straight",
      });
      return scene.selection.ids[0];
    };
    const fixed = await insert(180);
    await run("element_style_set", { flow_animation: true, begin_arrow: "open", end_arrow: "none" });
    await insert(230);
    await run("element_style_set", { stroke: { width: 0 } });
    const hidden = await insert(280);
    await run("element_style_set", { begin_arrow: "open", end_arrow: "open", stroke: { sketch: true } });
    const changed = await run("element_style_set", { stroke: { opacity: 0 } });
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 922 } });
    page.setDefaultTimeout(5000);
    await page.goto(url);
    await page.locator('[data-doc-id="' + doc.id + '"]').click();
    await page.getByRole("tab", { name: "视图", exact: true }).click();
    const toggle = page.getByRole("checkbox", { name: "流向动效" });
    await toggle.check();
    const play = page.locator('[data-format-button][title="流向动效"]');
    const paths = page.locator("[data-flow-line]");
    const check = async (...ids) => {
      await page.waitForFunction(
        (n) => document.querySelectorAll("[data-flow-line]").length === n,
        ids.length,
      );
      assert.deepEqual((await paths.evaluateAll((els) => els.map((el) => el.dataset.flowLine))).sort(), ids.sort());
    };
    await check(fixed);
    assert(await play.isDisabled());
    assert.equal(await play.getAttribute("aria-pressed"), "false");
    await page.keyboard.press(mod + "+z");
    await check(fixed, hidden);
    assert(await play.isEnabled());
    // 原描边仍有箭翼，动效头、尾和减少动态效果的替代线只沿线身。
    for (const [id, count, direction] of [[fixed, 3, "1;0"], [hidden, 5, "0;1"]]) {
      const line = changed.items.find((item) => item.id === id);
      assert.equal(line.path.match(/M/g).length, count);
      const body = line.path.slice(0, line.flow_path_end);
      assert.equal(body.match(/M/g).length, 1);
      assert(body.includes(id === hidden ? "C" : "L"));
      const overlay = page.locator('[data-flow-line="' + id + '"]');
      const motion = overlay.locator("animateMotion");
      assert.equal(await motion.getAttribute("keyPoints"), direction);
      assert.equal(await motion.getAttribute("path"), body);
      assert.equal(await overlay.locator(".flow-direction").getAttribute("d"), body);
      assert.equal(await overlay.locator(".flow-static").getAttribute("d"), body);
    }
    await page.keyboard.press(mod + "+Shift+z");
    await check(fixed);
    await page.locator("[data-canvas-viewport]").focus();
    await page.keyboard.press("Escape");
    await page.locator("[data-selection-tools]").waitFor({ state: "detached" });
    await check(fixed);
    await page.keyboard.press(mod + "+a");
    await page.locator("[data-selection-tools]").waitFor();
    await check(fixed);
    const after = await run("scene_get");
    assert.equal(after.selection.ids.length, 3);
    assert.deepEqual(after.items, changed.items);
    await page.close();
  });
  await withBridge(join(root, "test.db"), async (call, url) => {
    if (!native) await useSvgFixture(call);
    const doc = await call("doc_new_from_template", {
      template: "order",
      title: "订单处理流程",
      zoom: 1,
    });
    const lines = doc.items.filter((i) => i.kind === "connector");
    const branch = lines.find((i) => i.raw_text === "到货后");
    assert.equal(lines.length, 8);
    await call("selection_set", {ids:[branch.id],zoom:1});
    await call("element_style_set", {flow_animation:true,zoom:1});
    await call("selection_set", {ids:[],zoom:1});
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1540, height: 1120 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    const toggle = p.getByRole("checkbox", { name: "流向动效" });
    const pulses = p.locator(".flow-pulse");
    const key = async (keys, cmd) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        p.keyboard.press(keys),
      ]);
      assert(r.ok());
      return r.json();
    };
    const check = async (expected) => {
      await p.waitForFunction(
        (n) => document.querySelectorAll("[data-flow-head]").length === n,
        expected.length,
      );
      assert.equal(await pulses.count(), expected.length);
      assert.equal(await p.locator(".flow-direction").count(), expected.length);
      assert.equal(await p.locator(".flow-pulse animateMotion").count(), expected.length);
      assert(await pulses.evaluateAll((els) => els.every(el => {
        const group = el.parentElement;
        const base = group.querySelector(".flow-static");
        return group.children.length === 2 && getComputedStyle(base).display === "none" &&
          Number(el.querySelector(".flow-direction").getAttribute("stroke-width")) <=
          Number(base.getAttribute("stroke-width"));
      })));
      const routes = await pulses.evaluateAll((els) =>
        els.map((el) => [
          el.parentElement.getAttribute("transform"),
          el.querySelector("animateMotion").getAttribute("path"),
        ]),
      );
      assert.deepEqual(
        routes.sort(),
        expected.map((i) => [`translate(${i.x} ${i.y})`, i.path]).sort(),
      );
    };
    const pick = async () => {
      const [x, y] = await page.evaluate(
        (el, [a, b]) => {
          const pt = new DOMPoint(a, b).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        [branch.ends[0].x, branch.ends[0].y + 12],
      );
      await p.mouse.click(x, y);
      await p.locator("[data-endpoint]").first().waitFor();
      assert.deepEqual((await call("scene_get", { zoom: 1 })).selection.ids, [branch.id]);
    };
    await check([branch]);
    await toggle.click();
    // 文档上的独立流向与全页预览不叠加。
    await check(lines);
    await toggle.click();
    await check([branch]);
    await pick();
    await key("Delete", "element_delete");
    await check([]);
    await key(mod + "+z", "undo");
    await check([branch]);
    await key(mod + "+z", "undo");
    await check([]);
    await key("Escape", "selection_set");
    await toggle.click();
    await check(lines);
    await pick();
    await check([branch]);
    const deleted = await key("Delete", "element_delete");
    assert(!deleted.items.some((i) => i.id === branch.id));
    const remaining = deleted.items.filter((i) => i.kind === "connector");
    assert.equal(remaining.length, 7);
    await p.locator("[data-endpoint]").first().waitFor({ state: "detached" });
    console.log("删掉到货后，剩余连接线", remaining.length, "播放数", await pulses.count());
    await check([]);
    await key(mod + "+z", "undo");
    await check([branch]);
    await key(mod + "+Shift+z", "redo");
    await check([]);
    // 同一会话刷新后保留刚删除的现场和动效偏好。
    if (native) {
      await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      await p.waitForLoadState("networkidle");
    }
    await p.reload();
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    await page.waitFor();
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    assert(await toggle.isChecked());
    await check([]);
    await key("Escape", "selection_set");
    await check(remaining);
    // 关掉持续播放，单独追踪一条线。删线时连同临时追踪和尾迹一起卸载。
    await key(mod + "+z", "undo");
    await check([branch]);
    await toggle.click();
    await check([]);
    await p.getByRole("button", { name: "播放流向", exact: true }).click();
    await check([branch]);
    await key("Backspace", "element_delete");
    await p.locator("[data-endpoint]").first().waitFor({ state: "detached" });
    await check([]);
    await toggle.click();
    await check(remaining);
    await key(mod + "+z", "undo");
    await check([branch]);
    await key(mod + "+x", "clipboard");
    await p.locator("[data-endpoint]").first().waitFor({ state: "detached" });
    await check([]);
    // 画布空白处快速按下再松开，拾取结果可能晚于松开。
    const blank = await page.evaluate((el) => {
      const pt = new DOMPoint(30, 30).matrixTransform(el.getScreenCTM());
      return [pt.x, pt.y];
    });
    await p.mouse.click(...blank);
    await check(remaining);
    await p.getByRole("tab", { name: "开始", exact: true }).click();
    await p.getByRole("button", { name: "选择更多选项", exact: true }).click();
    await p.getByRole("menuitem", { name: "选择所有连接线", exact: true }).click();
    await p.waitForFunction(() => document.querySelectorAll("[data-flow-head]").length === 7);
    assert.equal((await call("scene_get", { zoom: 1 })).selection.ids.length, 7);
    const empty = await key("Delete", "element_delete");
    assert(!empty.items.some((i) => i.kind === "connector"));
    await check([]);
    await key("Escape", "selection_set");
    await check([]);
    const canvasMenu = async () => {
      await p.mouse.click(...blank, { button: "right" });
      const menu = p.getByRole("menu", { name: "画布菜单" });
      await menu.waitFor();
      return menu;
    };
    const menu = await canvasMenu();
    assert(await menu.getByRole("menuitem", { name: "选择所有连接线" }).isDisabled());
    await menu.getByRole("menuitem", { name: "更多选择" }).click();
    const dialog = p.getByRole("dialog", { name: "按类型选择" });
    await dialog.getByRole("button", { name: "取消" }).click();
    const all = await canvasMenu();
    const selecting = p.waitForResponse(r => r.url().endsWith("/ipc/selection_all"));
    await all.getByRole("menuitem", { name: /选中全部/ }).click();
    const selected = await (await selecting).json();
    assert.deepEqual(selected.selection.ids, empty.items.map(i => i.id));
    assert.deepEqual(selected.history, empty.history);
    await check([]);
    await key("Escape", "selection_set");
    // 小窗口整页显示时，快速添加不能挡住「在线支付」上下两个节点的文字。
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    await p.getByRole("button", { name: "缩放预设", exact: true }).click();
    await p.getByRole("option", { name: "25%", exact: true }).click();
    await p.waitForFunction(() =>
      Math.abs(document.querySelector('[data-canvas="page"]').getScreenCTM().a - 1 / 3) < 0.00005,
    );
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    const payment = empty.items.find(item => item.raw_text === "在线支付");
    const [px, py] = await page.evaluate((el, item) => {
      const pt = new DOMPoint(item.x + item.width / 2, item.y + item.height / 2)
        .matrixTransform(el.getScreenCTM());
      return [pt.x, pt.y];
    }, payment);
    await p.mouse.move(px, py, {steps: 12});
    await p.locator("[data-glue]").nth(3).waitFor();
    const top = await p.locator("[data-hover-frame]").evaluate(el => el.getBoundingClientRect().top);
    const arrow = await p.locator('[data-quick-add="0"]').boundingBox();
    assert(Math.abs(top - arrow.y - arrow.height / 2 - 12.5) < 0.1, JSON.stringify({top, arrow}));
    assert(Math.abs(arrow.height - 12) < 0.1);
    assert.deepEqual(errors, []);
    console.log(native ? "GPU" : "SVG", "删除、撤销、重做、恢复全页流向通过");
  });
  // 删节点时，其他层上不能跟删的连接线必须保留实际位置，不得缩到原点。
  for (const mode of ["layer", "protected", "hidden", "text"]) {
    await withBridge(join(root, mode + ".db"), async (call, url) => {
      if (!native) await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "保留连线" });
      const nodes = [];
      for (const x of [180, 510]) {
        const box = { x, y: 240, width: 80, height: 40 };
        const node = mode === "text" && !nodes.length
          ? await run("text_insert", { ...box, content: "测试" })
          : await run("element_insert", { ...box, shape: "rectangle", exact: true });
        nodes.push(node.selection.ids[0]);
      }
      const layer = (await run("layer_add", { name: "线路" })).page.active_layer;
      const { selection } = await run("connector_insert", {
        start: { x: 260, y: 260 }, end: { x: 510, y: 260 }, connector: "straight",
      });
      const wire = selection.ids[0];
      const item = (s) => s.items.find((i) => i.id === wire);
      const line = item(await run("element_style_set", { flow_animation: true }));
      if (mode === "protected" || mode === "text") {
        await run("arrange", { action: { kind: "set_protection", aspect: "delete", on: true } });
      } else {
        await run("layer_set", { id: layer, ...(mode === "layer" ? { locked: true } : { visible: false }) });
      }
      const before = await run("selection_set", { ids: [nodes[0]] });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1540, height: 980 } });
      p.setDefaultTimeout(8500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      const viewport = p.locator("[data-canvas-viewport]");
      await viewport.waitFor();
      if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      const key = async (code, cmd) => {
        if (cmd !== "text_commit") await viewport.focus();
        const [response] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          p.keyboard.press(code),
        ]);
        assert(response.ok(), await response.text());
        await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        return response.json();
      };
      const check = (s) => {
        assert.deepEqual(item(s)?.ends, line.ends, mode);
        assert.equal(item(s).path, line.path);
        assert.equal(item(s).flow_animation, true);
      };
      if (mode === "text") {
        await viewport.focus();
        await p.keyboard.press("F2");
        await viewport.locator("[contenteditable=true]").waitFor();
        await p.keyboard.press(mod + "+a");
        await p.keyboard.press("Backspace");
      }
      const deleted = mode === "text"
        ? await key("Escape", "text_commit")
        : await key("Delete", "element_delete");
      assert.equal(deleted.history.undo[0].kind, "delete");
      assert(!deleted.items.some((i) => i.id === nodes[0]));
      assert.equal(deleted.history.undo.length, before.history.undo.length + 1);
      const pulse = p.locator('[data-flow-line="' + wire + '"]');
      if (mode === "hidden") {
        assert.equal(deleted.page.layers.find((l) => l.id === layer).count, 1);
        assert.equal(await pulse.count(), 0);
      } else {
        check(deleted);
        assert.equal(await pulse.count(), 1);
        assert.equal(await pulse.locator("animateMotion").getAttribute("path"), line.path.slice(0, line.flow_path_end));
      }
      assert.equal(deleted.history.undo[0].count, 1);
      const undone = await key(mod + "+z", "undo");
      assert.deepEqual(undone.items, before.items);
      assert.deepEqual(undone.selection.ids, [nodes[0]]);
      const redone = await key(mod + "+Shift+z", "redo");
      assert.deepEqual(redone.items, deleted.items);
      assert.equal(redone.selection, null);
      assert.deepEqual(errors, []);
      await p.close();
      await run("doc_close", { id: doc.id });
      const { scene } = await run("doc_open", { id: doc.id });
      assert.deepEqual(scene.items, deleted.items);
      check(mode === "hidden" ? await run("layer_set", { id: layer, visible: true }) : scene);
      console.log(mode, "删除节点保留线路、流向及历史选区，重开通过");
    });
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
