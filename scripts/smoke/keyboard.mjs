// 键盘流：⌘ / Ctrl + 方向键选中那个方向的邻近元素（成组的整组选，到头了不动，没选中时从边上开始）；
// Alt + 方向键从选中的图形朝那个方向接一个新图形（与悬浮「+」同一条路），接着按继续往外接。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-keyboard-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
// 主修饰键跟平台走：app_info 报的是本机的系统，macOS 是 ⌘，其余是 Ctrl
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "键盘流";
    const doc = await call("doc_new", { title });
    const cx = doc.page.width / 2;
    const cy = doc.page.height / 2;
    // 一行三个 80×50 的矩形
    const ids = [];
    for (const dx of [-300, -100, 100]) {
      const inserted = await call("element_insert", {
        shape: "rectangle", x: cx + dx, y: cy - 25, width: 80, height: 50, exact: true, zoom,
      });
      ids.push(inserted.selection.ids[0]);
    }
    const neighbor = (direction) => call("selection_neighbor", { direction, zoom });
    // IPC：朝右一步步走，到头了不动；朝左回来
    await call("selection_set", { ids: [ids[0]], zoom });
    assert.deepEqual((await neighbor(1)).selection.ids, [ids[1]]);
    assert.deepEqual((await neighbor(1)).selection.ids, [ids[2]]);
    assert.deepEqual((await neighbor(1)).selection.ids, [ids[2]], "到头了选择集不动");
    assert.deepEqual((await neighbor(3)).selection.ids, [ids[1]]);
    // 上下没有东西
    assert.deepEqual((await neighbor(0)).selection.ids, [ids[1]]);
    // 没选中时从边上开始：朝左是最左边的那个，朝右是最右边的
    await call("selection_set", { ids: [], zoom });
    assert.deepEqual((await neighbor(3)).selection.ids, [ids[0]]);
    await call("selection_set", { ids: [], zoom });
    assert.deepEqual((await neighbor(1)).selection.ids, [ids[2]]);

    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    const xy = (dx, dy) =>
      page.evaluate(
        (node, [x, y]) => {
          const pt = new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
          return [pt.x, pt.y];
        },
        [cx + dx, cy + dy],
      );
    const selected = async () => (await call("scene_get", { zoom })).selection?.ids ?? [];
    const item = async (id) => (await call("scene_get", { zoom })).items.find((item) => item.id === id);

    // 界面：点中间的矩形，⌘ + → 选到右边那个；⌘ + ← 回到中间；再 ← 到左边
    await p.mouse.click(...(await xy(-60, 0)));
    assert.deepEqual(await selected(), [ids[1]]);
    for (const [key, expected] of [
      ["ArrowRight", ids[2]],
      ["ArrowLeft", ids[1]],
      ["ArrowLeft", ids[0]],
    ]) {
      const response = p.waitForResponse((r) => r.url().endsWith("/ipc/selection_neighbor"), { timeout: 6000 });
      await p.keyboard.press(`${mod}+${key}`);
      assert.deepEqual((await (await response).json()).selection.ids, [expected], `${mod}+${key}`);
    }
    // Alt + ↓：从左边那个朝下接一个新图形，连接线落在上下两个端口之间；新图形处于选中态
    const added = p.waitForResponse((r) => r.url().endsWith("/ipc/connected_shape_insert"), { timeout: 6000 });
    await p.keyboard.press("Alt+ArrowDown");
    const created = (await (await added).json()).selection.ids[0];
    assert.equal(created.length, 32);
    const below = await item(created);
    const source = await item(ids[0]);
    assert.ok(below.y >= source.y + source.height, "新图形在下面");
    assert.ok(Math.abs(below.x + below.width / 2 - (source.x + source.width / 2)) < 1, "上下对齐");
    assert.equal((await call("scene_get", { zoom })).items.filter((item) => item.kind === "connector").length, 1, "连上了连接线");
    // 接着 Alt + ↓ 再接一个：从新图形继续往下
    const chained = p.waitForResponse((r) => r.url().endsWith("/ipc/connected_shape_insert"), { timeout: 6000 });
    await p.keyboard.press("Alt+ArrowDown");
    const second = (await (await chained).json()).selection.ids[0];
    assert.notEqual(second, created);
    assert.ok((await item(second)).y > below.y, "接着往下接");
    // ⌘ + ↑ 回到上面那个：钉在选择集上的连接线不算邻居，直接到上一个图形
    const up = p.waitForResponse((r) => r.url().endsWith("/ipc/selection_neighbor"), { timeout: 6000 });
    await p.keyboard.press(`${mod}+ArrowUp`);
    assert.deepEqual((await (await up).json()).selection.ids, [created]);
    // 撤销两次：接的两个图形和线都没了
    for (let i = 0; i < 2; i += 1) {
      const undone = p.waitForResponse((r) => r.url().endsWith("/ipc/undo"), { timeout: 6000 });
      await p.keyboard.press(`${mod}+z`);
      await undone;
    }
    const final = await call("scene_get", { zoom });
    assert.equal(final.items.length, 3, "撤销之后只剩原来三个");
    assert.deepEqual(errors, []);
  });
  console.log("键盘流：方向键选邻近（到头不动、空选区从边上开始、跳过钉着的连接线）、Alt + 方向键接新图形并通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
