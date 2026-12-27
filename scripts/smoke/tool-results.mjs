// 以实际落图、障碍穿越、文字排版和撤销结果判定工具是否生效。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";
const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const doc = await run("doc_new", { title: "工具结果" });
    const x = doc.page.width / 2,
      y = doc.page.height / 2;
    const obstacle = await run("element_insert", {
      shape: "rectangle",
      x: x - 40,
      y: y - 30,
      width: 80,
      height: 60,
      exact: true,
    });
    const text = await run("text_commit", {
      id: obstacle.items[0].id,
      content: "文本换行和高度会影响这段文字的实际排版效果，需要足够长才能比较。",
    });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(7000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const sheet = p.locator('[data-canvas="page"]');
    await sheet.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const viewport = p.locator("[data-canvas-viewport]");
    const act = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(r.ok());
      return r.json();
    };
    const key = async (cmd, code) => {
      await viewport.focus();
      return act(cmd, () => p.keyboard.press(code));
    };
    const undo = async (before) => {
      const result = await key("undo", mod + "+z");
      assert.deepEqual(result.items, before.items);
      assert.equal(result.history.undo.length, before.history.undo.length);
    };
    const choose = async (tool, label) => {
      await p.getByRole("button", { name: tool + "更多选项", exact: true }).click();
      await p
        .getByRole("menu", { name: tool, exact: true })
        .getByText(label, { exact: true })
        .click();
    };
    await key("selection_all", mod + "+a");
    const nowrap = await act("text_style_set", () => choose("文本", "自动换行"));
    assert.equal(nowrap.items[0].text_wrap, false);
    assert.equal(nowrap.items[0].text.length, 1);
    assert(text.items[0].text.length > 1);
    await undo(text);
    const taller = await act("text_style_set", () => choose("文本", "根据文字调整文本框大小"));
    assert.equal(taller.items[0].auto_fit, "resize_shape");
    assert(taller.items[0].height > text.items[0].height);
    assert.equal(taller.items[0].width, text.items[0].width);
    await undo(text);
    await key("selection_set", "Escape");
    const point = (dx, dy) =>
      sheet.evaluate(
        (el, xy) => {
          const v = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
          return [Math.round(v.x), Math.round(v.y)];
        },
        [x + dx, y + dy],
      );
    const draw = async (dy, slant = 0) =>
      act("gesture_end", async () => {
        await p.mouse.move(...(await point(-180, dy)));
        await p.mouse.down();
        await p.mouse.move(...(await point(180, dy + slant)), { steps: 12 });
        await p.mouse.up();
      });
    const connector = (label) => choose("连接线", label);
    await connector("重复当前工具");
    await connector("连接线");
    const routed = await draw(0);
    const line = routed.items.at(-1);
    assert.equal(line.connector_kind, "orthogonal");
    assert.notEqual(line.avoid, false);
    const crosses = async (item) =>
      sheet.evaluate(
        (el, { item, x, y }) => {
          const path = el.ownerDocument.createElementNS("http://www.w3.org/2000/svg", "path");
          path.setAttribute("d", item.path);
          for (let n = 0; n <= path.getTotalLength(); n++) {
            const pt = path.getPointAtLength(n);
            if (Math.abs(pt.x + item.x - x) < 39 && Math.abs(pt.y + item.y - y) < 29) return true;
          }
          return false;
        },
        { item, x, y },
      );
    assert.equal(await crosses(line), false);
    const direct = await act("element_style_set", () => connector("自动避障"));
    assert.equal(direct.items.at(-1).avoid, false);
    assert.equal(await crosses(direct.items.at(-1)), true);
    await undo(routed);
    const second = await draw(-110);
    assert.equal(second.items.length, routed.items.length + 1);
    assert.equal(second.items.at(-1).avoid, false);
    await connector("重复当前工具");
    for (const [label, kind, dy] of [
      ["曲线连接线", "curved", 80],
      ["直线连接线", "straight", -200],
      ["自由曲线连接线", "freehand", 160],
    ]) {
      await connector(label);
      const before = await run("scene_get");
      const result = await draw(dy, 40);
      const item = result.items.at(-1);
      assert.equal(item.connector_kind, kind);
      assert.equal(result.history.undo.length, before.history.undo.length + 1);
      assert.equal(item.path.includes("C"), kind !== "straight", item.path);
      assert(item.ends.length === 2 && item.marker_path);
      await undo(before);
    }
    assert.deepEqual(errors, []);
    console.log(
      native ? "GPU" : "SVG",
      "换行、自动增高、重复落线、绕障及关闭、四种实际路径与逐步撤销通过",
    );
    await p.close();
  });
} finally {
  await browser.close();
}
