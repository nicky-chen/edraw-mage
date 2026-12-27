// 不等尺寸、非等距的矩形才能区分边、中线和间隙。通过真实菜单执行，核对坐标和视口。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const near = (a, b) => assert(Math.abs(a - b) < 1e-6, a + " ≠ " + b);
try {
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const doc = await run("doc_new", { title: "对齐" });
    const cx = doc.page.width / 2,
      cy = doc.page.height / 2;
    for (const [dx, dy, width, height] of [
      [-183, -126, 68, 38],
      [-67, -51, 87, 54],
      [69, 61, 100, 44],
    ]) {
      await run("element_insert", {
        shape: "rectangle",
        x: cx + dx,
        y: cy + dy,
        width,
        height,
        exact: true,
      });
    }
    const original = await run("selection_set", { ids: [] });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const sheet = p.locator("[data-canvas=page]");
    const viewport = p.locator("[data-canvas-viewport]");
    await sheet.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const point = (x, y) =>
      sheet.evaluate(
        (el, xy) => {
          const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        [x, y],
      );
    const act = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(r.ok(), await r.text());
      await p.evaluate(
        () =>
          new Promise((done) =>
            requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
          ),
      );
      return r.json();
    };
    const key = async (cmd, code) => {
      await viewport.focus();
      return act(cmd, () => p.keyboard.press(mod + "+" + code));
    };
    const choose = async (label, floating) => {
      const root = p.locator(floating ? "[data-selection-tools]" : '[data-ribbon-tab="home"]');
      await root.getByRole("button", { name: "对齐", exact: true }).click();
      const menu = p.getByRole("menu", { name: "对齐", exact: true });
      return act("arrange", () => menu.getByRole("menuitem", { name: label, exact: true }).click());
    };
    const undo = async (before) => {
      const restored = await key("undo", "z");
      assert.deepEqual(restored.items, original.items);
      assert.deepEqual(restored.selection.ids, before.selection.ids);
      assert.equal(restored.history.undo.length, before.history.undo.length);
    };
    const single = await act("selection_pick", async () =>
      p.mouse.click(...(await point(cx - 30, cy - 25))),
    );
    assert.deepEqual(single.selection.ids, [original.items[1].id]);
    await p.mouse.click(...(await point(cx - 30, cy - 25)), { button: "right" });
    await p.locator('[data-menu-id="align"]').hover();
    const fromMenu = await act("arrange", () => p.locator('[data-menu-id="align-right"]').click());
    near(fromMenu.items[1].x + fromMenu.items[1].width, doc.page.width);
    await undo(single);
    const axes = [
      ["x", "width", ["左对齐", "水平居中", "右对齐"], "水平等间距", ["左边线", "中线", "右边线"]],
      [
        "y",
        "height",
        ["上对齐", "垂直居中", "底部对齐"],
        "垂直等间距",
        ["上边线", "中线", "下边线"],
      ],
    ];
    for (const multiple of [false, true]) {
      const before = multiple ? await key("selection_all", "a") : single;
      for (const [axis, size, labels] of axes) {
        const lo = multiple ? original.items[0][axis] : 0;
        const hi = multiple ? original.items[2][axis] + original.items[2][size] : doc.page[size];
        for (const [i, label] of labels.entries()) {
          const k = i / 2;
          const after = await choose(label, multiple);
          assert.equal(after.history.undo.length, before.history.undo.length + 1);
          assert.equal(after.history.undo[0].kind, "arrange.align");
          for (const [index, item] of after.items.entries()) {
            const prev = original.items[index];
            if (!multiple && index !== 1) assert.deepEqual(item, prev);
            else {
              near(item[axis] + k * item[size], lo + k * (hi - lo));
              near(item[axis === "x" ? "y" : "x"], prev[axis === "x" ? "y" : "x"]);
              near(item.width, prev.width);
              near(item.height, prev.height);
            }
          }
          const mid = after.items[1];
          const [left, top] = await point(mid.x, mid.y);
          const [right, bottom] = await point(mid.x + mid.width, mid.y + mid.height);
          const box = await viewport.boundingBox();
          assert(
            left >= box.x - 1 &&
              top >= box.y - 1 &&
              right <= box.x + box.width + 1 &&
              bottom <= box.y + box.height + 1,
            label + " 结果应可见",
          );
          await undo(before);
          console.log(multiple ? "选区" : "页面", label, "通过");
        }
      }
    }
    const all = await key("selection_all", "a");
    for (const [axis, size, , title, by] of axes) {
      for (const [i, basis] of [...by, null].entries()) {
        const label = basis ? title + "（以" + basis + "为基准）" : title;
        const after = await choose(label, true);
        const [first, mid, last] = after.items;
        assert.equal(after.history.undo.length, all.history.undo.length + 1);
        near(first[axis], original.items[0][axis]);
        near(last[axis], original.items[2][axis]);
        if (basis) {
          const at = (item) => item[axis] + (item[size] * i) / 2;
          near(2 * at(mid), at(first) + at(last));
        } else near(mid[axis] - first[axis] - first[size], last[axis] - mid[axis] - mid[size]);
        await undo(all);
        console.log(label, "通过");
      }
    }
    const result = await choose("右对齐", false);
    await undo(all);
    assert.deepEqual((await key("redo", "Shift+z")).items, result.items);
    await p.close();
    await run("doc_new", { title: "换页" });
    await run("doc_open", { id: doc.doc.id });
    assert.deepEqual((await run("scene_get")).items, result.items);
    // 移动连接线的其中一个图形，只改变这一端。撤销需要恢复真实路线。
    const [a, b] = result.items;
    const attached = await run("connector_insert", {
      start: { x: a.x + a.width / 2, y: a.y + a.height },
      end: { x: b.x + b.width / 2, y: b.y },
      connector: "straight",
    });
    await run("selection_set", { ids: [a.id] });
    const moved = await run("arrange", {
      action: { kind: "align", alignment: "left", target: "page" },
    });
    const wire = moved.items.at(-1);
    near(wire.ends[0].x, a.width / 2);
    near(wire.ends[0].y, a.y + a.height);
    assert.deepEqual(wire.ends[1], attached.items.at(-1).ends[1]);
    assert.deepEqual((await run("undo")).items, attached.items);
    assert.deepEqual(errors, []);
    console.log(native ? "GPU" : "SVG", "六向对齐、八种分布、撤销、重做和重开通过");
  });
} finally {
  await browser.close();
}
