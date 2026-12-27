// 看板同组的任务名与优先级独立编辑。格式快捷键不能把当前文字的样式刷到另一项。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-inline-format-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
let saved;
try {
  await withBridge(db, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const base = await call("doc_new_from_template", { template: "common_kanban", zoom: 1 });
    const card = base.items.find((item) => item.raw_text === "整理客户反馈");
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1640, height: 1050 } });
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + base.doc.id + '"]').click();
    const sheet = p.locator("[data-canvas=page]");
    await sheet.waitFor();
    if (native)
      await p
        .locator('canvas[data-native-canvas="gpu"][data-current="true"]')
        .waitFor({ timeout: 20000 });
    const center = await sheet.evaluate((el, b) => {
      const pt = new DOMPoint(b.x + b.width / 2, b.y + b.height / 2).matrixTransform(
        el.getScreenCTM(),
      );
      return [pt.x, pt.y];
    }, card);
    await p.mouse.click(...center);
    const edit = (name) => p.getByRole("button", { name, exact: true });
    await edit("编辑优先级").waitFor();
    const read = () => call("scene_get", { zoom: 1 });
    const start = await read();
    const [title, priority] = start.selection.board_pair;
    assert.equal(title, card.id);
    const item = (s, id) => s.items.find((value) => value.id === id);
    const box = p.getByRole("textbox", { name: "文字编辑", exact: true });
    const key = async (command, code) => {
      const [response] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + command)),
        p.keyboard.press(code),
      ]);
      assert(response.ok(), await response.text());
      await p.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      return response.json();
    };
    let last = start;
    for (const [id, peer, button, letter, field] of [
      [priority, title, "编辑优先级", "i", "italic"],
      [title, priority, "编辑任务名", "b", "bold"],
      [priority, title, "编辑优先级", "u", "underline"],
    ]) {
      await edit(button).click();
      await box.waitFor();
      const initial = item(last, id);
      assert.equal(await box.innerText(), initial.raw_text);
      const draft = initial.raw_text + "!";
      await p.keyboard.insertText(draft);
      const styled = await key("text_style_set", mod + "+" + letter);
      assert.equal(item(styled, id).text_style[field], !initial.text_style[field]);
      assert.deepEqual(
        item(styled, peer),
        item(last, peer),
        "编辑 " + button + " 不能同时改另一项",
      );
      assert.deepEqual(styled.selection.ids, start.selection.ids);
      assert.equal(styled.history.undo.length, last.history.undo.length + 1);
      assert.equal(await box.innerText(), draft);
      assert.equal(item(styled, id).raw_text, initial.raw_text);
      const committed = await key("text_commit", mod + "+Enter");
      assert.equal(item(committed, id).raw_text, draft);
      assert.deepEqual(item(committed, peer), item(last, peer));
      assert.deepEqual((await key("undo", mod + "+z")).items, styled.items);
      assert.deepEqual((await key("undo", mod + "+z")).items, last.items);
      assert.deepEqual((await key("redo", mod + "+Shift+z")).items, styled.items);
      assert.deepEqual((await key("redo", mod + "+Shift+z")).items, committed.items);
      last = committed;
    }
    saved = last;
    assert.deepEqual(errors, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", { zoom: 1 });
    assert.deepEqual(restored.items, saved.items);
    console.log("任务名、优先级编辑格式快捷键独立，草稿、撤销重做和重启回读通过");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
