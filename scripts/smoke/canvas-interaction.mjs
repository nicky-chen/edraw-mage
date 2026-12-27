import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-canvas-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
try {
  await withBridge(db, async (call, url) => {
    const name = "画布拾取回归";
    const doc = await call("doc_new", { title: name });
    const x = doc.page.width / 2,
      y = doc.page.height / 2;
    const box = async (dx, dy) =>
      (
        await call("element_insert", {
          shape: "rectangle",
          x: x + dx - 36,
          y: y + dy - 22,
          width: 72,
          height: 44,
          exact: true,
          zoom: 1,
        })
      ).selection.ids[0];
    const id = await box(-120, 0);
    await call("text_commit", { id, content: "审批", zoom: 1 });
    const other = await box(120, 0);
    await box(0, 110);
    await box(-120, 110);
    const line = (
      await call("connector_insert", {
        start: { x: x - 84, y },
        end: { x: x + 84, y },
        connector: "straight",
        zoom: 1,
      })
    ).selection.ids[0];
    const upright = (
      await call("connector_insert", {
        start: { x: x + 215, y: y - 75 },
        end: { x: x + 215, y: y + 75 },
        connector: "straight",
        zoom: 1,
      })
    ).selection.ids[0];
    const labeled = await call("text_commit", { id: upright, content: "右侧标注", zoom: 1 });
    const vertical = labeled.items.find((e) => e.id === upright);
    const label = vertical.text[0];
    const labelX = vertical.x + label.x + label.width / 2 - x;
    const labelY = vertical.y + label.y - y;
    assert(labelX > 225);
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    const errors = [];
    p.setDefaultTimeout(5500);
    p.on("pageerror", (e) => errors.push(e.message));
    const native = process.env.EM_NATIVE === "1";
    if (!native) await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name, exact: true }).click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    if (native) {
      await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    }
    const shot = async (state) => {
      if (!process.env.EM_SHOTS) return;
      const center = await xy(0, 0);
      await p.screenshot({
        path: join(process.env.EM_SHOTS, (native ? "gpu" : "svg") + "-" + state + ".png"),
        clip: {
          x: Math.round(center[0]) - 300,
          y: Math.round(center[1]) - 162,
          width: 600,
          height: 324,
        },
      });
    };
    const xy = async (dx, dy) =>
      page.evaluate(
        (node, [cx, cy]) => {
          const pt = new DOMPoint(cx, cy).matrixTransform(node.getScreenCTM());
          return [pt.x, pt.y];
        },
        [x + dx, y + dy],
      );
    const click = async (dx, dy, count = 1) =>
      p.mouse.click(...(await xy(dx, dy)), { clickCount: count });
    const input = p.locator('[contenteditable="true"][role="textbox"]');
    const handles = p.locator("[data-handle]");
    const ends = p.locator("[data-endpoint]");
    const mid = p.locator("[data-bend-handle]");
    const guides = p.locator('[data-canvas="guides"]');
    const response = (cmd) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
    const scene = () => call("scene_get", { zoom: 1 });
    const hover = p.locator('[data-canvas="hover-guides"]');
    // 读数位于纸面 SVG 外。鼠标穿透不代表文字禁选，两个内核都检查实际样式和选区。
    const readout = p.locator('[data-canvas="gesture-readout"]');
    const checkReadout = async (expected) => {
      await readout.waitFor();
      assert.match(await readout.innerText(), expected);
      const state = await readout.evaluate((el) => ({
        selection: window.getSelection()?.toString(),
        selectable: [el, ...el.querySelectorAll("span")].some((part) => {
          const style = getComputedStyle(part);
          return (style.userSelect || style.webkitUserSelect) !== "none";
        }),
      }));
      assert.deepEqual(state, { selection: "", selectable: false });
    };
    await p.mouse.move(...(await xy(-240, -120)));
    await p.mouse.down();
    await p.mouse.move(...(await xy(-180, -90)), { steps: 5 });
    await checkReadout(/×/);
    await p.keyboard.press("Escape");
    await p.mouse.up();
    await readout.waitFor({ state: "detached" });
    const beforeHover = await scene();
    await p.mouse.move(...(await xy(-120, 110)));
    await hover.waitFor();
    const segments = await hover
      .locator("line")
      .evaluateAll((nodes) =>
        nodes.map((l) => [
          l.x1.baseVal.value,
          l.y1.baseVal.value,
          l.x2.baseVal.value,
          l.y2.baseVal.value,
        ]),
      );
    assert.equal(segments.length, 2);
    assert(segments.some(([a, b, c, d]) => a === c && b > d));
    assert(segments.some(([a, b, c, d]) => b === d && a < c));
    await shot("hover");
    const afterHover = await scene();
    assert.deepEqual(afterHover.selection, beforeHover.selection);
    assert.deepEqual(afterHover.history, beforeHover.history);
    await p.mouse.move(...(await xy(-120, 78)));
    await hover.waitFor({ state: "hidden" });
    // 人为延迟悬停请求。鼠标移到画布空白处后才让它完成。
    let resume;
    const gate = new Promise((resolve) => {
      resume = resolve;
    });
    const path = "**/ipc/hover_guides";
    await p.route(
      path,
      async (route) => {
        await gate;
        await route.continue();
      },
      { times: 1 },
    );
    const requested = p.waitForRequest(path);
    await p.mouse.move(...(await xy(-120, 110)));
    await requested;
    await p.mouse.move(...(await xy(-240, 40)));
    if (native) await p.locator("[data-quick-add]").first().waitFor({ state: "hidden" });
    const late = response("hover_guides");
    resume();
    await late;
    await p.evaluate(
      () =>
        new Promise((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
        ),
    );
    assert.equal(await hover.count(), 0);
    // A 的胶点晚于 B 返回，仍只显示 B 的胶点。
    const gluePath = "**/ipc/glue_points_get";
    const glueGate = new Promise((resolve) => { resume = resolve; });
    await p.route(gluePath, async (route) => {
      await glueGate;
      await route.continue();
    }, { times: 1 });
    const pendingGlue = p.waitForRequest(gluePath);
    await p.mouse.move(...(await xy(-120, 0)));
    await pendingGlue;
    await p.mouse.move(...(await xy(120, 0)));
    const otherGlue = p.locator('[data-glue][data-for="' + other + '"]');
    await otherGlue.first().waitFor();
    const oldGlue = response("glue_points_get");
    resume();
    await oldGlue;
    await p.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await otherGlue.count(), 4);
    await click(-120, 0);
    await handles.first().waitFor();
    assert.equal(await handles.count(), 9);
    const quick = p.locator("[data-quick-add]");
    assert.equal(await quick.count(), 4);
    assert.equal(await quick.first().getAttribute("data-for"), id);
    assert.deepEqual((await scene()).history, beforeHover.history);
    await shot("selected");
    for (const [handle, expected] of [["se", /×/], ["rotate", /°/]]) {
      const box = await p.locator('[data-handle="' + handle + '"]').boundingBox();
      const px = box.x + box.width / 2;
      const py = box.y + box.height / 2;
      await p.mouse.move(px, py);
      await p.mouse.down();
      await p.mouse.move(px + 35, py + 22, { steps: 5 });
      await checkReadout(expected);
      await p.keyboard.press("Escape");
      await p.mouse.up();
      await readout.waitFor({ state: "detached" });
      await handles.first().waitFor();
    }
    assert.deepEqual((await scene()).history, beforeHover.history);
    await p.mouse.move(...(await xy(120, 0)));
    await p.locator('[data-quick-add][data-for="' + other + '"]').first().waitFor();
    assert.equal(await quick.count(), 4);
    await p.mouse.move(...(await xy(-240, 40)));
    await quick.first().waitFor({ state: "hidden" });
    const connection = p.locator("[data-connection-mode]");
    const preview = p.locator("[data-move-preview]");
    const paper = p.locator("[data-paper-preview]");
    // 第二次单击后指针停在原地，不能依赖下一次 pointerover 才出现连接控件。
    await click(-120, 0);
    await connection.waitFor();
    assert.equal(await handles.count(), 0);
    assert.equal(await p.locator("[data-glue]").count(), 4);
    assert.equal(await p.locator("[data-quick-add]").count(), 4);
    assert.equal(await connection.locator("[data-fold]").count(), 1);
    const linked = await scene();
    assert.deepEqual(linked.selection.ids, [id]);
    const dots = await p.locator("[data-glue] circle:last-child").evaluateAll((nodes) =>
      nodes.map((n) => ({ x: n.cx.baseVal.value, y: n.cy.baseVal.value })),
    );
    assert.deepEqual(dots, linked.glue_points);
    await shot("connected");
    await click(-120, 0);
    await handles.first().waitFor();
    assert.equal(await connection.count(), 0);
    await click(-120, 0, 2);
    await input.waitFor();
    assert.equal(await input.innerText(), "审批");
    assert.equal(await quick.count(), 0);
    await shot("editing");
    assert.equal(await input.evaluate((node) => {
      const style = getComputedStyle(node);
      return style.userSelect || style.webkitUserSelect;
    }), "text");
    assert.equal(await p.evaluate(() => window.getSelection()?.toString()), "审批");
    assert.equal(await handles.count(), 0);
    assert.equal(await p.locator("[data-glue]").count(), 0);
    await p.keyboard.press("Escape");
    await handles.first().waitFor();
    const pickLabel = response("selection_pick");
    await click(labelX, labelY);
    assert.deepEqual((await (await pickLabel).json()).selection.ids, [upright]);
    await ends.first().waitFor();
    await click(labelX, labelY, 2);
    await input.waitFor();
    assert.equal(await input.innerText(), "右侧标注");
    await p.keyboard.press("Escape");
    await ends.first().waitFor();
    const pickLine = response("selection_pick");
    await click(-24, 0);
    await pickLine;
    await mid.waitFor();
    assert.equal(await p.locator("[data-selection]").count(), 0);
    assert.equal(await ends.count(), 2);
    assert.equal(await p.locator('[data-bound="true"]').count(), 2);
    assert.equal((await scene()).selection.ids[0], line);
    await shot("line");
    await click(0, 0, 2);
    await input.waitFor();
    assert.equal(await ends.count(), 0);
    await p.keyboard.insertText("核准");
    const commit = response("text_commit");
    await p.keyboard.press("Escape");
    await commit;
    await mid.waitFor();
    const horizontal = (await scene()).items.find((e) => e.id === line);
    assert.equal(horizontal.raw_text, "核准");
    assert(horizontal.y + horizontal.text_box.max_y < y);
    const caption = horizontal.text[0];
    const captionX = horizontal.x + caption.x + caption.width / 2 - x;
    const captionY = horizontal.y + caption.y - y;
    assert(captionY < -6);
    await shot("caption");
    await click(-120, 0);
    await handles.first().waitFor();
    const selectCaption = response("selection_pick");
    await click(captionX, captionY);
    assert.deepEqual((await (await selectCaption).json()).selection.ids, [line]);
    await click(captionX, captionY, 2);
    await input.waitFor();
    assert.equal(await input.innerText(), "核准");
    const inputBox = await input.boundingBox();
    assert(inputBox.y + inputBox.height / 2 < (await xy(0, 0))[1]);
    await p.keyboard.press("Escape");
    await mid.waitFor();
    await p.mouse.move(...(await xy(0, 0)));
    await p.mouse.down();
    const moved = response("gesture_begin");
    await p.mouse.move(...(await xy(0, 45)));
    await moved;
    const dropped = response("gesture_end");
    await p.mouse.up();
    await dropped;
    await p.locator("[data-waypoint]").first().waitFor();
    assert.equal((await scene()).waypoints.length, 1);
    // 拾取完成之前就已停在最终位置。

    for (const cmd of ["selection_pick", "gesture_begin"]) {
      await p.route("**/ipc/" + cmd, async (route) => {
        await new Promise((r) => setTimeout(r, 90));
        await route.continue();
      });
    }
    await p.mouse.move(...(await xy(-120, 0)));
    await p.mouse.down();
    await p.mouse.move(...(await xy(-70, 55)));
    await p.mouse.move(...(await xy(2, -2)));
    await guides.waitFor();
    for (const axis of ["x", "y"])
      assert.equal(await guides.locator('line[data-axis="' + axis + '"]').count(), 1);
    assert.equal(Number(await guides.locator('[data-axis="x"]').getAttribute("x1")), x - 36);
    assert.equal(Number(await guides.locator('[data-axis="y"]').getAttribute("y1")), y - 22);
    assert.equal(await guides.evaluate((g) => getComputedStyle(g).stroke), "rgb(0, 147, 255)");
    assert(await guides.locator("line").evaluateAll((lines) => lines.every((l) =>
      l.x1.baseVal.value > 0 && l.y1.baseVal.value > 0)));
    await preview.waitFor();
    assert.equal(await preview.locator("circle").count(), 4);
    assert.equal(await preview.locator("polygon").evaluate((g) => getComputedStyle(g).stroke), "rgb(0, 255, 0)");
    assert.equal(await preview.locator("text").first().textContent(), "审批");
    const centers = await p.evaluate(() =>
      ["[data-selection] polygon", "[data-move-preview] polygon"].map((selector) => {
        const { points } = document.querySelector(selector);
        return (points[0].x + points[2].x) / 2;
      }),
    );
    assert.deepEqual(centers, [x - 120, x]);
    await shot("guides");
    await checkReadout(/X.*Y/);
    assert.equal(
      await p.evaluate(() => window.getSelection()?.toString()),
      "",
      "拖动图形时不应选中 SVG 原文",
    );
    await p.keyboard.down("Alt");
    await guides.waitFor({ state: "hidden" });
    await p.keyboard.up("Alt");
    await guides.waitFor();
    for (const axis of ["x", "y"])
      assert.equal(await guides.locator('line[data-axis="' + axis + '"]').count(), 1);
    const frame = async (act) => {
      const next = p.waitForResponse((r) => /\/ipc\/gesture_(frame|update)$/.test(r.url()));
      await act();
      return (await (await next).json()).items.find((e) => e.id === id);
    };
    const free = await frame(async () => p.mouse.move(...(await xy(2, -14))));
    const constrained = await frame(() => p.keyboard.down("Shift"));
    assert(Math.abs(constrained.y - (y - 22)) < 0.001);
    assert(Math.abs(free.y - constrained.y) > 8);
    const unlocked = await frame(() => p.keyboard.up("Shift"));
    assert.equal(unlocked.y, free.y);
    const cancel = response("gesture_cancel");
    await p.keyboard.press("Escape");
    await p.mouse.up();
    await cancel;
    await guides.waitFor({ state: "hidden" });
    assert.equal((await scene()).items.find((e) => e.id === id).x, x - 156);
    assert.equal(await preview.count(), 0);
    // 显示页边距时，四向拖动的预览和提交都止于内框，撤销后恢复。
    const margin = p.locator('[data-canvas="margins"]');
    const frameBox = await margin.evaluate((el) => {
      const { x, y, width, height } = el.getBBox();
      return { x, y, width, height };
    });
    for (const [dx, dy] of [
      [x - 4, 0],
      [4 - x, 0],
      [0, y - 4],
      [0, 4 - y],
    ]) {
      await p.mouse.move(...(await xy(-120, 0)));
      await p.mouse.down();
      await p.mouse.move(...(await xy(dx, dy)));
      const axis = dx ? "x" : "y";
      const edge =
        frameBox[axis] + (dx > 0 ? frameBox.width - 72 : dy > 0 ? frameBox.height - 44 : 0);
      await p.waitForFunction(
        ([axis, edge]) => {
          const shape = document.querySelector("[data-move-preview] polygon");
          return shape && Math.abs(shape.getBBox()[axis] - edge) < 0.001;
        },
        [axis, edge],
      );
      assert.equal(await paper.count(), 0);
      const release = response("gesture_end");
      await p.mouse.up();
      const result = await (await release).json();
      assert(Math.abs(result.items.find((e) => e.id === id)[axis] - edge) < 0.001);
      assert.equal(result.page.width, doc.page.width);
      assert.equal(result.page.height, doc.page.height);
      const undo = response("undo");
      await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      await undo;
      await preview.waitFor({ state: "detached" });
    }
    // 隐藏页边距后，自动扩展仍能从四个方向增大纸张。
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    await p.getByRole("checkbox", { name: "页边距", exact: true }).uncheck();
    await margin.waitFor({ state: "detached" });
    await p.getByRole("tab", { name: "开始", exact: true }).click();
    // 每个方向都压过纸边，原图中心的屏幕位置不随新的纸张尺寸改变。
    for (const [dx, dy] of [[x - 4, 0], [4 - x, 0], [0, y - 4], [0, 4 - y]]) {
      const anchor = await xy(120, 0);
      await p.mouse.move(...(await xy(-120, 0)));
      await p.mouse.down();
      await p.mouse.move(...(await xy(dx, dy)));
      await paper.waitFor();
      const release = response("gesture_end");
      await p.mouse.up();
      const result = await (await release).json();
      await paper.waitFor({ state: "detached" });
      assert.equal(await preview.count(), 0);
      const axis = dx ? "width" : "height";
      assert(result.page[axis] > doc.page[axis]);
      const offset = result.page.expansion_offset;
      const after = await xy(120 + offset.x, offset.y);
      assert(Math.hypot(after[0] - anchor[0], after[1] - anchor[1]) < 1.5);
      const undo = response("undo");
      await p.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
      const restored = await (await undo).json();
      assert.equal(restored.page[axis], doc.page[axis]);
      assert.equal(restored.items.find((e) => e.id === id).x, x - 156);
      await p.waitForFunction(([axis, size]) => {
        const page = document.querySelector('[data-canvas="page"]');
        return page.viewBox.baseVal[axis] === size;
      }, [axis, doc.page[axis]]);
    }
    await p.mouse.move(...(await xy(-120, 110)));
    await hover.waitFor();
    await p.mouse.wheel(0, 60);
    await hover.waitFor({ state: "hidden" });
    const newPage = response("page");
    await p.getByRole("button", { name: "新建页面", exact: true }).first().click();
    const blank = await (await newPage).json();
    assert.notEqual(blank.page.id, doc.page.id);
    assert.equal(blank.items.length, 0);
    assert.equal(await hover.count(), 0);
    assert.deepEqual(await call("hover_guides", { id }), []);
    assert.deepEqual(errors, []);
    console.log(
      native ? "GPU" : "SVG",
      "画布悬停、连接态、双击、标注、迟到拾取、原位拖影、双轴参考线、四向扩页和撤销通过",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
