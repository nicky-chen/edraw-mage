import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const browser = await launchSmokeBrowser();
try {
  for (const language of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    const f = t.precisionDraw;
    await withBridge(":memory:", async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const before = await call("doc_new", { zoom: 1, title: "绘图" });
      const page = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: language === "zh-TW" ? 1100 : 1454, height: 902 },
      });
      page.setDefaultTimeout(7000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const scene = () => call("scene_get", { zoom: 1 });
      const role = (kind, name, root = page) => root.getByRole(kind, { name, exact: true });
      await page.goto(url);
      await page.locator('[data-doc-id="' + before.doc.id + '"]').click();
      await role("tab", t.tabs.symbols).click();
      const tools = page.locator("[data-symbol-tools] button");
      const names = [
        "rectangle",
        "pentagon",
        "star5",
        "line",
        "rounded_rectangle",
        "ellipse",
        "quarter_arc",
        "spiral",
      ];
      const shown = page.getByRole("dialog", { name: new RegExp(f.title) });
      const button = role("button", t.maps.insert, shown);
      const ready = () => button.and(page.locator(":enabled")).waitFor();
      const set = (name, value) => role("spinbutton", name, shown).fill(String(value));
      await tools.first().press("Enter");
      await ready();
      await page.keyboard.press("Escape");
      await shown.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).history, before.history);
      for (const [i, name] of names.entries()) {
        const title = name === "line" ? t.ribbon.tools.line : t.shape[name];
        assert.equal(await tools.nth(i).getAttribute("aria-label"), title);
        await tools.nth(i).dblclick();
        await ready();
        if (i === 0 || i === 5) await set(t.common.width, 175);
        if (i === 1 || i === 2) await set(i === 1 ? f.edges : f.tips, 7);
        if (i === 3) {
          await set(f.length, 168);
          await set(f.angle, 30);
        }
        if (i === 4) {
          await set(f.radius, 99);
          await shown.getByRole("alert").waitFor();
          assert(await button.isDisabled());
          await set(f.radius, 15);
        }
        if (i === 6) {
          await set(f.sweep, 240);
          await role("checkbox", f.closed, shown).check();
          await role("checkbox", f.clockwise, shown).uncheck();
        }
        if (i === 7) {
          await set(f.turns, 5);
          await set(f.inner, 12);
        }
        await ready();
        assert.equal((await scene()).items.length, i);
        if (process.env.EM_MAP_CHECK && [2, 6, 7].includes(i) && language === "zh")
          await shown.screenshot({ path: process.env.EM_MAP_CHECK + "/p-" + i + ".png" });
        const changed = page.waitForResponse((r) => r.url().endsWith("/arrange"));
        await button.click();
        assert((await changed).ok());
        await shown.waitFor({ state: "hidden" });
        const next = await scene();
        assert.equal(next.items.length, i + 1);
        assert.equal(next.history.undo.length, i + 1);
        const item = next.items.find((e) => e.id === next.selection.ids[0]);
        assert(item);
        if (i === 0 || i === 5) assert.equal(item.width, 175);
        if (i === 1 || i === 2) assert.equal(item.path.split("L").length, i === 1 ? 7 : 14);
        if (i === 3) assert.equal(item.kind, "connector");
        if (i === 4) assert(item.path.includes("A"));
        if (i === 6) assert(item.path.endsWith("Z"));
        if (i === 7) assert.equal(item.path.split("C").length, 41);
      }
      for (const [name, count] of [
        ["undo", 7],
        ["redo", 8],
      ]) {
        const done = page.waitForResponse((r) => r.url().endsWith("/" + name));
        await role("button", t.qat[name]).click();
        assert((await done).ok());
        assert.equal((await scene()).items.length, count);
      }
      assert((await call("export_svg", {})).toString().includes("<path"));
      const paper = page.locator('[data-canvas="page"]');
      const viewport = page.locator("[data-canvas-viewport]");
      const view = await viewport.boundingBox();
      const x = Math.round(view.x + view.width * 0.32);
      const y = Math.round(view.y + view.height * 0.4);
      const point = await paper.evaluate(
        (el, [x, y]) => {
          const at = new DOMPoint(x, y).matrixTransform(el.getScreenCTM().inverse());
          return { x: at.x, y: at.y };
        },
        [x, y],
      );
      await tools.nth(1).click();
      await page.mouse.dblclick(x, y);
      await ready();
      assert.equal((await scene()).items.length, 8);
      await page.keyboard.press("Escape");
      await shown.waitFor({ state: "hidden" });
      await page.mouse.click(x, y);
      await page.keyboard.press("Escape");
      await tools.nth(2).click();
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 60, y + 80, { steps: 3 });
      await viewport.dispatchEvent("pointercancel", { pointerId: 1 });
      await page.mouse.up();
      await page.waitForTimeout(420);
      assert.equal((await scene()).history.undo.length, 8);
      for (const i of [2, 7]) {
        if ((await tools.nth(i).getAttribute("aria-pressed")) !== "true")
          await tools.nth(i).click();
        await page.mouse.dblclick(x, y);
        await ready();
        const toggle = role("checkbox", i === 2 ? f.relative : f.taper, shown);
        await set(f.inner, 17);
        await toggle.check();
        const label = i === 2 ? f.inset : f.decay;
        await set(label, 100);
        await shown.getByRole("alert").waitFor();
        assert(await button.isDisabled());
        await set(label, 45);
        if (i === 7) await set(f.quarters, 5);
        await toggle.uncheck();
        assert.equal(await role("spinbutton", f.inner, shown).inputValue(), "17");
        await set(f.inner, "");
        await toggle.check();
        assert.equal(await role("spinbutton", label, shown).inputValue(), "45");
        await ready();
        const history = i === 2 ? 8 : 9;
        assert.equal((await scene()).history.undo.length, history);
        await button.click();
        await shown.waitFor({ state: "hidden" });
        const next = await scene();
        assert.equal(next.history.undo.length, history + 1);
        const item = next.items.find((e) => e.id === next.selection.ids[0]);
        assert(
          Math.abs(item.x + item.width / 2 - point.x) < 1 &&
            Math.abs(item.y + item.height / 2 - point.y) < 1,
          JSON.stringify([item.x, item.y, point]),
        );
        if (i === 7) assert.equal(item.path.split("C").length, 11);
        else assert.equal(item.path.split("L").length, 10);
      }
      await tools.nth(1).click();
      const inserted = page.waitForResponse((r) => r.url().endsWith("/element_insert"));
      await page.mouse.click(x + 90, y);
      assert((await inserted).ok());
      assert.equal((await scene()).history.undo.length, 11);
      const undo = page.waitForResponse((r) => r.url().endsWith("/undo"));
      await role("button", t.qat.undo).click();
      await undo;
      const saved = (await scene()).items;
      assert.equal(saved.length, 10);
      assert((await call("export_svg", {})).toString().includes("<path"));
      for (const [command, size] of [
        ["undo", 9],
        ["redo", 10],
      ]) {
        const response = page.waitForResponse((r) => r.url().endsWith("/" + command));
        await role("button", t.qat[command]).click();
        assert((await response).ok());
        assert.equal((await scene()).items.length, size);
      }
      assert.deepEqual(errors, []);
      await page.close();
      await call("doc_close", { id: before.doc.id, zoom: 1 });
      const reopened = await call("doc_open", { id: before.doc.id, zoom: 1 });
      assert.deepEqual(reopened.scene.items, saved);
    });
    console.log(
      language,
      "八项精确绘图、画布定位、取消、比例、分段、键盘、非法半径、选区、角度、路径、撤销重做和 SVG 通过",
    );
  }
  await withBridge(":memory:", async (call, url) => {
    if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc, page } = await run("doc_new", { title: "纸边绘图" });
    await run("page", { action: { kind: "set_auto_expand", enabled: false } });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 2200, height: 1440 } });
    p.setDefaultTimeout(10000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    // 模拟工具已可用、图库还未加载成功的冷启动。
    await p.route("**/ipc/symbol_catalog", (route) => route.fulfill({ json: [] }));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    await p.getByRole("tab", { name: "符号", exact: true }).click();
    const tools = p.locator("[data-symbol-tools] button");
    const sheet = p.locator("[data-canvas=page]");
    const viewport = p.locator("[data-canvas-viewport]");
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    const fire = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(r.ok(), await r.text());
      return r.json();
    };
    const dialog = p.getByRole("dialog").last();
    const insert = dialog.getByRole("button", { name: "插入", exact: true });
    await tools.first().press("Enter");
    await dialog.getByRole("spinbutton").first().fill("2000");
    await dialog.getByRole("alert").waitFor();
    assert(await insert.isDisabled());
    await p.keyboard.press("Escape");
    assert.equal((await run("scene_get")).items.length, 0);
    let last;
    for (const [precise, indexes] of [[false, [0, 1, 2, 4, 5, 6, 7]], [true, [1, 2, 7]]]) {
      for (const i of indexes) {
        await tools.nth(i).click();
        const at = await sheet.evaluate((el, xy) => {
          const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        }, [i % 2 ? page.width - 6 : 6, i % 3 ? page.height - 6 : 6]);
        if (precise) {
          await p.mouse.dblclick(...at);
          last = await fire("arrange", () => insert.click());
          await dialog.waitFor({ state: "hidden" });
        } else {
          last = await fire("element_insert", () => p.mouse.click(...at));
        }
        const item = last.items.at(-1);
        if (!precise) {
          const size = i === 0 ? [100, 22] : i === 4 || i === 5 ? [160, 100] : [120, 120];
          assert.deepEqual([item.width, item.height], size);
        }
        assert(item.x >= -1e-6 && item.y >= -1e-6);
        assert(item.x + item.width <= page.width + 1e-6);
        assert(item.y + item.height <= page.height + 1e-6);
        await viewport.focus();
        const back = await fire("undo", () => p.keyboard.press(mod + "+z"));
        assert.deepEqual(back.items, last.items.slice(0, -1));
        const forward = await fire("redo", () => p.keyboard.press(mod + "+Shift+z"));
        assert.deepEqual(forward.items, last.items);
      }
    }
    assert.equal(last.items.length, 10);
    assert.deepEqual(errors, []);
    await p.close();
    await run("doc_close", { id: doc.id });
    assert.deepEqual((await run("doc_open", { id: doc.id })).scene.items, last.items);
    console.log("纸边单击七种图形、双击精确绘图、超限禁用、撤销重做和重开通过");
  });
} finally {
  await browser.close();
}
