import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "em-layer-import-"));
const db = join(dir, "test.db");
const check = (scene) => {
  assert.deepEqual(scene.page.layers.map((l) => [l.name, l.visible, l.locked, l.active]), [
    ["", true, false, false], ["框架", true, true, false],
    ["流程", true, false, true], ["注释", false, false, false],
  ]);
  assert.equal(scene.items.length, 4);
  const [panel, badge, line, task] = scene.items;
  assert.equal(panel.raw_text, "面板");
  assert(panel.locked && panel.layer_locked && badge.locked && badge.layer_locked);
  assert(!task.locked && !task.layer_locked);
  assert.equal(task.raw_text, "任务");
  assert(panel.group_id && panel.group_id === badge.group_id);
  assert.deepEqual([badge.x, badge.y], [219, 99]);
  assert.deepEqual(line.ends, [{ x: 231, y: 105 }, { x: 300, y: 87 }]);
};
try {
  await withBridge(db, async (call, url) => {
    if (process.env.EM_SVG) await useSvgFixture(call);
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (error) => errors.push(error.message));
    const btn = (name) => p.getByRole("button", { name, exact: true }).first();
    const action = async (name, cmd) => {
      const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await btn(name).click();
      const result = await response;
      assert(result.ok(), await result.text());
      return result.json();
    };
    await p.goto(url);
    const chooser = p.waitForEvent("filechooser");
    await btn("导入").click();
    await (await chooser).setFiles("src-tauri/src/engine/drawio/fixtures/layers.drawio");
    await p.locator("[data-canvas=page]").waitFor();
    const first = await call("scene_get", { zoom: 1 });
    check(first);
    const panel = first.items[0];
    const edit = p.locator('[data-canvas-viewport] [contenteditable="true"]');
    const doubleClick = async () => {
      const bounds = await p.locator("[data-canvas=page]").boundingBox();
      await p.mouse.dblclick(
        bounds.x + (panel.x + panel.width / 2) * bounds.width / first.page.width,
        bounds.y + (panel.y + panel.height / 2) * bounds.height / first.page.height,
      );
    };
    const pick = p.waitForResponse((r) => r.url().endsWith("/selection_pick"));
    await doubleClick();
    const picked = await (await pick).json();
    assert(picked.selection.ids.includes(panel.id) && picked.selection.all_locked);
    assert(!picked.selection.rotatable && !picked.selection.resizable);
    assert.equal(await edit.count(), 0);
    await btn("图层").click();
    await p.getByRole("dialog", { name: "图层" }).waitFor();
    const popup = p.locator("[data-layer-popup]");
    const dialog = popup.getByRole("dialog");
    assert.deepEqual(first.page.layers.map(l => l.count), [0, 2, 2, 2]);
    await dialog.getByRole("listitem", { name: "注释" }).getByText("图形：2").waitFor();
    await btn("固定图层面板").click();
    await p.locator("footer").getByTitle("选择页面").click();
    assert(await dialog.isVisible());
    await p.keyboard.press("Escape");
    assert(await dialog.isVisible());
    await btn("固定图层面板").click();
    await p.locator("footer").getByTitle("选择页面").click();
    await dialog.waitFor({state:"hidden"});
    await p.keyboard.press("Escape");
    await btn("图层").click();
    // 非空层确认框独立于临时浮窗。取消和 Esc 都不写历史，确认只落一步。
    // 双击先选整组，再进组，取弹窗打开前的最终选区。
    const beforeRemoval = await call("scene_get", {zoom:1});
    const removal = p.getByRole("dialog", { name: "删除图层", exact: true });
    const openRemoval = async () => {
      await btn("删除图层").click();
      await removal.getByText("「流程」包含 2 个图形").waitFor();
      assert.equal(await removal.getByRole("combobox").inputValue(), "");
      assert.equal(await removal.getByRole("option").count(), 1);
    };
    await openRemoval();
    await p.keyboard.press("Escape");
    await removal.waitFor({state:"hidden"});
    assert(await dialog.isVisible());
    assert(await btn("删除图层").evaluate(el => document.activeElement === el));
    await openRemoval();
    await removal.getByRole("radio", {name: "同时删除图形"}).click();
    assert(await removal.getByRole("combobox").isDisabled());
    await removal.getByRole("button", {name: "取消"}).click();
    assert(await dialog.isVisible());
    const cancelled = await call("scene_get", {zoom:1});
    assert.deepEqual(cancelled.history, beforeRemoval.history);
    assert.deepEqual(cancelled.selection, beforeRemoval.selection);
    await openRemoval();
    const transfer = await action("转移并删层","layer_remove");
    assert.deepEqual(transfer.page.layers.map(l=>l.count), [2,2,2]);
    assert.equal(transfer.items.length,4);
    assert.equal(transfer.history.undo[0].kind, "layer.remove");
    await removal.waitFor({state:"hidden"});
    check(await action("撤销","undo"));
    await btn("图层").click();
    await openRemoval();
    await removal.getByRole("radio", {name: "同时删除图形"}).click();
    const deleted = await action("删除图层和 2 个图形","layer_remove");
    assert.deepEqual(deleted.page.layers.map(l=>l.count), [0,2,2]);
    assert.equal(deleted.items.length,2);
    assert.equal(deleted.history.undo[0].kind, "layer.discard");
    await removal.waitFor({state:"hidden"});
    await btn("撤销历史").click();
    const discardStep = p.getByRole("menuitem",{name:"删除图层和图形",exact:true});
    const restored = p.waitForResponse(r=>r.url().endsWith("/ipc/undo_to"));
    await discardStep.click();
    check(await (await restored).json());
    await btn("重做历史").click();
    await discardStep.waitFor();
    await p.keyboard.press("Escape");
    await btn("图层").click();
    // 宿主失焦漏发抬手时，图层快照不能把待丢弃的短线重新写回。
    const point = { x: 320, y: 230 };
    const unfinished = await call("gesture_begin", {
      kind: { kind: "connect", start: { kind: "free", point }, plain: true },
      ...point, zoom: 1,
    });
    assert.equal(unfinished.items.length, first.items.length + 1);
    const shown = await action("显示图层「注释」", "layer_set");
    const late = await call("gesture_end", { ...point, shift: false, zoom: 1 });
    assert.deepEqual(late.items, shown.items);
    assert.deepEqual(late.history, shown.history);
    assert.equal(shown.items.length, 6);
    assert.equal(shown.history.undo[0].kind, "layer.visibility");
    assert.equal(shown.items[4].raw_text, "稍后检查");
    assert.equal(shown.items[5].kind, "connector");
    // 原生双击包含两次 click。改名或取消都不能顺带切换当前层。
    const noteName = dialog.getByRole("button", { name: "注释", exact: true });
    const rename = dialog.getByRole("textbox", { name: "图层名称" });
    await noteName.dblclick();
    await rename.fill("暂不更名");
    await rename.press("Escape");
    assert(await noteName.evaluate(el => document.activeElement === el));
    const skippedRename = await call("scene_get", { zoom: 1 });
    assert.deepEqual(skippedRename.page.layers, shown.page.layers);
    assert.deepEqual(skippedRename.history, shown.history);
    await p.keyboard.press("F2");
    await rename.fill("复核");
    const renamedResponse = p.waitForResponse(r => r.url().endsWith("/ipc/layer_rename"));
    await rename.press("Enter");
    const renamed = await (await renamedResponse).json();
    assert.equal(renamed.page.layers[3].name, "复核");
    assert.equal(renamed.page.active_layer, shown.page.active_layer);
    assert.equal(renamed.history.undo.length, shown.history.undo.length + 1);
    assert.equal(renamed.history.undo[0].kind, "layer.rename");
    assert.deepEqual((await action("撤销", "undo")).page.layers, shown.page.layers);
    await btn("图层").click();
    // 临时面板在捕获阶段关闭，外部点击仍应提交编辑完成的名字。
    await noteName.dblclick();
    await rename.fill("已复核");
    const blurResponse = p.waitForResponse(r => r.url().endsWith("/ipc/layer_rename"));
    await p.locator("footer").getByTitle("选择页面").click();
    assert.equal((await (await blurResponse).json()).page.layers[3].name, "已复核");
    await dialog.waitFor({ state: "hidden" });
    await p.keyboard.press("Escape");
    assert.deepEqual((await action("撤销", "undo")).page.layers, shown.page.layers);
    await btn("图层").click();
    const activated = await action("注释", "layer_set");
    assert.equal(activated.page.active_layer, shown.page.layers[3].id);
    assert.equal(activated.history.undo[0].kind, "layer.activate");
    assert.deepEqual((await action("撤销", "undo")).page.layers, shown.page.layers);
    await btn("图层").click();
    const unlocked = await action("解锁图层「框架」", "layer_set");
    assert.equal(unlocked.page.layers[1].locked, false);
    assert.equal(unlocked.history.undo[0].kind, "layer.lock");
    assert(!unlocked.items[0].locked && !unlocked.items[0].layer_locked);
    await doubleClick();
    await edit.fill("解锁后改字");
    const committed = p.waitForResponse((r) => r.url().endsWith("/text_commit"));
    await p.keyboard.press("Escape");
    assert.equal((await (await committed).json()).items[0].raw_text, "解锁后改字");
    assert.equal((await action("撤销", "undo")).items[0].raw_text, "面板");
    await action("撤销", "undo");
    check(await action("撤销", "undo"));
    const rightClickTask = async () => {
      const bounds = await p.locator("[data-canvas=page]").boundingBox();
      const task = first.items[3];
      await p.mouse.click(
        bounds.x + (task.x + task.width / 2) * bounds.width / first.page.width,
        bounds.y + (task.y + task.height / 2) * bounds.height / first.page.height,
        { button: "right" },
      );
    };
    const menuItem = name => p.getByRole("menuitem", { name, exact: true });
    await rightClickTask();
    await menuItem("形状数据").click();
    await p.locator('[data-editor-panel="properties"]').waitFor();
    await btn("收起面板").click();
    await rightClickTask();
    await menuItem("发送至图层").click();
    for (const name of ["注释", "框架", "流程"])
      assert.equal(await menuItem(name).getAttribute("aria-disabled"), "true");
    // 菜单打开后目标层被另一条命令锁定或隐藏，旧菜单不能把任务送进去或写入历史。
    for (const change of [{ locked: true }, { visible: false }]) {
      const blocked = await call("layer_set", { ...change, zoom: 1 });
      const stale = p.waitForResponse(r => r.url().endsWith("/ipc/layer_move_elements"));
      await menuItem("默认图层").click();
      const skipped = await (await stale).json();
      assert.deepEqual(skipped.items, blocked.items);
      assert.deepEqual(skipped.page.layers, blocked.page.layers);
      assert.deepEqual(skipped.history, blocked.history);
      assert.deepEqual(skipped.selection.ids, blocked.selection.ids);
      check(await action("撤销", "undo"));
      await rightClickTask();
      await menuItem("发送至图层").click();
    }
    const pending = p.waitForResponse(r => r.url().endsWith("/ipc/layer_move_elements"));
    await menuItem("默认图层").click();
    const moved = await (await pending).json();
    assert.equal(moved.history.undo[0].kind, "layer.move");
    assert.deepEqual(moved.page.layers.map(l => l.count), [1,2,1,2]);
    check(await action("撤销", "undo"));
    assert.deepEqual(errors, []);
    await p.close();
    const archive = await call("project", { kind: "export", id: first.doc.id });
    const { scene } = await call("project", { kind: "import", data: archive.data });
    check(scene);
    assert.notEqual(scene.page.layers[1].id, first.page.layers[1].id);
    const id = scene.items[0].id;
    const task = scene.items[3].id;
    const find = { query: "面", whole_word: false, case_sensitive: false };
    const replace = { ...find, replacement: "画", zoom: 1 };
    assert.equal((await call("text_find", find))[0].element_id, id);
    await assert.rejects(call("text_replace", { ...replace, scope: "current", element_id: id, start: 0 }), /解锁/);
    for (const [cmd, args] of [
      ["selection_set", { ids: [id] }],
      ["text_commit", { id, content: "面板2" }],
      ["text_style_set", { style: { font_size: 33 } }],
      ["element_style_set", { text_color: "#ff0000" }],
      ["text_replace", { ...replace, scope: "all" }],
      ["element_link_set", { ids: [id], link: "https://example.org" }],
      ["element_note_set", { id, note: "只读" }],
      ["element_attachments_set", { id, files: [] }],
    ]) {
      const result = await call(cmd, { zoom: 1, ...args });
      assert.deepEqual(result.items[0], scene.items[0], cmd);
      assert.equal(result.history.undo.length, 0, cmd);
    }
    await call("selection_set", { ids: [id, task], zoom: 1 });
    const painted = await call("element_style_set", { text_color: "#ff0000", zoom: 1 });
    assert.equal(painted.items[3].text_style.color, "#ff0000");
    assert.deepEqual(painted.items[0], scene.items[0]);
    const brushed = await call("style_copy", { source: task, targets: [id], zoom: 1 });
    assert.deepEqual(brushed.items[0], scene.items[0]);
    assert.equal(brushed.history.undo.length, 1);
    check(await call("undo", { zoom: 1 }));
    assert.equal((await call("selection_all", { zoom: 1 })).selection.ids.length, 2);
  });
  await withBridge(db, async (call) => {
    const s = await call("doc_restore", { zoom: 1 });
    check(s);
    const revealed = await call("layer_set", { id: s.page.layers[3].id, visible: true, zoom: 1 });
    assert.equal(revealed.items.length, 6);
    assert.equal(revealed.items[4].raw_text, "稍后检查");
    console.log(process.env.EM_BROWSER, "图层导入、相对连接点、跨层连线、只读保护、混选、双击解锁后编辑、撤销、工程往返与重启通过");
  });
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
