import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  await withBridge(":memory:", async (call, url) => {
    if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "Brush" });
    const shapes = [];
    for (let i = 0; i < 4; i++) {
      const result = await run("element_insert", {
        shape: "rectangle",
        x: 210 + i * 105,
        y: 215,
        width: 70,
        height: 50,
        exact: true,
      });
      shapes.push(result.selection.ids[0]);
    }
    const [source, a, b, locked] = shapes;
    await run("arrange", { action: { kind: "set_protection", aspect: "style", on: true } });
    await run("selection_set", { ids: [source] });
    const color = "#ea4912";
    const initial = await run("element_style_set", { fill: { kind: "solid", color, opacity: 1 } });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 940 } });
    p.setDefaultTimeout(5000);
    const errors = [],
      calls = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.on("request", (r) => {
      if (r.url().endsWith("/ipc/style_copy")) calls.push(r.postDataJSON().req.targets);
    });
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const page = p.locator('[data-canvas="page"]');
    const ribbon = p.getByRole("button", { name: "格式刷", exact: true });
    const quick = p.locator("[data-format-tools]").getByRole("button", { name: /格式刷/ });
    const click = async (id) => {
      const item = initial.items.find((i) => i.id === id);
      const [x, y] = await page.evaluate(
        (el, point) => {
          const pt = new DOMPoint(...point).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        item ? [item.x + 35, item.y + 25] : [270, 390],
      );
      await p.mouse.click(x, y);
    };
    const scene = () => run("scene_get");
    const apply = async (id) => {
      const res = p.waitForResponse((r) => r.url().endsWith("/ipc/style_copy"));
      await click(id);
      assert((await res).ok());
      await p.waitForTimeout(180);
      console.log("style_copy", calls.length);
    };
    const fill = async (id) => (await scene()).items.find((i) => i.id === id).fill;
    await quick.waitFor();
    await ribbon.dblclick();
    await apply(a);
    assert.deepEqual(calls, [[a]]);
    assert.equal(await fill(a), color);
    await apply(b);
    assert.deepEqual(calls, [[a], [b]]);
    assert.equal(await fill(b), color);
    await p.keyboard.press(mod + "+z");
    await p.waitForTimeout(250);
    assert.notEqual(await fill(b), color);
    assert.equal(calls.length, 2);
    await p.keyboard.press("Escape");
    await p.waitForTimeout(100);
    assert.deepEqual((await scene()).selection.ids, [b]);
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await quick.click();
    await apply(b);
    assert.equal(await fill(b), color);
    assert.equal(await quick.getAttribute("aria-pressed"), "false");
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await quick.dblclick();
    await click(null);
    await quick.waitFor({ state: "hidden" });
    assert.equal(calls.length, 3);
    const before = (await scene()).history;
    await apply(locked);
    assert.notEqual(await fill(locked), color);
    assert.deepEqual((await scene()).history, before);
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await quick.waitFor();
    await apply(locked);
    assert.deepEqual(calls, [[a], [b], [b], [locked], [locked]]);
    await click(source);
    await p.waitForFunction(() => document.querySelector("[data-format-tools]") !== null);
    await p.waitForTimeout(180);
    assert.deepEqual((await scene()).selection.ids, [source]);
    await p.waitForTimeout(120);
    await p.keyboard.press("Delete");
    await p.waitForTimeout(150);
    assert(!(await scene()).items.some((i) => i.id === source));
    await click(a);
    assert.equal(await quick.getAttribute("aria-pressed"), "false");
    assert.equal(calls.length, 5);
    assert.deepEqual(errors, []);
    await p.close();
  });
} finally {
  await browser.close();
}
