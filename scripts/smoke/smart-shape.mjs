import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-smart-"));
const db = join(dir, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(5500);
const btn = (name) => p.getByRole("button", { name, exact: true }).first();
const shot = async (name) => {
  if (process.env.EM_SHOTS)
    await p.screenshot({ path: join(process.env.EM_SHOTS, "workspace-smart-" + name + ".png") });
};
const after = async (cmd, act) => {
  const result = p.waitForResponse((r) => r.url().endsWith("/" + cmd));
  await act();
  const r = await result;
  assert.ok(r.ok());
  return r.json();
};
const all = async () =>
  after("selection_all", () =>
    p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
  );
const open = async (url) => {
  await p.goto(url);
  await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
  await p.getByRole("tab", { name: "符号", exact: true }).click();
  return all();
};
const dialog = p.getByRole("dialog");
const click = (name) => dialog.getByRole("button", { name, exact: true }).click();
const ok = () => after("arrange", () => click("确定"));
const field = async (name, n) => {
  const f = dialog.getByRole("textbox", { name, exact: true });
  await f.fill(String(n));
  await f.press("Enter");
};
let final;
try {
  await withBridge(db, async (call, url) => {
    await call("doc_new", {});
    for (const [shape, x] of [
      ["diamond", 260],
      ["ellipse", 390],
    ])
      await call("element_insert", { shape, x, y: 320, width: 84, height: 52, zoom: 1 });
    const before = await open(url);
    const preview = await after("smart_preview", () => btn("创建智能形状").click());
    assert.equal(preview.items.length, 5);
    await click("取消");
    assert.deepEqual((await call("scene_get", { zoom: 1 })).items, before.items);
    await btn("创建智能形状").click();
    await click("交换主要元素与重复元素");
    await click("弧形排列");
    await field("个数", 6);
    await dialog.getByRole("checkbox", { name: "奇数项颜色" }).check();
    const updated = await after("smart_preview", () =>
      dialog.getByRole("checkbox", { name: "偶数项颜色" }).check(),
    );
    assert.equal(updated.items.length, 7);
    await dialog.getByRole("img", { name: "排列预览" }).waitFor();
    await shot("dialog");
    const arc = await ok();
    assert.equal(arc.items.length, 7);
    assert.equal(arc.selection.ids.length, 7);
    assert.equal(arc.items.at(-1).shape, "diamond");
    assert.ok(arc.items.slice(0, 6).every((i) => i.shape === "ellipse"));
    assert.equal(arc.items[0].fill.toLowerCase(), "#cfe5ff");
    assert.equal(arc.items[1].fill.toLowerCase(), "#d8f4ee");
    await btn("编辑智能形状").waitFor();
    await shot("arc");
    await btn("编辑智能形状").click();
    await click("S 型排列");
    await field("列数", 3);
    const snake = await ok();
    assert.equal(snake.items[2].x, snake.items[3].x);
    assert.deepEqual(
      snake.items.map((i) => i.id),
      arc.items.map((i) => i.id),
    );
    const undone = await after("undo", () => btn("撤销").click());
    assert.deepEqual(undone.items, arc.items);
    final = arc.items;
  });
  await withBridge(db, async (_, url) => {
    const saved = await open(url);
    // JSON 浮点往返允许末位误差，id、组合、内容与样式仍须完全相同。
    assert.equal(saved.items.length, final.length);
    saved.items.forEach((item, i) => {
      const { x, y, ...rest } = item;
      const { x: prevX, y: prevY, ...expected } = final[i];
      assert.ok(Math.abs(x - prevX) < 1e-9 && Math.abs(y - prevY) < 1e-9);
      assert.deepEqual(rest, expected);
    });
    assert.equal(saved.selection.smart.rule.layout, "arc");
    await btn("编辑智能形状").click();
    await click("矩阵排列");
    await field("个数", 3);
    const grid = await ok();
    assert.equal(grid.items.length, 4);
    assert.equal(grid.selection.ids.length, 4);
    await btn("编辑智能形状").click();
    await click("直线型排列");
    await dialog.getByRole("checkbox", { name: "垂直排列" }).check();
    await field("个数", 5);
    const line = await ok();
    assert.equal(line.items.length, 6);
    assert.equal(new Set(line.items.map((i) => i.x)).size, 1);
    const tools = p.getByRole("toolbar", { name: "编辑智能形状" });
    const pick = (name) => tools.getByRole("button", { name, exact: true }).click();
    const more = await after("arrange", () => pick("添加形状"));
    assert.equal(more.items.length, 7);
    const fewer = await after("arrange", () => pick("删除末项"));
    assert.equal(fewer.items.length, 6);
    await pick("直线型排列");
    await shot("menu");
    const radial = await after("arrange", () => p.getByText("弧形排列", { exact: true }).click());
    assert.equal(radial.selection.smart.rule.layout, "arc");
    await pick("排列设置");
    await click("取消");
    console.log("智能形状预览、取消、交换主体、四种排列、交替颜色、增减、撤销、重开通过");
  });
} catch (e) {
  await shot("error");
  throw e;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
