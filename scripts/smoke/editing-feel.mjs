// 编辑手感：拐点拖到相邻锚点的 45° 对角线附近就吸上去，拖动过程中画斜参考线；
// 点「+」时外侧的落点上已经有能连的图形就直接连过去，按住 Alt 才一定新建。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-editing-feel-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "编辑手感";
    const doc = await call("doc_new", { title });
    const cx = doc.page.width / 2;
    const cy = doc.page.height / 2;
    const rect = (x, y) =>
      call("element_insert", { shape: "rectangle", x, y, width: 72, height: 44, exact: true, zoom });
    // 甲在左，乙在右，中间一条直线；「挡路的」丙放在甲右侧「+」的落点上（胶点外 40）
    const a = (await rect(cx - 192, cy - 22)).selection.ids[0];
    await rect(cx + 120, cy - 22);
    await rect(cx - 80, cy - 22);
    const line = (
      await call("connector_insert", {
        start: { x: cx - 120, y: cy },
        end: { x: cx + 120, y: cy },
        connector: "straight",
        zoom,
      })
    ).selection.ids[0];
    await call("selection_set", { ids: [line], zoom });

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
    const scene = () => call("scene_get", { zoom });
    const response = (cmd) =>
      p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd), { timeout: 6000 });

    // ① 角度吸附：按住线身拖出一个拐点，拖到离起点对角线不到容差的地方
    await p.mouse.move(...(await xy(0, 0)));
    await p.mouse.down();
    const begin = response("gesture_begin");
    await p.mouse.move(...(await xy(-60, 55)), { steps: 6 });
    assert((await begin).ok());
    await p.locator('[data-canvas="guides"] line[data-axis="slant"]').waitFor();
    const done = response("gesture_end");
    await p.mouse.up();
    assert((await done).ok());
    const after = await scene();
    assert.equal(after.waypoints.length, 1, "多出一个拐点");
    const [bend] = after.waypoints;
    assert.ok(Math.abs(bend.x - (cx - 62.5)) < 0.01 && Math.abs(bend.y - (cy + 57.5)) < 0.01, `吸到对角线上：${bend.x},${bend.y}`);
    await p.locator('[data-canvas="guides"] line[data-axis="slant"]').waitFor({ state: "detached" });

    // ② 快速添加：甲右侧的落点上有丙，点「+」只连线不新建
    const shapes = (s) => s.items.filter((item) => item.kind === "shape").length;
    const lines = (s) => s.items.filter((item) => item.kind === "connector").length;
    const before = await scene();
    assert.equal(shapes(before), 3);
    assert.equal(lines(before), 1);
    await p.mouse.move(...(await xy(-156, 0)));
    const add = p.locator(`[data-quick-add="1"][data-for="${a}"]`);
    await add.waitFor();
    const linked = response("connected_shape_insert");
    await add.click();
    const connected = await (await linked).json();
    assert.equal(shapes(connected), 3, "没有新建图形");
    assert.equal(lines(connected), 2, "多一条连接线");
    const newLine = connected.items.find((item) => item.kind === "connector" && item.id !== line);
    assert.equal(connected.selection.ids[0], newLine.id, "选中的是新连接线");
    const linkedEnds = newLine.ends;
    // 甲的右胶点 (cx-120, cy) → 丙的左胶点 (cx-80, cy)
    assert.ok(
      Math.abs(linkedEnds[0].x - (cx - 120)) < 0.01 && Math.abs(linkedEnds[1].x - (cx - 80)) < 0.01,
      `连到丙：${JSON.stringify(linkedEnds)}`,
    );

    // 按住 Alt 再点：一定新建，级联让开已有的图形
    await p.mouse.move(...(await xy(-156, 0)));
    await add.waitFor();
    await p.keyboard.down("Alt");
    const forced = response("connected_shape_insert");
    await add.click();
    await p.keyboard.up("Alt");
    const created = await (await forced).json();
    assert.equal(shapes(created), 4, "新建了图形");
    assert.equal(lines(created), 3);
    assert.deepEqual(errors, []);
  });
  console.log("编辑手感：角度吸附（斜参考线）、快速添加连到已有图形与 Alt 强制新建通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
