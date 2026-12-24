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
      if (language !== "en") await useSvgFixture(call);
      const before = await call("doc_new", { zoom: 1, title: "绘图" });
      const page = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: 1454, height: 902 },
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
      assert.deepEqual(errors, []);
      await page.close();
    });
    console.log(
      language,
      "八项精确绘图双击、键盘、非法半径、选区、角度、路径、撤销重做和 SVG 通过",
    );
  }
} finally {
  await browser.close();
}
