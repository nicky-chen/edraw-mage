import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(":memory:", async (call, url) => {
    for (const title of ["目标图", "原图"])
      await call("doc_new_from_template", { template: "order", title, zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", e => errors.push(e.message));
    const requests = [];
    p.on("request", r => {
      if (/\/ipc\/(clipboard_import|clipboard|image_insert)$/.test(r.url())) requests.push(r.url());
    });
    await p.addInitScript(() => {
      Object.defineProperty(navigator, "clipboard", {
        value: { readText: () => new Promise(resolve => { window.finishRead = resolve; }) },
      });
    });
    await p.goto(url);
    const tab = name => p.getByRole("tab", { name, exact: true });
    const button = name => p.getByRole("button", { name, exact: true }).first();
    const scene = () => call("scene_get", { zoom: 1 });
    const fire = async (cmd, fn) => {
      const [r] = await Promise.all([p.waitForResponse(r => r.url().endsWith("/ipc/" + cmd)), fn()]);
      assert(r.ok(), await r.text());
      return r.json();
    };
    await tab("原图").click();
    await p.locator("[data-canvas=page]").waitFor();
    for (const change of ["文档", "页面"]) {
      const n = requests.length;
      await button("粘贴").click();
      await p.waitForFunction(() => !!window.finishRead);
      if (change === "文档") await fire("doc_open", () => tab("目标图").click());
      else await fire("page", () => button("新建页面").click());
      const target = await scene();
      await p.evaluate(async () => {
        window.finishRead("迟到的文字");
        delete window.finishRead;
        await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      });
      assert.equal(requests.length, n, "切换" + change + "后仍发出了粘贴");
      const after = await scene();
      assert.deepEqual(after.items, target.items);
      assert.deepEqual(after.history, target.history);
    }
    const special = async name => {
      await button("粘贴更多选项").click();
      await p.getByRole("menu", { name: "粘贴", exact: true }).getByText("选择性粘贴…").click();
      const dialog = p.getByRole("dialog", { name: "选择性粘贴" });
      await dialog.getByRole("option", { name, selected: true }).waitFor();
      return dialog;
    };
    await p.evaluate(() => {
      navigator.clipboard.readText = async () => "第一次读取";
    });
    await special("无格式文本");
    await p.keyboard.press("Escape");
    assert.equal((await scene()).items.length, 0);
    await special("无格式文本");
    await p.evaluate(() => { navigator.clipboard.readText = async () => "第二次读取"; });
    const saved = await fire("clipboard_import", () => p.keyboard.press("Enter"));
    assert.equal(saved.items[0].raw_text, "第一次读取");
    await fire("undo", () => button("撤销").click());
    const text = await fire("clipboard_import", () => button("粘贴").click());
    assert.equal(text.items[0].raw_text, "第二次读取");
    await fire("undo", () => button("撤销").click());

    // 仅在测试页模拟系统的图像和拒绝响应，不读写机器上的剪贴板。
    await p.evaluate(() => {
      navigator.clipboard.readText = async () => "";
      navigator.clipboard.read = async () => [{
        types: ["image/png"],
        getType: async () => {
          const canvas = document.createElement("canvas");
          canvas.width = 70;
          canvas.height = 45;
          canvas.getContext("2d").fillRect(1, 2, 40, 30);
          return new Promise(resolve => canvas.toBlob(resolve));
        },
      }];
    });
    await special("图片");
    const image = await fire("image_insert", () => p.keyboard.press("Enter"));
    assert.equal(image.items[0].kind, "image");
    const href = image.items[0].href;
    const asset = () => call("asset_get", { id: href.slice(6) });
    const original = await asset();
    assert.equal(original.width, 70);
    await fire("undo", () => button("撤销").click());
    const restored = await fire("redo", () => button("重做").click());
    assert.equal(restored.items[0].href, href);
    await p.evaluate(() => {
      const deny = async () => { throw new Error("denied"); };
      Object.assign(navigator.clipboard, { read: deny, readText: deny, write: deny, writeText: deny });
    });
    const cut = await fire("clipboard", () => button("剪切").click());
    assert.equal(cut.items.length, 0);
    await fire("doc_open", () => tab("原图").click());
    const start = await scene();
    const pasted = await fire("clipboard", () => button("粘贴").click());
    assert.equal(pasted.items.length, start.items.length + 1);
    assert.equal(pasted.items.at(-1).href, href);
    assert.equal(pasted.history.undo.length, 1);
    assert.deepEqual(await asset(), original);
    assert.deepEqual((await fire("undo", () => button("撤销").click())).items, start.items);
    assert.deepEqual((await fire("redo", () => button("重做").click())).items, pasted.items);
    await fire("doc_open", () => tab("目标图").click());
    const empty = await scene();
    assert.equal(empty.items.length, 0);
    await p.evaluate(() => {
      navigator.clipboard.readText = () => new Promise(() => {});
    });
    const fallback = await fire("clipboard", () => button("粘贴").click());
    assert.equal(fallback.items[0].href, href);
    console.log("选择性粘贴取消、快照、图片、系统拒绝及超时、跨文档剪切、撤销与重做通过");
    assert.deepEqual(errors, []);
    console.log("切换文档、切页后忽略迟到粘贴");

    // 再制后连续粘贴同一组贴在右下角的图形，副本必须向内错开，不能逐个吸到纸角。
    const doc = await call("doc_new", { title: "固定页", zoom: 1 });
    const { width, height } = doc.page;
    await call("page", { action: { kind: "set_auto_expand", enabled: false }, zoom: 1 });
    for (const offset of [96, 36]) {
      await call("element_insert", {
        shape: "rectangle", x: width - offset, y: height - 24, width: 36, height: 24,
        exact: true, zoom: 1,
      });
    }
    const selected = await call("selection_all", { zoom: 1 });
    await p.reload();
    await tab("固定页").click();
    const viewport = p.locator("[data-canvas-viewport]");
    await viewport.focus();
    await p.evaluate(() => { navigator.clipboard.readText = async () => ""; });
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    let previous = selected;
    for (const [index, key] of ["d", "v", "v"].entries()) {
      const next = await fire("clipboard", () => p.keyboard.press(mod + "+" + key));
      const copies = next.items.filter(item => next.selection.ids.includes(item.id));
      const delta = 20 * (index + 1);
      assert.deepEqual(copies.map(item => [item.x, item.y]), [
        [width - 96 - delta, height - 24 - delta],
        [width - 36 - delta, height - 24 - delta],
      ]);
      assert.deepEqual(next.items.slice(0, -2), previous.items);
      assert.equal(next.history.undo.length, previous.history.undo.length + 1);
      assert.deepEqual((await fire("undo", () => p.keyboard.press(mod + "+z"))).items, previous.items);
      assert.deepEqual((await fire("redo", () => p.keyboard.press(mod + "+Shift+z"))).items, next.items);
      previous = next;
    }
    await fire("doc_open", () => tab("目标图").click());
    await fire("doc_open", () => tab("固定页").click());
    assert.deepEqual((await scene()).items, previous.items);
    assert.deepEqual(errors, []);
    await p.close();
    console.log("固定页再制、连续粘贴、撤销重做和重开通过");
  });
} finally {
  await browser.close();
}
