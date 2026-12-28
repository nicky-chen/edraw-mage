// 标注找空位：连接线的标注线上方被图形挡住就换到下方，同一对图形间两条反向的线标注各在一侧；
// 文字编辑框跟着标注落位。（不骑拐角、躲开交叉线由引擎的单测盖着）
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-label-place-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "标注找空位";
    const doc = await call("doc_new", { title });
    const cx = doc.page.width / 2;
    const cy = doc.page.height / 2;
    const rect = (x, y, width = 72, height = 44) =>
      call("element_insert", { shape: "rectangle", x, y, width, height, exact: true, zoom });
    await rect(cx - 192, cy - 22);
    await rect(cx + 120, cy - 22);
    // 横线甲 → 乙在 y = cy 上；标注「否」平时在线上方（底边离线 6）
    const line = (
      await call("connector_insert", {
        start: { x: cx - 120, y: cy },
        end: { x: cx + 120, y: cy },
        connector: "straight",
        zoom,
      })
    ).selection.ids[0];
    await call("text_commit", { id: line, content: "否", zoom });
    const scene = () => call("scene_get", { zoom });
    const labelOf = (s, id) => {
      const item = s.items.find((e) => e.id === id);
      return { x: item.x + item.text[0].x + item.text[0].width / 2, y: item.y + item.text[0].y };
    };
    let current = await scene();
    let label = labelOf(current, line);
    assert.ok(Math.abs(label.x - cx) < 0.5 && label.y < cy - 6, `平时在上方：${JSON.stringify(label)}`);
    // 线上方压着一个图形：换到下方
    const blocker = (await rect(cx - 50, cy - 44, 100, 22)).selection.ids[0];
    current = await scene();
    label = labelOf(current, line);
    assert.ok(Math.abs(label.x - cx) < 0.5 && label.y > cy + 6, `上方被挡换到下方：${JSON.stringify(label)}`);
    await call("selection_set", { ids: [blocker], zoom });
    await call("element_delete", { zoom });
    current = await scene();
    assert.ok(labelOf(current, line).y < cy - 6, "图形删掉后回到上方");

    // 乙 → 甲的反向线也带标注：两条线重叠在同一段上，两个标注各在一侧
    const back = (
      await call("connector_insert", {
        start: { x: cx + 120, y: cy },
        end: { x: cx - 120, y: cy },
        connector: "straight",
        zoom,
      })
    ).selection.ids[0];
    await call("text_commit", { id: back, content: "是", zoom });
    current = await scene();
    const first = labelOf(current, line);
    const second = labelOf(current, back);
    assert.ok((first.y < cy) !== (second.y < cy), `两个标注各在一侧：${JSON.stringify({ first, second })}`);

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
    // 双击下方那个标注：编辑框就在标注的位置上（线的下方）
    const below = first.y > cy ? line : back;
    const target = first.y > cy ? first : second;
    await p.mouse.dblclick(...(await xy(target.x - cx, target.y - cy)));
    const editor = p.getByRole("textbox", { name: "文字编辑" });
    await editor.waitFor();
    const box = await editor.boundingBox();
    const lineY = (await xy(0, 0))[1];
    assert.ok(box.y > lineY, `编辑框在线的下方：${box.y} > ${lineY}`);
    assert.equal((await scene()).selection.ids[0], below);
    await p.keyboard.press("Escape");
    await editor.waitFor({ state: "detached" });
    assert.deepEqual(errors, []);
  });
  console.log("标注找空位：上方被挡换边、同对反向线的标注各在一侧、编辑框跟着落位通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
