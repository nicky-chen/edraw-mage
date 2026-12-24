import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-mermaid-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
try {
  await withBridge(db, async (call, url) => {
    const name = "代码绘图回归";
    const doc = await call("doc_new", { title: name });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name, exact: true }).click();
    await p.getByRole("tab", { name: "插入", exact: true }).click();
    const dialog = p.getByRole("dialog");
    const sample = dialog.getByRole("combobox", { name: "示例" });
    const code = dialog.locator("textarea");
    const insert = dialog.getByRole("button", { name: "插入", exact: true });
    let total = 0;
    for (const index of ["2", "3", "4", "5"]) {
      await p
        .getByRole("button", { name: /Mermaid/ })
        .first()
        .click();
      if (index === "2") {
        await code.fill("bad diagram");
        await dialog.getByRole("alert").waitFor();
        assert(await insert.isDisabled());
        await sample.selectOption("1");
        await dialog.getByRole("img", { name: "预览" }).waitFor();
        await sample.selectOption("0");
        assert.equal(await code.inputValue(), "bad diagram");
      }
      await sample.selectOption(index);
      await dialog.getByRole("img", { name: "预览" }).waitFor();
      await insert.click();
      await dialog.waitFor({ state: "hidden" });
      const scene = await call("scene_get", { zoom: 1 });
      const added = scene.items.slice(total);
      assert(added.some((i) => i.kind === "shape") && added.some((i) => i.kind === "connector"));
      total = scene.items.length;
    }
    await p.getByRole("button", { name: /Mermaid/ }).first().click();
    const source = [
      "flowchart LR",
      ...Array(32).fill("%% 备注"),
      "A[接单]:::ready -->|审核| B[发货]",
      "classDef ready fill:#acf,stroke:#056,color:#136,font-weight:bold,font-size:20px",
      "linkStyle 0 stroke:#b43,stroke-width:4px,stroke-dasharray:6 4,color:#732",
    ];
    const error = "X[缺右括号";
    await code.fill([...source, error].join("\n"));
    const alert = dialog.getByRole("alert");
    await alert.getByRole("button", { name: /第 37 行/ }).click();
    assert(await code.evaluate((el, expected) =>
      document.activeElement === el && el.scrollTop > 0 &&
      el.value.slice(el.selectionStart, el.selectionEnd) === expected, error));
    assert(await insert.isDisabled());
    await code.press("Backspace");
    await alert.waitFor({ state: "hidden" });
    const preview = dialog.getByRole("img", { name: "预览" });
    await preview.locator('path[fill="#aaccff"][stroke="#005566"]').waitFor();
    // 水平路径几何框的高度为零，按实际描边和长度判定。
    const dash = preview.locator('path[stroke="#bb4433"][stroke-width="3"][stroke-dasharray]');
    assert(await dash.evaluate(path => {
      const css = getComputedStyle(path);
      return css.visibility === "visible" && css.strokeDasharray !== "none" &&
        path.getTotalLength() > 12 && path.isPointInStroke(path.getPointAtLength(1));
    }));
    await preview.locator('text[fill="#113366"][font-weight="bold"][font-size="15"]').waitFor();
    const check = (items) => {
      const node = items.find(i => i.raw_text === "接单" && i.fill === "#aaccff");
      assert(node);
      assert.equal(node.stroke, "#005566");
      assert.equal(node.text[0].style.font_size, 15);
      const line = items.find(i => i.kind === "connector" && i.stroke === "#bb4433");
      assert(line?.stroke_dasharray);
      assert.equal(line.stroke_width, 3);
      assert.equal(line.text[0].style.color, "#773322");
    };
    await insert.click();
    await dialog.waitFor({ state: "hidden" });
    const styled = await call("scene_get", { zoom: 1 });
    check(styled.items);
    assert.equal(styled.items.length, total + 3);
    assert.equal((await call("undo", { zoom: 1 })).items.length, total);
    total += 3;
    const restored = await call("redo", { zoom: 1 });
    assert.equal(restored.items.length, total);
    check(restored.items);
    assert.deepEqual(errors, []);
    await p.close();
    const { scene } = await call("doc_open", { id: doc.doc.id, zoom: 1 });
    assert.equal(scene.items.length, total);
    check(scene.items);
    console.log("Mermaid 错误定位、样式、预览、草稿、插入、撤销与重开通过", total);
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
