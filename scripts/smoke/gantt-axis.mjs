import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-gantt-"));
const native = process.env.EM_NATIVE === "1";
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const bars = (scene) => scene.items.filter((i) => i.task);
const feb = (scene) => scene.items.find((i) => i.raw_text === "2024-02").marker_path;
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const db = join(root, lang + ".db");
    const l = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8")).task;
    await withBridge(db, async (call, url) => {
      if (!native) await useSvgFixture(call);
      const scene = await call("doc_new_from_template", {
        template: "chart_gantt",
        title: "甘特图",
        zoom: 1,
      });
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1454, height: 902 },
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(6000);
      await p.goto(url);
      await p.locator('[data-doc-id="' + scene.doc.id + '"]').click();
      const paper = p.locator('[data-canvas="page"]');
      await paper.waitFor();
      const gpu = p.locator('canvas[data-native-canvas="gpu"][data-current="true"]');
      if (native) await gpu.waitFor({ timeout: 20000 });
      const point = await paper.evaluate((el, item) => {
        const pt = new DOMPoint(item.x + item.width / 2, item.y + item.height / 2).matrixTransform(
          el.getScreenCTM(),
        );
        return [pt.x, pt.y];
      }, bars(scene)[0]);
      await p.mouse.click(...point);
      const trigger = p.getByRole("button", { name: l.schedule, exact: true });
      await trigger.click();
      const form = p.getByRole("group", { name: l.schedule, exact: true });
      const first = form.getByLabel(l.axisFirst, { exact: true });
      const scale = form.getByRole("combobox", { name: l.axisScale, exact: true });
      const apply = form.getByRole("button", { name: l.axisApply });
      const act = async (fn, ok = true) => {
        const wait = p.waitForResponse((r) => r.url().endsWith("/ipc/arrange"));
        await fn();
        const response = await wait;
        assert.equal(response.ok(), ok, await response.text());
        return response.json();
      };
      await first.fill("2024-01");
      await scale.selectOption("day");
      await act(() => apply.click(), false);
      await form.getByRole("alert").waitFor();
      assert.equal((await call("scene_get", { zoom: 1 })).history.undo.length, 0);
      await form.getByLabel(l.axisShift).check();
      const next = await act(() => apply.click());
      assert.equal(bars(next)[1].task.end, "2024-02-29");
      assert.equal(feb(next).match(/M/g).length, 29);
      assert.equal(next.history.undo.length, 1);
      assert((await call("export_svg", {})).includes(feb(next)));
      await scale.selectOption("week");
      const week = await act(() => apply.click());
      assert.equal(feb(week).match(/M/g).length, 4);
      assert.deepEqual(
        bars(week).map((i) => [i.x, i.width]),
        bars(next).map((i) => [i.x, i.width]),
      );
      const expanded = await act(() =>
        form.getByRole("combobox", { name: l.axis, exact: true }).selectOption("12"),
      );
      assert(expanded.items.find((i) => i.raw_text === "2024-12").marker_path);
      await first.fill("2023-12");
      const moved = await act(() => apply.click());
      assert.equal(bars(moved)[0].task.start, "2024-01-01");
      assert(bars(moved)[0].x > bars(next)[0].x);
      if (native) await gpu.waitFor({ timeout: 20000 });
      await p.setViewportSize({ width: 960, height: 640 });
      await apply.scrollIntoViewIfNeeded();
      assert(
        await form.evaluate(
          (el) =>
            el.scrollWidth <= el.clientWidth &&
            el.getBoundingClientRect().bottom <=
              el.closest('[role="toolbar"]').parentElement.getBoundingClientRect().bottom,
        ),
      );
      await p.keyboard.press("Escape");
      await form.waitFor({ state: "hidden" });
      assert(await trigger.evaluate((el) => document.activeElement === el));
      assert.deepEqual(errors, []);
      await p.close();
    });
    await withBridge(db, async (call) => {
      const saved = await call("doc_restore", { zoom: 1 });
      assert.equal(bars(saved)[0].task.first, "2023-12-01");
      assert.equal(bars(saved)[0].task.scale, "week");
      assert.equal(feb(saved).match(/M/g).length, 4);
    });
    console.log(native ? "GPU" : "SVG", lang, "日期范围、刻度、导出、扩展、键盘退出、重开通过");
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
