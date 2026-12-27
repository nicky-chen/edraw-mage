import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-drop-"));
const db = join(root, "test.db");
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser = await launchSmokeBrowser();
let left, right, node, tileId, imageId;
const item = (s, id) => s.items.find((i) => i.id === id);
try {
  await withBridge(db, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const title = "容器自动接纳";
    const doc = await call("doc_new", { title });
    const x = doc.page.width / 2,
      y = doc.page.height / 2;
    const insert = async (shape, dx, dy, width, height) =>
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
    // 成员在容器之前插入，检查加入后可点取且撤销还原层序。
    node = await insert("rectangle", -36, -171, 72, 42);
    left = await insert("container", -255, -72, 218, 202);
    right = await insert("container", 37, -72, 218, 202);
    const before = await call("selection_set", { ids: [], zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 2200, height: 1440 } });
    p.setDefaultTimeout(8000);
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
    const point = (dx, dy) =>
      paper.evaluate(
        (el, xy) => {
          const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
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
    const key = (keys, cmd) => fire(cmd, () => p.keyboard.press(keys));
    const clear = async () => {
      await key("Escape", "selection_set");
      await p.locator("[data-selection]").first().waitFor({ state: "detached" });
    };
    const hint = p.locator('[data-canvas="container-target"]');
    const move = async (from, to, mode, cancel = false) => {
      await p.mouse.move(...(await point(...from)));
      await p.mouse.down();
      await fire("gesture_begin", async () => p.mouse.move(...(await point(...to)), { steps: 9 }));
      if (mode) {
        const marker = hint.locator('[data-drop="' + mode + '"]');
        await marker.waitFor({ state: "visible" });
        assert.equal(await marker.textContent(), mode === "enter" ? "加入容器" : "移出容器");
      } else assert.equal(await hint.count(), 0);
      if (cancel) {
        await key("Escape", "gesture_cancel");
        await p.mouse.up();
      } else await fire("gesture_end", () => p.mouse.up());
      await hint.waitFor({ state: "detached" });
      return call("scene_get", { zoom: 1 });
    };
    const top = [0, -150],
      a = [-146, 32],
      b = [146, 32];
    const canceled = await move(top, a, "enter", true);
    assert.deepEqual(canceled.items, before.items);
    assert.deepEqual(canceled.history, before.history);
    const first = await move(top, a, "enter");
    assert(first.selection.can_detach);
    assert.equal(first.items.at(-1).id, node);
    assert.equal(first.history.undo.length, before.history.undo.length + 1);
    // 在同一容器内拖出副本，提示、取消、落位和撤销都只作用在副本。
    const copyInside = async (cancel) => {
      await p.keyboard.down(mod);
      try {
        return await move(a, [-104, 85], "enter", cancel);
      } finally {
        await p.keyboard.up(mod);
      }
    };
    const aborted = await copyInside(true);
    assert.deepEqual(aborted.items, first.items);
    assert.deepEqual(aborted.history, first.history);
    const copied = await copyInside(false);
    assert(copied.selection.can_detach);
    assert.notEqual(copied.selection.ids[0], node);
    assert.deepEqual(item(copied, node), item(first, node));
    assert.equal(copied.history.undo.length, first.history.undo.length + 1);
    assert.deepEqual((await key(mod + "+z", "undo")).items, first.items);
    const again = await key(mod + "+Shift+z", "redo");
    assert.deepEqual(again.items, copied.items);
    assert(again.selection.can_detach);
    assert.deepEqual((await key(mod + "+z", "undo")).items, first.items);
    assert.deepEqual((await key(mod + "+z", "undo")).items, before.items);
    const redone = await key(mod + "+Shift+z", "redo");
    assert.deepEqual(redone.items, first.items);
    await clear();
    const second = await move(a, b, "enter");
    assert(second.selection.can_detach);
    assert.equal(second.history.undo.length, first.history.undo.length + 1);
    await clear();
    const outside = await move(b, top, "leave");
    assert(!outside.selection.can_detach);
    await key(mod + "+z", "undo");
    await clear();
    await p.mouse.click(...(await point(-200, -58)), { button: "right" });
    const toggle = p.getByRole("menuitemcheckbox", { name: "自动接纳与移出", exact: true });
    await toggle.waitFor();
    assert.equal(await toggle.getAttribute("aria-checked"), "true");
    const off = await fire("arrange", () => toggle.click());
    assert.equal(off.selection.auto_members, false);
    await clear();
    const released = await move(b, a, "leave");
    assert(!released.selection.can_detach);
    await clear();
    await p.getByRole("searchbox", { name: "搜索符号" }).fill("圆角矩形");
    const tile = p.getByRole("button", { name: "圆角矩形", exact: true }).first();
    const dropTile = async (drop, container = false, checkPreview = false) => {
      await tile.scrollIntoViewIfNeeded();
      const box = await tile.boundingBox();
      await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await p.mouse.down();
      await p.mouse.move(...drop, { steps: checkPreview ? 1 : 14 });
      await p.mouse.move(...drop);
      const overlay = p.locator("[data-canvas=library-drop]");
      await (container ? overlay.locator("rect[stroke-dasharray]").first() : overlay).waitFor({
        state: "attached",
      });
      const preview = checkPreview
        ? await overlay.locator("path").first().getAttribute("transform")
        : null;
      const result = await fire("element_insert", () => p.mouse.up());
      await overlay.waitFor({ state: "detached" });
      if (checkPreview) {
        const shape = item(result, result.selection.ids[0]);
        const match = preview?.match(/translate\(([-.\d]+) ([-.\d]+)\)/);
        assert(match && Math.hypot(Number(match[1]) - shape.x, Number(match[2]) - shape.y) < 0.02);
      }
      return result;
    };
    const inserted = await dropTile(await point(...b), true);
    assert(inserted.selection.can_detach);
    tileId = inserted.selection.ids[0];

    // 拖到纸边触发扩页，重做只应选回新图形。
    const expanded = await dropTile(await point(x - 4, 0));
    assert(expanded.page.width > inserted.page.width);
    assert.equal(expanded.selection.ids.length, 1);
    await p.locator("[data-canvas-viewport]").focus();
    const restored = await key(mod + "+z", "undo");
    assert.deepEqual(restored.items, inserted.items);
    assert.equal(restored.selection, null);
    const redoneDrop = await key(mod + "+Shift+z", "redo");
    assert.deepEqual(redoneDrop.items, expanded.items);
    assert.deepEqual(redoneDrop.selection?.ids, expanded.selection.ids);
    assert.deepEqual((await key(mod + "+z", "undo")).items, inserted.items);

    // 关闭自动扩展后，拖向纸角以及继续在同一处拖入，预览、落点和重做都要留在纸内。
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    const auto = p.getByRole("checkbox", { name: "自动扩展", exact: true });
    assert(await auto.isChecked());
    const fixed = await fire("page", () => auto.click());
    await p.getByRole("checkbox", { name: "自动扩展", exact: true, checked: false }).waitFor();
    const atCorner = async () => {
      const result = await dropTile(await point(x - 5, y - 5), false, true);
      assert.equal(result.page.width, fixed.page.width);
      assert.equal(result.page.height, fixed.page.height);
      const shape = item(result, result.selection.ids[0]);
      assert(shape.x >= 0 && shape.y >= 0);
      assert(shape.x + shape.width <= fixed.page.width + 1e-6);
      assert(shape.y + shape.height <= fixed.page.height + 1e-6);
      await p.locator("[data-canvas-viewport]").focus();
      return result;
    };
    const corner = await atCorner();
    const repeat = await atCorner();
    const firstBox = item(corner, corner.selection.ids[0]);
    const nextBox = item(repeat, repeat.selection.ids[0]);
    assert(nextBox.x + nextBox.width <= firstBox.x || nextBox.y + nextBox.height <= firstBox.y);
    assert.equal(repeat.history.undo.length, fixed.history.undo.length + 2);
    assert.deepEqual((await key(mod + "+z", "undo")).items, corner.items);
    assert.deepEqual((await key(mod + "+Shift+z", "redo")).items, repeat.items);
    assert.deepEqual((await key(mod + "+z", "undo")).items, corner.items);
    assert.deepEqual((await key(mod + "+z", "undo")).items, fixed.items);
    const svg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="30" height="20"><rect width="30" height="20"/></svg>';
    // 从文件拖入同样受固定纸面约束，保留 96 DPI 下的原始宽高。
    const cornerPoint = await point(-x + 3, -y + 3);
    const viewport = p.locator("[data-canvas-viewport]");
    const fileDrop = await fire("image_insert", () =>
      viewport.evaluate((el, { svg, xy: [clientX, clientY] }) => {
        const dataTransfer = new DataTransfer();
        dataTransfer.items.add(new File([svg], "corner.svg", { type: "image/svg+xml" }));
        for (const type of ["dragover", "drop"]) {
          el.dispatchEvent(new DragEvent(type, {
            bubbles: true, cancelable: true, dataTransfer, clientX, clientY,
          }));
        }
      }, { svg, xy: cornerPoint }),
    );
    const photo = item(fileDrop, fileDrop.selection.ids[0]);
    assert.deepEqual([photo.kind, photo.x, photo.y, photo.width, photo.height], ["image", 0, 0, 22.5, 15]);
    await viewport.focus();
    assert.deepEqual((await key(mod + "+z", "undo")).items, fixed.items);
    assert.deepEqual(errors, []);
    await p.close();
    const image = await call("image_insert", {
      x: x + 155,
      y: y + 91,
      zoom: 1,
      data_url: "data:image/svg+xml;base64," + Buffer.from(svg).toString("base64"),
    });
    assert(image.selection.can_detach);
    imageId = image.selection.ids[0];
  });
  await withBridge(db, async (call) => {
    const before = await call("doc_restore", { zoom: 1 });
    const select = (id) => call("selection_set", { ids: [id], zoom: 1 });
    assert.equal((await select(left)).selection.auto_members, false);
    const active = await select(right);
    assert(active.selection.auto_members);
    assert.equal(active.selection.bound_members, 2);
    const moved = await call("arrange", { action: { kind: "nudge", dx: 14, dy: 30 }, zoom: 1 });
    for (const id of [right, tileId, imageId])
      assert.equal(item(moved, id).x, item(before, id).x + 14);
    for (const id of [left, node]) assert.deepEqual(item(moved, id), item(before, id));
  });
  console.log(
    native ? "GPU" : "SVG",
    "拖入、移出、换框、提示、层序、取消、撤销、禁用、图库与图片、重启随动通过",
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
