// 布局容器：容器开了「子项排布」之后，成员增减、挪动、改大小都自动按排布重排，装不下时容器长大。
// 右键菜单「子项排布」里选横排 / 竖排 / 网格，选上当场排一遍；拖动成员改顺序，松手后排布把它吸到新位置。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-child-layout-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "布局容器";
    const doc = await call("doc_new", { title });
    const cx = doc.page.width / 2;
    const cy = doc.page.height / 2;
    const insert = (shape, x, y, width, height) =>
      call("element_insert", { shape, x, y, width, height, exact: true, zoom });
    // 容器在 (cx-200, cy-100)，400×200；三个成员散在里面
    const frame = (await insert("container", cx - 200, cy - 100, 400, 200)).selection.ids[0];
    const right = (await insert("rectangle", cx + 60, cy - 40, 80, 50)).selection.ids[0];
    const left = (await insert("rectangle", cx - 150, cy + 20, 80, 50)).selection.ids[0];
    const middle = (await insert("rectangle", cx - 40, cy - 60, 80, 50)).selection.ids[0];
    await call("selection_set", { ids: [frame], zoom });
    await call("arrange", { action: { kind: "bind_contents" }, zoom });
    const box = (s, id) => {
      const item = s.items.find((item) => item.id === id);
      return [item.x, item.y, item.width, item.height];
    };
    // 横排：按现在的 x 排（左、中、右），留白 16、间隔 16、竖直居中
    const row = await call("arrange", { action: { kind: "set_child_layout", layout: { kind: "row", gap: 16 } }, zoom });
    // 竖直居中：cy - 100 + 16 + (168 - 50) / 2
    assert.deepEqual(box(row, left), [cx - 184, cy - 25, 80, 50]);
    assert.deepEqual(box(row, middle), [cx - 88, cy - 25, 80, 50]);
    assert.deepEqual(box(row, right), [cx + 8, cy - 25, 80, 50]);
    assert.deepEqual(box(row, frame), [cx - 200, cy - 100, 400, 200], "装得下就不长");
    assert.equal(row.selection.child_layout.kind, "row");
    // 把左边的成员挪到最右边：松手后排到最后，其余往前补
    await call("selection_set", { ids: [left], zoom });
    const moved = await call("arrange", { action: { kind: "nudge", dx: 300, dy: 60, target: null }, zoom });
    assert.deepEqual(box(moved, middle), [cx - 184, cy - 25, 80, 50], "中间的补到最左");
    assert.deepEqual(box(moved, left), [cx + 8, cy - 25, 80, 50], "挪走的排到最后");
    await call("undo", { zoom });
    // 竖排：装不下就长高（16 + 50 × 3 + 16 × 2 + 16 = 214 > 200）
    await call("selection_set", { ids: [frame], zoom });
    const column = await call("arrange", { action: { kind: "set_child_layout", layout: { kind: "column", gap: 16 } }, zoom });
    assert.deepEqual(box(column, frame)[3], 214, "容器长高了");
    assert.deepEqual(box(column, left)[0], cx - 40, "水平居中：cx - 200 + 16 + (368 - 80) / 2");
    await call("undo", { zoom });

    // 界面：右键容器 → 子项排布 → 网格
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
    await p.mouse.click(...(await xy(-190, 90)), { button: "right" });
    await p.getByRole("menuitem", { name: "子项排布", exact: true }).click();
    const gridded = p.waitForResponse((r) => r.url().endsWith("/ipc/arrange"), { timeout: 6000 });
    await p.getByRole("menuitemcheckbox", { name: "网格", exact: true }).click();
    const grid = await (await gridded).json();
    assert.equal(grid.selection.child_layout.columns, 3);
    assert.deepEqual(box(grid, left), [cx - 184, cy - 84, 80, 50]);
    assert.deepEqual(box(grid, middle), [cx - 88, cy - 84, 80, 50]);
    assert.deepEqual(box(grid, right), [cx + 8, cy - 84, 80, 50]);
    // 三个成员一行装不下（16 + 80 × 3 + 16 × 2 + 16 = 304 < 400 装得下），容器不变
    assert.deepEqual(box(grid, frame), [cx - 200, cy - 100, 400, 200]);
    await p.keyboard.press("Escape");
    assert.deepEqual(errors, []);
  });
  console.log("布局容器：横排按位置排序并吸附、拖动改顺序、竖排放不下时长高、右键菜单切网格通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
