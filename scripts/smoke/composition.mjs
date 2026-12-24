import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const safari = process.env.EM_BROWSER === "webkit";
const browser = safari
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });

try {
  await withBridge(":memory:", async (call, url) => {
    const { doc } = await call("doc_new_from_template", { template: "order", zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1100, height: 720 } });
    p.setDefaultTimeout(5000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const viewport = p.locator("[data-canvas-viewport]");
    await viewport.focus();
    const response = (cmd) =>
      p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)).then((r) => r.json());
    const [before] = await Promise.all([
      response("selection_all"),
      p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
    ]);
    assert(before.selection.ids.length > 0);
    // 浏览器组字事件序列，检查候选按键的默认行为与文档历史。
    const keys = async (el, list, flag) => {
      const accepted = await el.evaluate(
        (node, { list, flag }) =>
          list.every((key) =>
            node.dispatchEvent(
              new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...flag }),
            ),
          ),
        { list, flag },
      );
      assert(accepted, "输入法按键的默认行为被取消");
    };
    const compose = (el, phase) =>
      el.evaluate(
        (node, phase) =>
          node.dispatchEvent(new CompositionEvent("composition" + phase, { bubbles: true })),
        phase,
      );
    await keys(viewport, ["Backspace", "Delete", "ArrowDown", "Enter", "Escape", " "], {
      isComposing: true,
    });
    await keys(viewport, ["Backspace", "ArrowRight", "Escape"], { keyCode: 229 });
    const file = p.getByRole("button", { name: "文件", exact: true });
    await file.press("ArrowDown");
    const menu = p.getByRole("menu", { name: "文件", exact: true });
    await menu.waitFor();
    await keys(menu, ["Escape"], { isComposing: true });
    assert(await menu.isVisible());
    await p.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    const after = await call("scene_get", { zoom: 1 });
    assert.deepEqual(after.selection.ids, before.selection.ids);
    assert.deepEqual(after.history, before.history);
    await p.locator('[data-page-tab="0"]').dblclick();
    const input = p.locator("[data-page-tab] input");
    await input.fill("liu");
    await compose(input, "start");
    await keys(input, ["Enter", "Escape"], {});
    assert(await input.isVisible());
    await input.fill("流程图");
    await compose(input, "end");
    await keys(input, ["Enter"], { keyCode: 229 });
    assert(await input.isVisible());
    const [renamed] = await Promise.all([response("page"), input.press("Enter")]);
    assert.equal(renamed.page.name, "流程图");
    assert.equal(renamed.history.undo.length, before.history.undo.length + 1);
    const [restored] = await Promise.all([
      response("undo"),
      p.getByRole("button", { name: "撤销", exact: true }).click(),
    ]);
    assert.equal(restored.page.name, before.page.name);
    assert.deepEqual(errors, []);
    console.log(
      safari ? "WebKit" : "Chromium",
      "候选键保留默认行为、全选保护、菜单、页名确认及一步撤销通过",
    );
  });
} finally {
  await browser.close();
}
