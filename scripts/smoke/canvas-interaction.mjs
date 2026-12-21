import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-canvas-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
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
    await box(120, 0);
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
    await p.goto(url);
    await p.getByRole("tab", { name, exact: true }).click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    const native = process.env.EM_NATIVE === "1";
    if (native) {
      await p.locator("[data-renderer]").click();
      await p
        .getByText(/原生 GPU/)
        .last()
        .click();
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
    await click(-120, 0);
    await handles.first().waitFor();
    assert.equal(await handles.count(), 9);
    await shot("selected");
    await click(-120, 0, 2);
    await input.waitFor();
    assert.equal(await input.innerText(), "审批");
    await shot("editing");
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
      assert.equal(await guides.locator('line[data-axis="' + axis + '"]').count(), 3);
    assert.notEqual(await guides.evaluate((g) => getComputedStyle(g).stroke), "none");
    await shot("guides");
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
      assert.equal(await guides.locator('line[data-axis="' + axis + '"]').count(), 3);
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
      "画布悬停、单击、双击、标注、迟到拾取、双轴参考线、静止切换修饰键与取消通过",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
