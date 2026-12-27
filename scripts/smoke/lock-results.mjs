// 使用独立内存库，核对锁定操作后的真实选区、拖动结果和撤销记录。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const mode of [{ locked: true }, { visible: false }]) {
    await withBridge(":memory:", async (call, url) => {
      if (!native) await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "图层不可写" });
      const before = await run("layer_set", { id: null, ...mode });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1536, height: 940 } });
      p.setDefaultTimeout(6000);
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      await p.locator("[data-canvas-viewport]").waitFor();
      await p.locator('aside input[type="search"]').first().fill("判定");
      const tile = p.getByRole("button", { name: "判断", exact: true }).first();
      const act = async (cmd, fn) => {
        const [response] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          fn(),
        ]);
        return response;
      };
      const rejected = await act("element_insert", () => tile.click());
      assert.equal((await rejected.json()).code, "invalid_input");
      await p.getByText(/没有可编辑的图层/).first().waitFor();
      const after = await run("scene_get");
      assert.deepEqual(after.page.layers, before.page.layers);
      assert.deepEqual(after.history, before.history);
      assert.equal(after.selection, null);
      const undo = () => act("undo", () => p.getByRole("button", { name: "撤销", exact: true }).first().click());
      const restored = await (await undo()).json();
      assert.equal(restored.page.layers[0].visible, true);
      assert.equal(restored.page.layers[0].locked, false);
      const inserted = await (await act("element_insert", () => tile.click())).json();
      assert.equal(inserted.items.length, 1);
      assert.equal(inserted.history.undo.length, 1);
      assert.deepEqual((await (await undo()).json()).items, before.items);
      await p.close();
    });
    await withBridge(":memory:", async (call, url) => {
      if (!native) await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "跨层粘贴" });
      const rect = (x) => run("element_insert", {
        shape: "rectangle", x, y: 120, width: 48, height: 32, exact: true,
      });
      const original = (await rect(100)).items[0];
      await run("selection_all");
      await run("clipboard", { action: "copy" });
      await run("layer_set", { id: null, ...mode });
      await assert.rejects(run("clipboard", { action: "paste" }), /没有可编辑的图层/);
      await assert.rejects(run("clipboard_import", { text: "未写入" }), /没有可编辑的图层/);
      const target = (await run("layer_add", { name: "可编辑" })).page.active_layer;
      const before = await rect(300);
      const p = await browser.newPage({ locale: "zh-CN" });
      p.setDefaultTimeout(8000);
      await p.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { value: { readText: async () => "" } });
      });
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      await p.locator("[data-canvas-viewport]").focus();
      const press = async (key, cmd) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          p.keyboard.press(mod + "+" + key),
        ]);
        assert(r.ok(), await r.text());
        return r.json();
      };
      const after = await press("v", "clipboard");
      assert.deepEqual(after.page.layers[0], before.page.layers[0]);
      assert.equal(after.page.active_layer, target);
      assert.equal(after.page.layers[1].count, 2);
      const copy = after.items.find((item) => item.id === after.selection.ids[0]);
      assert(!copy.locked);
      assert.equal(copy.x, original.x + 20);
      assert.equal(copy.y, original.y + 20);
      assert.deepEqual((await press("z", "undo")).items, before.items);
      assert.deepEqual((await press("Shift+z", "redo")).items, after.items);
      await p.close();
      await run("layer_set", { id: null, visible: true, locked: false });
      const text = await run("clipboard_import", { text: "当前层文本" });
      assert.equal(text.page.active_layer, target);
      assert.deepEqual(text.page.layers.map((l) => l.count), [1, 3]);
      assert.equal((await run("undo")).page.layers[1].count, 2);
      console.log(mode, "原层不可写时副本进入当前层，失败不丢剪贴板和偏移，撤销重做通过");
    });
  }
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const doc = await run("doc_new", { title: "锁定检查" });
    const cx = doc.page.width / 2,
      cy = doc.page.height / 2;
    const box = (dx) =>
      run("element_insert", {
        shape: "rectangle",
        x: cx + dx - 36,
        y: cy - 108,
        width: 72,
        height: 56,
        exact: true,
      });
    const source = await box(-144);
    await run("ports_edit", {
      action: {
        kind: "add",
        id: source.selection.ids[0],
        point: { x: cx - 160, y: cy - 108 },
      },
    });
    await box(0);
    await run("connector_insert", {
      start: { x: cx - 130, y: cy + 95 },
      end: { x: cx + 130, y: cy + 95 },
      connector: "orthogonal",
    });
    const layer = (await run("layer_add", { name: "背景" })).page.active_layer;
    await box(144);
    await run("layer_set", { id: layer, locked: true });
    const initial = await run("selection_set", { ids: [] });
    const [a, b, line, background] = initial.items;
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1536, height: 940 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("response", (r) => {
      if (r.url().includes("/ipc/") && !r.ok()) errors.push(r.url());
    });
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const sheet = p.locator("[data-canvas=page]");
    const viewport = p.locator("[data-canvas-viewport]");
    const tools = p.locator("[data-selection-tools]");
    const home = p.locator('[data-ribbon-tab="home"]');
    const button = (root, name) => root.getByRole("button", { name, exact: true });
    const unlock = button(tools, "解除锁定");
    const point = (dx, dy) =>
      sheet.evaluate(
        (el, xy) => {
          const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        [cx + dx, cy + dy],
      );
    const paint = () =>
      p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
          ),
      );
    const act = async (cmd, fn) => {
      await Promise.all([
        p.waitForResponse(
          (r) =>
            r.url().endsWith("/ipc/" + cmd) ||
            (r.url().endsWith("/ipc/scene_interaction") &&
              { selection_pick: "pick", gesture_end: "end" }[cmd] ===
                r.request().postDataJSON().req.action.kind),
        ),
        fn(),
      ]);
      await paint();
      return run("scene_get");
    };
    const pick = (dx, dy = -80) =>
      act("selection_pick", async () => p.mouse.click(...(await point(dx, dy))));
    const key = async (cmd, code) => {
      await viewport.focus();
      return act(cmd, () => p.keyboard.press(mod + "+" + code));
    };
    await sheet.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();

    assert.deepEqual((await pick(-144)).selection.ids, [a.id]);
    const locked = await act("arrange", () => button(home, "锁定").click());
    assert(locked.items[0].locked);
    assert.equal(locked.custom_ports.length, 0);
    await unlock.waitFor();
    assert.equal(await tools.count(), 1);
    assert.equal(
      await p.locator("[data-glue],[data-quick-add],[data-handle],[data-format-tools]").count(),
      0,
    );
    await p.keyboard.down("Shift");
    const mixed = await pick(0);
    await p.keyboard.up("Shift");
    assert.deepEqual(mixed.selection.ids, [a.id, b.id]);
    await p.mouse.click(...(await point(0, -80)), { button: "right" });
    const menu = (id) => p.locator('[data-menu-id="' + id + '"]');
    await menu("unlock").waitFor();
    assert(await menu("lock").isEnabled());
    const freed = await act("arrange", () => menu("unlock").click());
    assert.deepEqual(freed.items, initial.items);
    assert.equal(freed.custom_ports.length, 1);
    assert.deepEqual(freed.custom_ports, initial.custom_ports);
    assert.deepEqual(freed.selection.ids, mixed.selection.ids);
    const undone = await key("undo", "z");
    assert.deepEqual(undone.items, locked.items);
    assert.deepEqual(undone.selection.ids, mixed.selection.ids);
    const both = await key("arrange", "l");
    assert(both.items[0].locked && both.items[1].locked);
    assert.deepEqual((await act("arrange", () => unlock.click())).items, initial.items);
    console.log("功能区、右键、快捷键、浮动解锁与撤销通过");

    await pick(0, 190);
    assert.deepEqual((await pick(-70, 95)).selection.ids, [line.id]);
    await button(home, "锁定：更多选项").click();
    const protectedLine = await act("arrange", () =>
      p.getByRole("menuitemcheckbox", { name: "锁定起点" }).click(),
    );
    if (await p.getByRole("menu", { name: "锁定", exact: true }).isVisible())
      await p.keyboard.press("Escape");
    assert(protectedLine.items[2].protection.start);
    await p.locator('[data-protected-end="0"]').waitFor();
    assert.equal(await p.locator("[data-endpoint]").count(), 1);
    assert(await p.locator('[data-endpoint="1"]').isVisible());
    const drag = async (dx) => {
      await p.mouse.move(...(await point(dx, 95)));
      await p.mouse.down();
      await p.mouse.move(...(await point(dx, 145)), { steps: 6 });
      await p.mouse.up();
    };
    await p.mouse.dblclick(...(await point(-130, 95)));
    await paint();
    assert.equal(await viewport.locator('[contenteditable="true"]').count(), 0);
    await drag(-130);
    await paint();
    const stopped = await run("scene_get");
    assert.deepEqual(stopped.items, protectedLine.items);
    assert.deepEqual(stopped.history, protectedLine.history);
    assert(!stopped.gesture_token);
    const moved = await act("gesture_end", () => drag(130));
    assert.deepEqual(moved.items[2].ends[0], line.ends[0]);
    assert.notDeepEqual(moved.items[2].ends[1], line.ends[1]);
    await key("arrange", "l");
    await unlock.waitFor();
    assert.equal(
      await p
        .locator("[data-route-index],[data-endpoint],[data-waypoint],[data-bend-handle]")
        .count(),
      0,
    );
    const restored = await act("arrange", () => unlock.click());
    assert.deepEqual(restored.items, moved.items);
    assert.equal(await p.locator("[data-endpoint]").count(), 1);
    console.log("锁定端点不可拖、另一端可拖、整线解锁保留分项保护通过");

    assert.deepEqual((await pick(144)).selection.ids, [background.id]);
    await button(tools, "打开图层面板").click();
    assert.equal(await unlock.count(), 0);
    const layerRow = p.locator("[data-locked-selection]");
    assert.equal(await layerRow.getAttribute("aria-label"), "背景");
    assert(
      await button(layerRow, "解锁图层「背景」").evaluate((el) => document.activeElement === el),
    );
    const toDefault = button(p, "把选中的元素移到图层「默认图层」");
    assert(await toDefault.isDisabled());
    const layerEdit = await act("layer_set", () => button(p, "解锁图层「背景」").click());
    assert(!layerEdit.items[3].layer_locked);
    assert(!layerEdit.items[3].locked);
    assert.equal(await layerRow.count(), 0);
    assert(await button(p, "把选中的元素移到图层「背景」").isDisabled());
    const transferred = await act("layer_move_elements", () => toDefault.click());
    assert.deepEqual(
      transferred.page.layers.map((l) => l.count),
      [4, 0],
    );
    assert(await toDefault.isDisabled());
    const back = await key("undo", "z");
    assert.deepEqual(back.page.layers, layerEdit.page.layers);
    assert.deepEqual(errors, []);
    console.log("图层锁仅通过图层面板解除");
    await p.close();
  });
} finally {
  await browser.close();
}
