import assert from "node:assert/strict";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(":memory:", async (call, url) => {
    const { doc } = await call("doc_new", { title: "多选文字" });
    for (const [x, font_family, font_size] of [[220, "Arial", 12], [430, "Georgia", 18]]) {
      const result = await call("element_insert", {
        shape: "rectangle", x, y: 280, width: 146, height: 66, exact: true, zoom: 1,
      });
      await call("text_commit", { id: result.selection.ids[0], content: font_family, zoom: 1 });
      await call("text_style_set", { style: { font_family, font_size }, zoom: 1 });
    }
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 720 } });
    p.setDefaultTimeout(5000);
    const button = (name) => p.getByRole("button", { name, exact: true }).first();
    const after = async (command, run) => {
      const response = p.waitForResponse(r => r.url().endsWith("/ipc/" + command));
      await run();
      return (await response).json();
    };
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name: doc.title, exact: true }).click();
    await p.locator("[data-canvas=page] g[data-element-id]").first().click();
    const first = await after("selection_all", () => p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"));
    assert.equal(first.selection.ids.length, 2);
    const input = p.getByRole("textbox", { name: "自定义字号" });
    await p.waitForFunction(() => document.querySelector('[aria-label="自定义字号"]')?.value === "");
    assert.equal((await button("字体").textContent()).trim(), "");
    await button("字号").click();
    const menu = p.getByRole("menu", { name: "字号", exact: true });
    await menu.waitFor();
    assert.equal(await menu.getByRole("option", { selected: true }).count(), 0);
    if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, "mixed.png") });
    await p.keyboard.press("Escape");
    for (const [label, sizes] of [["增大字号", [14, 20]], ["减小字号", [10, 16]]]) {
      const step = await after("text_style_set", () => button(label).click());
      assert.deepEqual(step.items.map(i => i.text_style.font_size), sizes);
      assert.equal(step.history.undo.length, first.history.undo.length + 1);
      assert.equal(step.history.undo[0].count, 2);
      const undo = await after("undo", () => button("撤销").click());
      assert.deepEqual(undo.items, first.items);
      const redo = await after("redo", () => button("重做").click());
      assert.deepEqual(redo.items, step.items);
      await after("undo", () => button("撤销").click());
    }
    await input.fill("12");
    const result = await after("text_style_set", () => input.press("Enter"));
    assert.equal(result.history.undo.length, first.history.undo.length + 1);
    const formats = s => s.items.map(i => [i.text_style.font_family, i.text_style.font_size]);
    assert.deepEqual(formats(result), [["Arial",12],["Georgia",12]]);
    const undo = await after("undo", () => button("撤销").click());
    assert.deepEqual(formats(undo), formats(first));
    console.log("小窗多选字体、字号、下拉无勾选、相对增减、统一字号和撤销重做通过");
  });
} finally {
  await browser.close();
}
