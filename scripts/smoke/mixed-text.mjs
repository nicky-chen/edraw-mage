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
      await call("text_style_set", { style: { font_family, font_size, bold: x === 430, underline: x === 430 }, zoom: 1 });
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
    await button("文本设置").click();
    const dialog = p.getByRole("dialog", { name: "文本设置" });
    assert.equal(await dialog.getByRole("spinbutton", { name: "大小(S)" }).inputValue(), "");
    assert.equal(await dialog.getByRole("textbox", { name: "字体风格(Y)" }).inputValue(), "");
    assert(await dialog.getByRole("checkbox", { name: "下划线(U)" }).evaluate(el => el.indeterminate));
    await dialog.getByRole("option", { name: "Regular" }).click();
    const plain = await after("text_style_set", () => dialog.getByRole("button", { name: "确定" }).click());
    assert.deepEqual(plain.items.map(i => i.text_style.bold), [false, false]);
    assert.deepEqual(plain.items.map(i => i.text_style.underline), [false, true]);
    assert.deepEqual(formats(plain), formats(first));
    assert.deepEqual((await after("undo", () => button("撤销").click())).items, first.items);
    const guideButton = p.locator("nav.w-right-strip").getByRole("button", { name: "操作指南" });
    if (await guideButton.getAttribute("aria-pressed") !== "true") await guideButton.click();
    const guide = p.locator('[data-editor-panel="guide"]');
    await guide.getByRole("tab", { name: "快捷键" }).click();
    const search = p.locator("[data-command-search]");
    const mac = process.platform === "darwin";
    const mod = mac ? "Meta" : "Control";
    for (const [field, label, letter] of [
      ["bold", "加粗", "b"], ["italic", "斜体", "i"], ["underline", "下划线", "u"],
    ]) {
      const hint = (mac ? "⌘" : "Ctrl+") + letter.toUpperCase();
      const trigger = p.locator('[data-ribbon-tab="home"]').getByRole("button", { name: label, exact: true });
      assert.equal(await trigger.getAttribute("aria-keyshortcuts"), "Control+" + letter + " Meta+" + letter);
      assert((await trigger.getAttribute("title")).includes(hint));
      const keys = guide.getByText(label, { exact: true });
      assert.equal((await keys.evaluate(el => el.nextElementSibling.textContent)).replace(" ", mac ? "" : "+"), hint);
      await search.fill(label);
      assert.equal(await p.locator('[role="option"][id$="home.' + field + '"] kbd').innerText(), hint);
      await search.press("Escape");
      await p.locator("[data-canvas-viewport]").focus();
      const applied = await after("text_style_set", () => p.keyboard.press(mod + "+" + letter));
      assert(applied.items.every(item => item.text_style[field]));
      assert.equal(applied.history.undo.length, first.history.undo.length + 1);
      assert.deepEqual((await after("undo", () => p.keyboard.press(mod + "+z"))).items, first.items);
    }
    console.log("操作指南、搜索提示、按钮与多选文字快捷键一致，撤销通过");
    console.log("小窗多选字体、字号、相对增减、统一字号、混合字体风格和撤销重做通过");
  });
} finally {
  await browser.close();
}
