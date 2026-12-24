import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-rulers-"));
const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const native of [false, true]) {
    const db = join(root, String(native) + ".db");
    let saved;
    await withBridge(db, async (call, url) => {
      if (!native) await useSvgFixture(call);
      const doc = await call("doc_new", { title: "标尺回归" });
      const { width, height } = doc.page;
      await call("element_insert", {
        shape: "rectangle",
        x: width / 2 - 120,
        y: height / 2 - 25,
        width: 80,
        height: 50,
        exact: true,
        zoom: 1,
      });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(4500);
      p.on("pageerror", (e) => {
        throw e;
      });
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      const sheet = p.locator('[data-canvas="page"]');
      await sheet.waitFor();
      if (native)
        await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      const scene = () => call("scene_get", { zoom: 1 });
      const command = async (name, act) => {
        const result = p.waitForResponse((r) => r.url().endsWith("/ipc/" + name));
        await act();
        const r = await result;
        assert(r.ok(), await r.text());
        await p.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
        );
        return scene();
      };
      const bar = async (axis) =>
        p
          .locator('[data-canvas="ruler-' + axis + '"] svg')
          .first()
          .boundingBox();
      const top = await bar("h"),
        left = await bar("v"),
        paper = await sheet.boundingBox();
      const scale = paper.width / width;
      const x = paper.x + paper.width / 2,
        y = paper.y + paper.height / 2;
      const drag = async (from, to, cancel = false) => {
        await p.mouse.move(...from);
        await p.mouse.down();
        await p.mouse.move(...to, { steps: 6 });
        if (cancel) await p.keyboard.press("Escape");
        await p.mouse.up();
      };
      const guide = p.locator("[data-ruler-guide]");
      const h = [x, top.y + 7],
        v = [left.x + 7, y];
      await drag(h, [x, y + 90], true);
      assert.equal((await scene()).page.ruler_guides, undefined);
      await command("page", () => drag(h, [x, y + 90]));
      const two = await command("page", () => drag(v, [x, y]));
      assert.deepEqual(
        two.page.ruler_guides.map((g) => g.axis),
        ["y", "x"],
      );
      const moved = await command("page", () => drag([x, y - 80], [x + 32, y - 60]));
      const at = moved.page.ruler_guides[1].at;
      assert(Math.abs(at - width / 2 - 32 / scale) < 1);
      await guide.nth(1).focus();
      const nudge = await command("page", () => p.keyboard.press("ArrowRight"));
      assert.equal(nudge.page.ruler_guides[1].at, at + 1);
      const remove = await command("page", () => p.keyboard.press("Delete"));
      assert.equal(remove.page.ruler_guides.length, 1);
      const undo = () => command("undo", () => p.keyboard.press(mod + "+z"));
      await undo();
      const back = await command("page", () => drag([x + 32 + scale, y - 80], v));
      assert.equal(back.page.ruler_guides.length, 1);
      await undo();
      const target = at + 1;
      const destination = paper.x + target * scale + 3;
      const move = () => command("gesture_end", () => drag([x - 80 * scale, y], [destination, y]));
      const movedShape = await move();
      assert(
        Math.abs(movedShape.items[0].x + 40 - target) < 0.01,
        JSON.stringify([target, movedShape.items[0].x]),
      );
      // 穿过图形的参考线不抢走图形的指针。
      const crossing = await command("gesture_end", () =>
        drag([destination - 3, y], [destination + 52, y]),
      );
      assert(crossing.items[0].x > movedShape.items[0].x + 10);
      await undo();
      await undo();
      await p.getByRole("tab", { name: "视图", exact: true }).click();
      const toggle = p.getByRole("checkbox", { name: "参考线", exact: true });
      await toggle.click();
      await guide.first().waitFor({ state: "detached" });
      const hidden = await move();
      assert(Math.abs(hidden.items[0].x + 40 - target) > 1);
      await undo();
      await toggle.click();
      await guide.first().waitFor({ state: "attached" });
      const dialog = p.getByRole("dialog", { name: "管理参考线" });
      const open = async () => {
        await p.getByRole("button", { name: "标尺单位" }).click();
        await p.getByRole("menuitem", { name: "管理参考线" }).click();
        await dialog.waitFor();
      };
      const position = dialog.getByRole("spinbutton", { name: "位置" });
      const confirm = dialog.getByRole("button", { name: "确定" });
      await open();
      await position.fill("25.4");
      const precise = await command("page", () => confirm.click());
      assert.equal(precise.page.ruler_guides.length, 3);
      assert(Math.abs(precise.page.ruler_guides[2].at - 72) < 0.0001);
      await open();
      await position.fill("25.4");
      assert(await confirm.isDisabled());
      await dialog.getByRole("alert").waitFor();
      await dialog.getByRole("combobox").selectOption("2");
      await position.fill("50.8");
      const changed = await command("page", () => confirm.click());
      assert(Math.abs(changed.page.ruler_guides[2].at - 144) < 0.0001);
      await p.mouse.click(x + 80, y + 60, { button: "right" });
      await p.getByRole("menuitem", { name: "更多选择" }).click();
      await p.getByRole("button", { name: "管理参考线" }).click();
      await dialog.getByRole("combobox").selectOption("2");
      await command("page", () => dialog.getByRole("button", { name: "删除" }).click());
      saved = (await scene()).page.ruler_guides;
      assert.equal(saved.length, 2);
      await p.close();
    });
    const rows = execFileSync("sqlite3", [db, "select ruler_guides from pages;"], {
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(rows), saved);
    await withBridge(db, async (call) => {
      const restored = await call("doc_restore", { zoom: 1 });
      assert.deepEqual(restored.page.ruler_guides, saved);
    });
    console.log(
      native ? "GPU" : "SVG",
      "标尺新建、移动、取消、微调、删除、撤销、吸附、隐藏、图形拾取与重启通过",
    );
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
