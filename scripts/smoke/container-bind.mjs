import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-container-"));
const db = join(root, "test.db");
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await launchSmokeBrowser();
let outer, inner, leaf, peer, external, crossing;
const get = (s, id) => s.items.find((e) => e.id === id);
const close = (a, b) => assert(Math.abs(a - b) < 0.1, JSON.stringify([a, b]));
try {
  await withBridge(db, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const title = "嵌套容器联动";
    const doc = await call("doc_new", { title });
    const x = doc.page.width / 2,
      y = doc.page.height / 2;
    const add = async (shape, dx, dy, width, height) =>
      (
        await call("element_insert", {
          shape,
          x: x + dx,
          y: y + dy,
          width,
          height,
          exact: true,
          zoom: 1,
        })
      ).selection.ids[0];
    outer = await add("container", -210, -145, 420, 290);
    inner = await add("container", -160, -64, 186, 148);
    leaf = await add("rectangle", -130, -14, 88, 60);
    peer = await add("rectangle", 66, -14, 94, 60);
    external = await add("rectangle", 235, -9, 52, 50);
    const connect = async (a, b) =>
      (
        await call("connector_insert", {
          start: { x: x + a, y: y + 16 },
          end: { x: x + b, y: y + 16 },
          connector: "orthogonal",
          zoom: 1,
        })
      ).selection.ids[0];
    const wires = [await connect(-42, 66), await connect(-42, 66)];
    const spread = await call("arrange", {
      action: { kind: "separate_lines", spacing: 16 },
      zoom: 1,
    });
    assert(wires.every((id) => get(spread, id).height >= 8));
    crossing = await connect(160, 235);
    const before = await call("selection_set", { ids: [], zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1640, height: 1080 } });
    p.setDefaultTimeout(9000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    const paper = p.locator("[data-canvas=page]");
    await paper.waitFor();
    if (native)
      await p
        .locator('canvas[data-native-canvas="gpu"][data-current="true"]')
        .waitFor({ timeout: 20000 });
    const xy = (dx, dy) =>
      paper.evaluate(
        (el, pt) => {
          const q = new DOMPoint(...pt).matrixTransform(el.getScreenCTM());
          return [q.x, q.y];
        },
        [x + dx, y + dy],
      );
    const fire = async (cmd, action) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        action(),
      ]);
      assert(r.ok(), await r.text());
      return r.json();
    };
    const right = async (dx, dy) => p.mouse.click(...(await xy(dx, dy)), { button: "right" });
    const item = (name) => p.getByRole("menuitem", { name, exact: true });
    const key = (s, cmd) => fire(cmd, () => p.keyboard.press(s));
    const undo = () => key(mod + "+z", "undo");
    const clear = async () => {
      await key("Escape", "selection_set");
      await p.locator("[data-selection]").first().waitFor({ state: "detached" });
    };
    await right(-185, -120);
    const menu = item("整理容器 (3)");
    await menu.focus();
    await menu.press("ArrowRight");
    const bound = await fire("arrange", () => item("绑定内部对象").click());
    assert.equal(bound.selection.bound_members, 2);
    assert.equal(bound.history.undo.length, before.history.undo.length + 1);
    // 绑定仅改成员的归属，撤销、重做都应保留用户选中的外框。
    const redo = () => key(mod + "+Shift+z", "redo");
    await p.locator("[data-canvas-viewport]").focus();
    const unbound = await undo();
    assert.deepEqual(unbound.selection.ids, [outer]);
    assert.equal(unbound.selection.bound_members, 0);
    const rebound = await redo();
    assert.deepEqual(rebound.selection.ids, [outer]);
    assert.equal(rebound.selection.bound_members, 2);
    // 重做删除后不能选中留下的成员，否则再按一次 Delete 会删掉内部图和连线。
    const removed = await key("Delete", "element_delete");
    assert.equal(removed.history.undo[0].count, 1);
    assert.equal(removed.selection, null);
    assert.deepEqual(removed.items.map((e) => e.id), bound.items.map((e) => e.id).filter((id) => id !== outer));
    const restoredFrame = await undo();
    assert.deepEqual(restoredFrame.items, bound.items);
    assert.deepEqual(restoredFrame.selection.ids, [outer]);
    assert.equal(restoredFrame.selection.bound_members, 2);
    const redone = await redo();
    assert.equal(redone.selection, null);
    await p.locator("[data-selection]").first().waitFor({ state: "detached" });
    await p.keyboard.press("Delete");
    const repeated = await call("scene_get", { zoom: 1 });
    assert.deepEqual(repeated.items, removed.items);
    assert.deepEqual(repeated.history, redone.history);
    const back = await undo();
    assert.deepEqual(back.items, bound.items);
    assert.deepEqual(back.selection.ids, [outer]);
    await p.locator("[data-selection]").first().waitFor();
    // 实际执行页面对齐，框内两层成员和手动分开的内部线保持局部形状，跨框线只移动一端。
    await p
      .locator('[data-ribbon-tab="home"]')
      .getByRole("button", { name: "对齐", exact: true })
      .click();
    const aligned = await fire("arrange", () => item("左对齐").click());
    const dxAlign = get(aligned, outer).x - get(bound, outer).x;
    assert(dxAlign < -1);
    for (const id of [inner, leaf, peer, ...wires]) {
      close(get(aligned, id).x - get(bound, id).x, dxAlign);
      close(get(aligned, id).y, get(bound, id).y);
    }
    for (const id of wires) assert.equal(get(aligned, id).path, get(bound, id).path);
    assert.deepEqual(get(aligned, external), get(bound, external));
    close(get(aligned, crossing).ends[0].x - get(bound, crossing).ends[0].x, dxAlign);
    assert.deepEqual(get(aligned, crossing).ends[1], get(bound, crossing).ends[1]);
    await p.locator("[data-canvas-viewport]").focus();
    const undoAlign = await undo();
    assert.deepEqual(undoAlign.items, bound.items);
    assert.deepEqual(undoAlign.selection.ids, [outer]);
    // 水平位置保护不能让外框在垂直移动时丢下成员，也不能让成员在锁定轴上单独跑掉。
    const lockX = async () => {
      await p
        .locator('[data-ribbon-tab="home"]')
        .getByRole("button", { name: "锁定：更多选项", exact: true })
        .click();
      const on = await fire("arrange", () =>
        p.getByRole("menuitemcheckbox", { name: "锁定水平位置", exact: true }).click(),
      );
      await p.keyboard.press("Escape");
      await p.locator("[data-canvas-viewport]").focus();
      return on;
    };
    const dragOuter = async () => {
      await p.mouse.move(...(await xy(-185, -120)));
      await p.mouse.down();
      const started = p.waitForResponse((r) => r.url().endsWith("/ipc/gesture_begin"));
      await p.mouse.move(...(await xy(-157, -86)), { steps: 6 });
      await started;
      await fire("gesture_end", () => p.mouse.up());
      return call("scene_get", { zoom: 1 });
    };
    const verticalStep = (guarded, moved) => {
      const offset = get(moved, outer).y - get(guarded, outer).y;
      for (const id of [outer, inner, leaf, peer, ...wires]) {
        close(get(moved, id).y - get(guarded, id).y, offset);
        close(get(moved, id).x, get(guarded, id).x);
      }
      for (const id of wires) assert.equal(get(moved, id).path, get(guarded, id).path);
      assert.deepEqual(get(moved, external), get(guarded, external));
      assert.equal(moved.history.undo.length, guarded.history.undo.length + 1);
      return offset;
    };
    const checkProtected = async (guarded) => {
      const still = await key("Shift+ArrowRight", "arrange");
      assert.deepEqual(still.items, guarded.items);
      assert.deepEqual(still.history, guarded.history);
      const down = await key("Shift+ArrowDown", "arrange");
      assert(verticalStep(guarded, down) > 0);
      assert.deepEqual((await undo()).items, guarded.items);
      assert.deepEqual((await key(mod + "+Shift+z", "redo")).items, down.items);
      assert.deepEqual((await undo()).items, guarded.items);
    };
    await checkProtected(await lockX());
    assert.deepEqual((await undo()).items, bound.items);
    await clear();
    await p.mouse.click(...(await xy(-90, 14)));
    await lockX();
    await clear();
    await p.mouse.click(...(await xy(-185, -120)));
    await p.locator("[data-selection]").first().waitFor();
    const guarded = await call("scene_get", { zoom: 1 });
    assert.deepEqual(guarded.selection.ids, [outer]);
    await checkProtected(guarded);
    assert(verticalStep(guarded, await dragOuter()) > 20);
    assert.deepEqual((await undo()).items, guarded.items);
    await p
      .locator('[data-ribbon-tab="home"]')
      .getByRole("button", { name: "对齐", exact: true })
      .click();
    assert(await item("左对齐").isDisabled());
    const top = await fire("arrange", () => item("上对齐").click());
    assert(verticalStep(guarded, top) < -1);
    await p.locator("[data-canvas-viewport]").focus();
    assert.deepEqual((await undo()).items, guarded.items);
    await p
      .locator('[data-ribbon-tab="home"]')
      .getByRole("button", { name: "大小", exact: true })
      .click();
    const panel = p.getByRole("menu", { name: "大小", exact: true });
    assert(await panel.getByRole("textbox", { name: "X", exact: true }).isDisabled());
    assert(await panel.getByRole("textbox", { name: "Y", exact: true }).isEnabled());
    await p.keyboard.press("Escape");
    await p.locator("[data-canvas-viewport]").focus();
    assert.deepEqual((await undo()).items, bound.items);
    await clear();
    await p.mouse.click(...(await xy(-185, -120)));
    await p.locator("[data-selection]").first().waitFor();
    const step = await key("ArrowRight", "arrange");
    const delta = get(step, outer).x - get(before, outer).x;
    assert(delta > 0);
    for (const id of [inner, leaf, peer]) close(get(step, id).x - get(before, id).x, delta);
    assert.deepEqual(get(step, external), get(before, external));
    await undo();
    await clear();
    // 整页整理不得把已绑定成员当作独立节点。记录预览、取消、实际应用和撤回。
    const labels = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8"));
    const button = (name, parent = p) => parent.getByRole("button", { name, exact: true }).first();
    const designMenu = async (label) => {
      await button(
        labels.ribbon.moreOptionsNamed.replace("{{name}}", labels.ribbon.oneClickBeautify),
      ).click();
      await item(label).click();
    };
    await p.getByRole("tab", { name: labels.tabs.design, exact: true }).click();
    const dialog = p.getByRole("dialog", { name: labels.autoLayout.title });
    const initial = await call("scene_get", { zoom: 1 });
    const layout = async () =>
      fire("layout_preview", () => designMenu(labels.replaceColors.layout));
    await layout();
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual((await call("scene_get", { zoom: 1 })).history, initial.history);
    let recommended;
    for (const mode of ["tree_down", "tree_right", "layered", "circle", "grid", "tidy"]) {
      let result;
      if (mode === "tidy") {
        result = await fire("arrange", () => designMenu(labels.autoLayout.tidy));
        assert.deepEqual(result.items, recommended);
      } else {
        let preview = await layout();
        if (mode !== "tree_down")
          preview = await fire("layout_preview", () =>
            button(labels.autoLayout.mode[mode], dialog).click(),
          );
        result = await fire("arrange", () => button(labels.common.apply, dialog).click());
        assert.deepEqual(result.items, preview.page.items);
        if (mode === "tree_down") recommended = result.items;
      }
      assert.equal(result.history.undo.length, initial.history.undo.length + 1);
      const du = get(result, outer).x - get(initial, outer).x,
        dv = get(result, outer).y - get(initial, outer).y;
      for (const id of [inner, leaf, peer, ...wires]) {
        close(get(result, id).x - get(initial, id).x, du);
        close(get(result, id).y - get(initial, id).y, dv);
      }
      for (const id of wires) assert.equal(get(result, id).path, get(initial, id).path);
      for (const [index, node] of [peer, external].entries()) {
        for (const coord of ["x", "y"])
          close(
            get(result, crossing).ends[index][coord] - get(initial, crossing).ends[index][coord],
            get(result, node)[coord] - get(initial, node)[coord],
          );
      }
      const restored = await undo();
      assert.deepEqual(restored.items, initial.items);
      if (restored.selection?.ids.length) await clear();
    }
    await p.getByRole("tab", { name: labels.tabs.home, exact: true }).click();
    await p.locator("[data-canvas-viewport]").focus();
    const moved = await dragOuter();
    const dx = get(moved, outer).x - get(before, outer).x;
    const dy = get(moved, outer).y - get(before, outer).y;
    assert(dx > 18 && dy > 20);
    for (const id of [inner, leaf, peer]) {
      close(get(moved, id).x - get(before, id).x, dx);
      close(get(moved, id).y - get(before, id).y, dy);
    }
    assert.deepEqual(get(moved, external), get(before, external));
    for (const id of wires) {
      close(get(moved, id).x - get(before, id).x, dx);
      close(get(moved, id).y - get(before, id).y, dy);
      assert.equal(get(moved, id).path, get(before, id).path);
    }
    const start = get(before, crossing).ends,
      end = get(moved, crossing).ends;
    close(end[0].x - start[0].x, dx);
    close(end[0].y - start[0].y, dy);
    assert.deepEqual(end[1], start[1]);
    await undo();
    await clear();
    await right(-90, 14);
    const detached = await fire("arrange", () => item("脱离容器").click());
    assert(!detached.selection.can_detach);
    await undo();
    await clear();
    await right(-185, -120);
    const released = await fire("arrange", () => item("解除成员绑定 (2)").click());
    assert.equal(released.selection.bound_members, 0);
    const undoRelease = await undo();
    assert.deepEqual(undoRelease.selection.ids, [outer]);
    assert.equal(undoRelease.selection.bound_members, 2);
    assert.deepEqual((await redo()).selection.ids, [outer]);
    await undo();
    assert.deepEqual(errors, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    const before = await call("doc_restore", { zoom: 1 });
    const select = (ids) => call("selection_set", { ids, zoom: 1 });
    assert.equal((await select([outer])).selection.bound_members, 2);
    assert.equal((await select([inner])).selection.bound_members, 1);
    await select([outer, inner, leaf]);
    const nudged = await call("arrange", { action: { kind: "nudge", dx: 36, dy: 24 }, zoom: 1 });
    for (const id of [outer, inner, leaf, peer]) close(get(nudged, id).x - get(before, id).x, 36);
    await select([outer, leaf, external]);
    const mixed = await call("arrange", { action: { kind: "nudge", dx: 17, dy: -12 }, zoom: 1 });
    for (const id of [outer, inner, leaf, peer, external]) {
      close(get(mixed, id).x - get(nudged, id).x, 17);
      close(get(mixed, id).y - get(nudged, id).y, -12);
    }
    for (const [index, tip] of get(nudged, crossing).ends.entries()) {
      close(get(mixed, crossing).ends[index].x - tip.x, 17);
      close(get(mixed, crossing).ends[index].y - tip.y, -12);
    }
    assert.deepEqual((await call("undo", { zoom: 1 })).items, nudged.items);
    assert.deepEqual((await call("redo", { zoom: 1 })).items, mixed.items);
    await call("undo", { zoom: 1 });
    await select([outer]);
    const copy = await call("clipboard", { action: "duplicate", zoom: 1 });
    assert.equal(copy.selection.ids.length, 6);
    const copiedOuter = copy.items.find(
      (e) => copy.selection.ids.includes(e.id) && e.width === 420,
    );
    assert.equal((await select([copiedOuter.id])).selection.bound_members, 2);
    const after = await call("arrange", { action: { kind: "nudge", dx: 21, dy: 10 }, zoom: 1 });
    for (const id of copy.selection.ids) close(get(after, id).x - get(copy, id).x, 21);
    for (const id of [outer, inner, leaf, peer, external])
      assert.deepEqual(get(after, id), get(copy, id));
    // 订单模板允许独立容器。泳道和业务流程模板仍由专用工具接管。
    for (const template of ["order", "purchase", "invoice"]) {
      await call("doc_new_from_template", { template, title: template, zoom: 1 });
      const insert = async (shape, x, y, width, height) =>
        (await call("element_insert", { shape, x, y, width, height, exact: true, zoom: 1 }))
          .selection.ids[0];
      const frame = await insert("container", 100, 100, 360, 240);
      const member = await insert("rectangle", 165, 200, 80, 40);
      const { selection } = await select([frame]);
      assert.equal(selection.members?.includes(member) ?? false, template === "order");
    }
  });
  console.log(
    native ? "GPU" : "SVG",
    "嵌套绑定、方向键、拖框、单个脱离、整框解除、撤销、重启、父子去重与副本独立通过",
  );
  // 右下角的外框在适应内容时不能因补留白越过纸面，网格排版需要整体向内移。
  await withBridge(join(root, "edge.db"), async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "贴边容器" });
    const { page } = await run("page", { action: { kind: "set_auto_expand", enabled: false } });
    const x = page.width - 194, y = page.height - 162;
    const add = async (shape, dx, dy, width, height) =>
      (await run("element_insert", { shape, x: x + dx, y: y + dy, width, height, exact: true })).selection.ids[0];
    const frame = await add("container", 0, 0, 192, 160);
    const children = [await add("rectangle", 10, 72, 88, 34), await add("rectangle", 99, 124, 88, 34)];
    const before = await run("selection_set", { ids: [frame] });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1860, height: 1420 } });
    p.setDefaultTimeout(6500);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const paper = p.locator("[data-canvas=page]");
    await paper.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const fire = async (cmd, action) => {
      const [response] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        action(),
      ]);
      assert(response.ok(), await response.text());
      return response.json();
    };
    const item = (name) => p.getByRole("menuitem", { name, exact: true });
    const key = async (code, cmd) => {
      await p.locator("[data-canvas-viewport]").focus();
      return fire(cmd, () => p.keyboard.press(code));
    };
    for (const label of ["适应内部对象", "网格"]) {
      const at = await paper.evaluate((el, pt) => {
        const q = new DOMPoint(...pt).matrixTransform(el.getScreenCTM());
        return [q.x, q.y];
      }, [x + 38, y + 20]);
      await p.mouse.click(...at, { button: "right" });
      const menu = item("整理容器 (2)");
      await menu.focus();
      await menu.press("ArrowRight");
      const packed = await fire("arrange", () => item(label).click());
      const box = get(packed, frame);
      assert(box.x >= 0 && box.y >= 0);
      assert(box.x + box.width <= page.width + 1e-6);
      assert(box.y + box.height <= page.height + 1e-6);
      assert.deepEqual(packed.selection.ids, [frame]);
      assert.equal(packed.history.undo.length, before.history.undo.length + 1);
      for (const id of children) {
        const child = get(packed, id);
        assert(child.x >= box.x && child.y >= box.y);
        assert(child.x + child.width <= box.x + box.width + 1e-6);
        assert(child.y + child.height <= box.y + box.height + 1e-6);
        if (label === "适应内部对象") assert.deepEqual(child, get(before, id));
      }
      const restored = await key(mod + "+z", "undo");
      assert.deepEqual(restored.items, before.items);
      assert.deepEqual(restored.selection.ids, [frame]);
      const redone = await key(mod + "+Shift+z", "redo");
      assert.deepEqual(redone.items, packed.items);
      assert.deepEqual(redone.selection.ids, [frame]);
      await key(mod + "+z", "undo");
    }
    await p.close();
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
