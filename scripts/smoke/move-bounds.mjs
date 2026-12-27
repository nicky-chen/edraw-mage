// 真实模板的右侧节点只离内框约 2pt。覆盖键盘和不吸附拖动，连线仍要跟着走。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const undoKey = process.platform === "darwin" ? "Meta+z" : "Control+z";
const near = (a, b, tol = 1e-6) => assert(Math.abs(a - b) < tol, a + " ≠ " + b);
try {
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const doc = await call("doc_new_from_template", { template: "ideation", zoom: 1 });
    const box = doc.items.find((e) => e.raw_text === "归入创意库");
    assert(box);
    const wire = doc.items.find((e) => e.raw_text === "否" && e.ends);
    assert(wire);
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1800, height: 1450 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const sheet = p.locator("[data-canvas=page]");
    const guide = p.locator("[data-canvas=margins]");
    const selection = p.locator("[data-selection] polygon").first();
    await guide.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const center = () =>
      sheet.evaluate((el, b) => {
        const pt = new DOMPoint(b.x + b.width / 2, b.y + b.height / 2).matrixTransform(
          el.getScreenCTM(),
        );
        return [pt.x, pt.y];
      }, box);
    const act = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(r.ok());
      await p.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
          ),
      );
      return r.json();
    };
    await p.mouse.click(...(await center()));
    await selection.waitFor({ state: "attached" });
    const key = (code) => act("arrange", () => p.keyboard.press(code));
    const left = (10 * 72) / 25.4;
    const right = doc.page.width - left - box.width;
    const check = (scene, x) => {
      assert.deepEqual(scene.selection.ids, [box.id]);
      const item = scene.items.find((e) => e.id === box.id);
      near(item.x, x);
      near(item.y, box.y);
      const line = scene.items.find((e) => e.id === wire.id);
      // 越过判断节点后两端会自动换边。
      const decision = doc.items.find((e) => e.raw_text === "得分达标？");
      const swapped = x < decision.x;
      near(line.ends[1].x, swapped ? x + box.width : x);
      near(line.ends[1].y, wire.ends[1].y);
      near(line.ends[0].x, swapped ? decision.x : decision.x + decision.width);
      near(line.ends[0].y, wire.ends[0].y);
      assert.equal(scene.page.width, doc.page.width);
    };
    const undo = async () => {
      const restored = await act("undo", () => p.keyboard.press(undoKey));
      assert.deepEqual(restored.items, doc.items);
      assert.deepEqual(restored.selection.ids, [box.id]);
    };
    const first = await key("Shift+ArrowRight");
    check(first, right);
    const again = await key("Shift+ArrowRight");
    check(again, right);
    assert.deepEqual(again.history, first.history);
    const back = await key("ArrowLeft");
    assert(back.items.find((e) => e.id === box.id).x < right);
    await undo();
    for (const atRight of [false, true]) {
      const edge = await guide.evaluate((el, right) => {
        const b = el.getBBox();
        return new DOMPoint(b.x + (right ? b.width : 0), b.y).matrixTransform(el.getScreenCTM()).x;
      }, atRight);
      const start = await center();
      await p.mouse.move(...start);
      await p.mouse.down();
      await p.keyboard.down("Alt");
      await p.mouse.move(edge + (atRight ? 55 : -55), start[1], { steps: 6 });
      // 用虚框的实际顶点。描边和阴影会把 SVG 的屏幕外接框额外撑大。
      const atEdge = (selector) =>
        p.waitForFunction(
          ([selector, right, edge]) => {
            const el = document.querySelector(selector);
            if (!el) return false;
            const corner = el.points[right ? 1 : 0].matrixTransform(el.getScreenCTM());
            return Math.abs(corner.x - edge) < 0.5;
          },
          [selector, atRight, edge],
        );
      await atEdge("[data-move-preview] polygon");
      const result = await act("gesture_end", () => p.mouse.up());
      await p.keyboard.up("Alt");
      check(result, atRight ? right : left);
      await atEdge("[data-selection] polygon");
      await undo();
    }
    assert.deepEqual(errors, []);
    console.log("创意筛选流程：归入创意库左右拖动、微调、连线跟随和撤销通过");
  });
} finally {
  await browser.close();
}
