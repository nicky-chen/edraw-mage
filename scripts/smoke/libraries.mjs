import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-library-"));
const db = join(dir, "test.db");
const browser = await chromium.launch({
  channel: process.env.EM_BROWSER ?? "chrome",
  headless: true,
});
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(4500);
const button = (name) => p.getByRole("button", { name, exact: true }).first();
const snap = async (name) => {
  if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
};
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
let id;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    await button("订单处理流程").waitFor();
    await button("新建").click();
    const figures = p.locator("[data-canvas=page] g[data-element-id]");
    await p
      .getByRole("navigation", { name: "左侧工具栏" })
      .getByRole("button", { name: "文字", exact: true })
      .click();
    await p.getByRole("tab", { name: "符号", exact: true }).click();
    await button("新建库").click();
    const field = p.getByRole("textbox", { name: "符号库名称" });
    await field.waitFor();
    assert.deepEqual(await field.evaluate((e) => [e.value, e.selectionStart, e.selectionEnd]), [
      "我的库 (1)",
      0,
      7,
    ]);
    await snap("library116");
    await field.fill("样例图库");
    await field.press("Enter");
    await button("管理 样例图库").waitFor();
    const library = p.locator("[data-library]").first();
    id = (await library.getAttribute("data-library")).slice(5);
    assert(id.startsWith("userlib_"));
    await p.locator("[data-symbol-tools] button").nth(1).click();
    await p.mouse.move(550, 350);
    await p.mouse.down();
    await p.mouse.move(730, 456, { steps: 6 });
    await p.mouse.up();
    await figures.first().waitFor();
    const before = await call("scene_get", { zoom: 1 });
    const box = await library.boundingBox();
    await p.mouse.move(640, 402);
    await p.mouse.down();
    await p.mouse.move(box.x + 44, box.y + 55, { steps: 12 });
    await library.locator('xpath=self::*[@data-receiving="true"]').waitFor();
    await p.mouse.up();
    const dialog = p.getByRole("dialog", { name: "存为符号" });
    await dialog.getByRole("textbox").fill("笔记卡");
    await dialog.getByRole("button", { name: "确定" }).click();
    await library.getByRole("button", { name: "笔记卡" }).waitFor();
    assert.deepEqual((await call("scene_get", { zoom: 1 })).history, before.history);
    await button("管理 样例图库").click();
    await p.getByRole("menuitem", { name: "重命名" }).click();
    await field.fill("工作图库");
    await field.press("Enter");
    await button("管理 工作图库").waitFor();
    await snap("saved116");
    await button("笔记卡").click();
    await figures.nth(1).waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).items[1].stencil.split("/")[0], id);
    await assert.rejects(call("library_edit", { kind: "remove_empty", id }));
    const other = await call("library_edit", { kind: "create", name: "导入示例" });
    await call("library_edit", {
      kind: "import",
      id: other,
      json: readFileSync("design/stencils/demo.json", "utf8"),
    });
    const empty = await call("library_edit", { kind: "create", name: "空库" });
    await call("library_edit", { kind: "remove_empty", id: empty });
    assert.deepEqual(errors, []);
  });
  assert.equal(
    execFileSync(
      "sqlite3",
      [db, "SELECT count(*) FROM user_libraries WHERE json_array_length(pack,'$.stencils')>0"],
      { encoding: "utf8" },
    ).trim(),
    "2",
  );
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
    const saved = button("笔记卡");
    await saved.waitFor();
    await saved.click();
    await p.locator("[data-canvas=page] g[data-element-id]").nth(2).waitFor();
    const after = await call("scene_get", { zoom: 1 });
    assert.equal(after.items[2].stencil, after.items[1].stencil);
    assert.equal(after.items[2].path, after.items[1].path);
    assert(after.items[2].path.length > 10);
    const groups = await call("symbol_catalog");
    assert(groups.some((g) => g.name === "导入示例" && g.symbols.length > 0));
    await call("symbol_remove", { symbol: after.items[2].stencil });
    assert.equal(
      (await call("symbol_catalog")).find((g) => g.name === "工作图库").symbols.length,
      0,
    );
    assert.deepEqual(errors, []);
  });
  console.log("新建、行内命名、画布拖入、改名、导入、SQLite、重启插入及删除验证通过");
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
