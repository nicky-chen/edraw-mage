import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-mermaid-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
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
    for (const index of ["2", "3", "4"]) {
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
    assert((await call("undo", { zoom: 1 })).items.length < total);
    assert.equal((await call("redo", { zoom: 1 })).items.length, total);
    assert.deepEqual(errors, []);
    await p.close();
    const { scene } = await call("doc_open", { id: doc.doc.id, zoom: 1 });
    assert.equal(scene.items.length, total);
    console.log("Mermaid 预览、草稿、插入、撤销与重开通过", total);
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
