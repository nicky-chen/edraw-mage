import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";
import { pickWorksheet } from "./workbook.mjs";

const root = mkdtempSync(join(tmpdir(), "schedule-test-"));
const browser = await launchSmokeBrowser();
const bars = (scene) =>
  scene.items.filter((i) => i.task).sort((a, b) => a.task.timing.row - b.task.timing.row);
try {
  for (const language of ["zh", "zh-TW", "en"]) {
    const db = join(root, language + ".db");
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    const l = t.task;
    let expected;
    await withBridge(db, async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const scene = () => call("scene_get", { zoom: 1 });
      const original = await call("doc_new_from_template", {
        template: "chart_gantt",
        title: "Tasks",
        zoom: 1,
      });
      const p = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: 1454, height: 902 },
      });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(7000);
      await p.goto(url);
      await p.locator('[data-doc-id="' + original.doc.id + '"]').click();
      const paper = p.locator('[data-canvas="page"]');
      await paper.waitFor();
      if (process.env.EM_NATIVE === "1")
        await p
          .locator('canvas[data-native-canvas="gpu"][data-current="true"]')
          .waitFor({ timeout: 20000 });
      const target = bars(original)[0];
      const select = async (item) => {
        const point = await paper.evaluate((el, it) => {
          const pt = new DOMPoint(it.x + it.width / 2, it.y + it.height / 2).matrixTransform(
            el.getScreenCTM(),
          );
          return [pt.x, pt.y];
        }, item);
        await p.mouse.click(...point);
      };
      await select(target);
      const role = (type, name, parent = p) => parent.getByRole(type, { name, exact: true });
      const dialog = role("dialog", l.plan);
      const btn = (name) => role("button", name, dialog);
      const input = dialog.locator('input[type="file"]');
      const act = async (command, fn, ok = true) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + command)),
          fn(),
        ]);
        assert.equal(r.ok(), ok, await r.text());
        return r.json();
      };
      // 焦点在原生下拉框时，删除和格式键不能修改画布上的任务。
      const priority = role("combobox", l.priority);
      await priority.focus();
      const beforeKeys = await scene();
      const writes = [];
      const track = (r) => {
        if (/\/ipc\/(element_delete|arrange|text_style_set)$/.test(r.url()))
          writes.push(r.url().split("/").at(-1));
      };
      p.on("request", track);
      await p.keyboard.press("Delete");
      await p.keyboard.press("Control+b");
      await p.evaluate(
        () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
      );
      p.off("request", track);
      assert.deepEqual(writes, []);
      const afterKeys = await scene();
      assert.deepEqual(afterKeys.items, beforeKeys.items);
      assert.deepEqual(afterKeys.history, beforeKeys.history);
      assert.deepEqual(afterKeys.selection.ids, beforeKeys.selection.ids);
      const save = async (ext) => {
        await role("combobox", l.exportFormat, dialog).selectOption(ext);
        const [dl] = await Promise.all([p.waitForEvent("download"), btn(l.exportPlan).click()]);
        assert(dl.suggestedFilename().endsWith("." + ext));
        const path = join(root, language + "." + ext);
        await dl.saveAs(path);
        return path;
      };
      const upload = (data) =>
        input.setInputFiles({
          name: "tasks.tsv",
          mimeType: "text/tab-separated-values",
          buffer: Buffer.from(data),
        });
      await role("button", l.plan).click();
      await dialog.waitFor();
      await p.setViewportSize({ width: 1100, height: 720 });
      assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
      const ts = target.task.start,
        te = target.task.end;
      const head = [
        "taskId",
        "name",
        "start",
        "end",
        "parent",
        "previous",
        "weekdays",
        "holidays",
        "progress",
        "priority",
        "milestone",
      ].join("\t");
      const sheet = (parent = "", date = ts) =>
        [
          head,
          ["B", "Phase B", date, te, "A", "A", "1", ts, "64%", "6", "1"].join("\t"),
          ["A", "Phase A", ts, te, parent, "", "0", "", "17", "1", "0"].join("\t"),
        ].join("\n");
      await upload(head);
      await dialog.getByRole("alert").waitFor();
      assert(await btn(t.common.confirm).isDisabled());
      for (const invalid of [sheet("B"), sheet("", "1900-01-01")]) {
        await upload(invalid);
        await btn(l.discardImport).waitFor();
        await act("arrange", () => btn(t.common.confirm).click(), false);
        await dialog.getByRole("alert").waitFor();
        await btn(l.discardImport).click();
        assert.equal((await scene()).history.undo.length, 0);
      }
      await upload(sheet());
      await btn(l.discardImport).waitFor();
      assert.deepEqual(bars(await scene()), bars(original));
      const updated = await act("arrange", () => btn(t.common.confirm).click());
      assert.equal(updated.history.undo.length, 1);
      const [child, parent] = bars(updated);
      assert.equal(child.id, target.id);
      assert.equal(child.task.name, "Phase B");
      assert.equal(child.task.progress, 64);
      assert.equal(child.task.priority, 6);
      assert.equal(child.task.milestone, true);
      assert.deepEqual(child.task.timing.plan, {
        parent: parent.id,
        predecessors: [parent.id],
        weekdays: true,
        holidays: [ts],
      });
      await dialog.waitFor({ state: "hidden" });
      const restored = await act("undo", () => p.keyboard.press("Control+z"));
      assert.deepEqual(bars(restored), bars(original));
      await act("redo", () => p.keyboard.press("Control+Shift+z"));
      await act("selection_set", () => p.keyboard.press("Escape"));
      await select(child);
      await role("button", l.plan).click();
      const csv = await save("csv");
      const xlsx = await save("xlsx");
      const json = JSON.parse(readFileSync(await save("json"), "utf8"));
      assert.equal(json.tasks[0].plan.parent, json.tasks[1].id);
      assert(readFileSync(csv, "utf8").includes(l.taskId));
      await input.setInputFiles(csv);
      await btn(l.discardImport).waitFor();
      assert.deepEqual(await dialog.locator("tbody tr").first().locator("td").allTextContents(), [
        "1",
        "Phase B",
        ts,
        te,
        "64%",
        "2",
        "2",
      ]);
      await btn(l.discardImport).click();
      if (language === "zh") await pickWorksheet(dialog, input, xlsx);
      else await input.setInputFiles(xlsx);
      await btn(l.discardImport).waitFor();
      assert.deepEqual(await dialog.locator("tbody tr").first().locator("td").allTextContents(), [
        "1",
        "Phase B",
        ts,
        te,
        "64%",
        "2",
        "2",
      ]);
      await btn(t.common.cancel).click();
      assert.equal((await scene()).history.undo.length, 1);
      const undone = await act("undo", () => p.keyboard.press("Control+z"));
      assert.deepEqual(bars(undone), bars(original));
      await act("selection_set", () => p.keyboard.press("Escape"));
      await select(target);
      await role("button", l.plan).click();
      await input.setInputFiles(xlsx);
      await btn(l.discardImport).waitFor();
      const again = await act("arrange", () => btn(t.common.confirm).click());
      expected = bars(updated);
      assert.deepEqual(bars(again), expected);
      assert.equal(again.history.undo.length, 1);
      await dialog.waitFor({ state: "hidden" });
      const trigger = role("button", l.rows);
      const rows = role("group", l.rows);
      const rowAction = async (name) => {
        await trigger.click();
        const next = await act("arrange", () => role("button", name, rows).click());
        await rows.waitFor({ state: "hidden" });
        return next;
      };
      await trigger.click();
      await rows.waitFor();
      assert(await rows.evaluate((el) => el.scrollWidth <= el.clientWidth));
      await p.keyboard.press("Escape");
      assert(await trigger.evaluate((el) => document.activeElement === el));
      const unlinked = await rowAction(l.unlink);
      assert.deepEqual(bars(unlinked)[0].task.timing.plan.predecessors, []);
      const high = await act("arrange", () => role("combobox", l.priority).selectOption("7"));
      assert.equal(bars(high)[0].task.priority, 7);
      const added = await rowAction(l.insertChild);
      const sub = bars(added)[1];
      assert.deepEqual(added.selection.ids, [sub.id]);
      assert.equal(sub.task.name, l.newRow);
      assert.equal(sub.task.timing.plan.parent, child.id);
      assert.equal(sub.task.progress, 0);
      assert.equal(sub.task.milestone, false);
      assert.deepEqual(sub.task.timing.plan.holidays, [ts]);
      assert.equal(bars(added)[2].id, parent.id);
      assert.equal(bars(added).length, expected.length + 1);
      const promoted = await rowAction(l.promote);
      assert.equal(bars(promoted)[1].task.timing.plan.parent, parent.id);
      const demoted = await rowAction(l.demote);
      assert.equal(bars(demoted)[1].task.timing.plan.parent, child.id);
      const above = await rowAction(l.insertAbove);
      assert.equal(bars(above)[2].id, sub.id);
      assert.equal(bars(above)[1].task.timing.plan.parent, child.id);
      const below = await rowAction(l.insertBelow);
      assert.equal(bars(below)[3].id, sub.id);
      assert.equal(bars(below)[2].task.timing.plan.parent, child.id);
      const removed = await rowAction(l.deleteRow);
      assert.equal(removed.selection?.ids.length ?? 0, 0);
      assert.equal(removed.history.undo.length, 9);
      assert.deepEqual(bars(removed), bars(above));
      const recovered = await act("undo", () => p.keyboard.press("Control+z"));
      assert.deepEqual(bars(recovered), bars(below));
      const final = await act("redo", () => p.keyboard.press("Control+Shift+z"));
      assert.deepEqual(bars(final), bars(removed));
      expected = bars(final);
      assert.deepEqual(errors, []);
      await p.close();
    });
    await withBridge(db, async (call) => {
      const reopened = await call("doc_restore", { zoom: 1 });
      assert.deepEqual(bars(reopened), expected);
    });
    console.log(
      language,
      "排期表格三格式导出、编号换序、空表、循环、越界、预览、取消、撤销重做、XLSX 重导、增删行、升降级、解关联、八级优先级与重启通过",
    );
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
