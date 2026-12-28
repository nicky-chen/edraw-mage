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

    // ③ 落线插入：丁、戊在下面一行，中间一条直线；把符号库的「矩形」拖到线上松开，线从矩形这里断开
    await rect(cx - 192, cy + 128);
    await rect(cx + 120, cy + 128);
    await call("connector_insert", {
      start: { x: cx - 120, y: cy + 150 },
      end: { x: cx + 120, y: cy + 150 },
      connector: "straight",
      zoom,
    });
    // 直接经 IPC 摆的元素：界面手里的场景还是旧的，重新打开文档让它跟上
    await p.reload();
    await p.getByRole("tab", { name: title, exact: true }).click();
    await page.waitFor();
    const beforeDrop = await scene();
    const straight = beforeDrop.items.filter((item) => item.kind === "connector").at(-1);
    const tile = p.locator("aside[data-pane]").getByRole("button", { name: "矩形", exact: true });
    await tile.scrollIntoViewIfNeeded();
    const box = await tile.boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.mouse.down();
    await p.mouse.move(...(await xy(0, 150)), { steps: 16 });
    const highlight = p.locator(`[data-split-target="${straight.id}"]`);
    // 水平线的包围盒高度为 0：只等它挂上，不等「可见」
    // 水平线的包围盒高度为 0：只等它挂上，不等「可见」
    await highlight.waitFor({ state: "attached" });
    const dropped = response("element_insert");
    await p.mouse.up();
    const split = await (await dropped).json();
    await highlight.waitFor({ state: "detached" });
    assert.equal(shapes(split), 7, "多一个图形");
    assert.equal(lines(split), 5, "线断成两段");
    const spliced = split.items.find((item) => item.kind === "shape" && !beforeDrop.items.some((old) => old.id === item.id));
    // 落点按整 pt 取整，差 1 以内都算落在松开处
    assert.ok(
      Math.abs(spliced.x - (cx - 60)) < 1.5 && Math.abs(spliced.y - (cy + 110)) < 1.5,
      `矩形落在松开处（中心在线上）：${spliced.x},${spliced.y}`,
    );
    assert.equal(split.selection.ids[0], spliced.id, "选中的是新图形");
    const halves = split.items.filter((item) => item.kind === "connector" && item.id !== straight.id && !beforeDrop.items.some((old) => old.id === item.id));
    assert.equal(halves.length, 1, "补了后半段");
    // 落下去的图形按整 pt 取整：线头跟着差 1 以内
    const near = (end, x, y) => Math.abs(end.x - x) < 1.5 && Math.abs(end.y - y) < 1.5;
    const head = split.items.find((item) => item.id === straight.id);
    // 原线：丁右胶点 → 矩形左边；新线：矩形右边 → 戊左胶点
    assert.ok(near(head.ends[0], cx - 120, cy + 150) && near(head.ends[1], cx - 60, cy + 150), `原线的前半段：${JSON.stringify(head.ends)}`);
    assert.ok(near(halves[0].ends[0], cx + 60, cy + 150) && near(halves[0].ends[1], cx + 120, cy + 150), `新线的后半段：${JSON.stringify(halves[0].ends)}`);
    const undone = await call("undo", { zoom });
    assert.equal(shapes(undone), 6, "一步撤销：矩形与后半段一起回去");
    assert.equal(lines(undone), 4);

    // ④ 悬空的线头：己的右胶点拉出一条直线、线头悬空；双击线头接上一个新图形并直接开始输入
    await rect(cx - 192, cy - 250);
    await call("connector_insert", {
      start: { x: cx - 120, y: cy - 228 },
      end: { x: cx + 60, y: cy - 228 },
      connector: "straight",
      zoom,
    });
    const dangling = (await scene()).items.filter((item) => item.kind === "connector").at(-1);
    await call("selection_set", { ids: [dangling.id], zoom });
    await p.reload();
    await p.getByRole("tab", { name: title, exact: true }).click();
    await page.waitFor();
    const tipHandle = p.locator(`[data-endpoint="1"][data-bound="false"]`);
    await tipHandle.waitFor();
    await p.mouse.dblclick(...(await xy(60, -228)));
    const editor = p.getByRole("textbox", { name: "文字编辑" });
    await editor.waitFor();
    const attached = await scene();
    assert.equal(shapes(attached), 8, "多一个图形");
    assert.equal(lines(attached), 5, "线还是原来那条");
    const bound = attached.items.find((item) => item.id === dangling.id);
    const grown = attached.items.find((item) => item.id === attached.selection.ids[0]);
    // 顺着线头朝右的方向，离线头 40，尺寸照己（72×44）
    assert.ok(Math.abs(grown.x - (cx + 100)) < 0.01 && Math.abs(grown.y - (cy - 250)) < 0.01, `新图形在线头前面：${grown.x},${grown.y}`);
    assert.ok(Math.abs(grown.width - 72) < 0.01 && Math.abs(grown.height - 44) < 0.01, "尺寸照线另一头的图形");
    assert.ok(near(bound.ends[1], cx + 100, cy - 228), `线头钉在新图形朝左的端口上：${JSON.stringify(bound.ends)}`);
    await editor.fill("完成");
    await p.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  });
  console.log("编辑手感：角度吸附（斜参考线）、快速添加连到已有图形与 Alt 强制新建、落线插入、悬空线头双击接图通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
