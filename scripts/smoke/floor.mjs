import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-floor-"));
const browser = await launchSmokeBrowser();
try {
  for (const language of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    const f = t.floorPlan,
      db = join(dir, language + ".db");
    await withBridge(db, async (call, url) => {
      if (language !== "en") await useSvgFixture(call);
      const before = await call("doc_new", { zoom: 1, title: "房间" });
      const page = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: 1100, height: 700 },
      });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const scene = () => call("scene_get", { zoom: 1 });
      const role = (kind, name, root = page) => root.getByRole(kind, { name, exact: true });
      const press = (name, root) => role("button", name, root).click();
      const open = async (edit = false) => {
        if (edit) await press(f.edit);
        else {
          await role("tab", t.tabs.insert).click();
          await press(t.ribbon.moreOptionsNamed.replace("{{name}}", t.ribbon.map));
          await role("menuitem", f.insert).click();
        }
        const dialog = role("dialog", edit ? f.edit : f.insert);
        await dialog.waitFor();
        return dialog;
      };
      const ready = async (d, edit = false) => {
        const ok = role("button", edit ? t.common.confirm : t.maps.insert, d);
        await ok.and(page.locator(":enabled")).waitFor();
        await d.locator('[aria-busy="false"] svg').waitFor();
        assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
        return ok;
      };
      const apply = async (d, edit = false) => {
        const ok = await ready(d, edit);
        const done = page.waitForResponse((r) => r.url().endsWith("/arrange"));
        await ok.click();
        assert((await done).ok());
        await d.waitFor({ state: "hidden" });
        return scene();
      };
      await page.goto(url);
      await page.locator('[data-doc-id="' + before.doc.id + '"]').click();
      let d = await open();
      await ready(d);
      assert((await d.locator("output").innerText()).includes("20.16"));
      if (process.env.EM_MAP_CHECK)
        await d.screenshot({ path: join(process.env.EM_MAP_CHECK, "floor-" + language + ".png") });
      await role("spinbutton", f.door, d).fill("9999");
      await d.getByRole("alert").waitFor();
      assert(await role("button", t.maps.insert, d).isDisabled());
      await page.keyboard.press("Escape");
      await d.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).history, before.history);
      d = await open();
      const first = await apply(d);
      assert.equal(first.items.length, 1);
      assert.equal(first.history.undo.length, 1);
      const s = first.items[0];
      assert.equal(s.floor.width, 6000);
      assert(s.text.some((l) => l.content.includes("20.16")));
      assert(s.detail_path.includes("C"));
      assert((await call("export_svg", {})).toString().includes("20.16"));
      await page.setViewportSize({ width: 1454, height: 902 });
      d = await open(true);
      await role("combobox", f.doorSide, d).selectOption("left");
      await role("combobox", f.windowSide, d).selectOption("left");
      await role("spinbutton", f.doorOffset, d).fill("50");
      await d.getByRole("alert").waitFor();
      assert(await role("button", t.common.confirm, d).isDisabled());
      await role("spinbutton", f.doorOffset, d).fill("10");
      await role("spinbutton", f.windowOffset, d).fill("100");
      await ready(d, true);
      await role("spinbutton", f.width, d).fill("7000");
      await role("spinbutton", f.window, d).fill("0");
      await role("checkbox", f.right, d).check();
      await role("combobox", f.marks, d).selectOption("inner");
      await role("combobox", f.unit, d).selectOption("cm");
      const second = await apply(d, true);
      assert.equal(second.items[0].id, s.id);
      assert.equal(second.items[0].floor.window, 0);
      assert.equal(second.history.undo.length, 2);
      assert(second.items[0].text.some((l) => l.content.includes("23.76")));
      assert(second.items[0].text.some((l) => l.content.includes("660.00")));
      assert.notEqual(second.items[0].detail_path, s.detail_path);
      for (const [name, width] of [
        ["undo", 6000],
        ["redo", 7000],
      ]) {
        const done = page.waitForResponse((r) => r.url().endsWith("/" + name));
        await press(t.qat[name]);
        assert((await done).ok());
        assert.equal((await scene()).items[0].floor.width, width);
      }
      assert.equal(second.items[0].floor.door_side, "left");
      assert.equal(second.items[0].floor.door_offset, 10);
      await page.keyboard.press("Escape");
      await role("button", f.edit).waitFor({ state: "hidden" });
      d = await open();
      await role("checkbox", f.wall, d).check();
      await role("spinbutton", f.length, d).fill("4500");
      const withWall = await apply(d);
      assert.equal(withWall.items.length, 2);
      assert(withWall.items[1].floor.wall_only);
      await press(f.editWall);
      d = role("dialog", f.editWall);
      await role("spinbutton", f.thickness, d).fill("250");
      await role("checkbox", f.applyAll, d).check();
      await ready(d, true);
      assert((await d.locator("output").innerText()).includes("4.50"));
      const batch = await apply(d, true);
      assert.equal(batch.history.undo.length, 4);
      assert(batch.items.every((i) => i.floor.thickness === 250));
      assert.equal(batch.items[1].floor.height, 250);
      assert(batch.items[0].text.some((l) => l.content.includes("22.75")));
      const done = page.waitForResponse((r) => r.url().endsWith("/undo"));
      await press(t.qat.undo);
      assert((await done).ok());
      assert((await scene()).items.every((i) => i.floor.thickness === 200));
      assert.deepEqual(errors, []);
      await page.close();
    });
    await withBridge(db, async (call) => {
      const restored = await call("doc_restore", { zoom: 1 });
      assert.equal(restored.items.length, 2);
      assert.equal(restored.items[1].floor.width, 4500);
      assert.equal(restored.items[0].floor.width, 7000);
      assert(restored.items[0].text.some((l) => l.content.includes("23.76")));
    });
    console.log(
      language,
      "单墙、统一墙厚、同墙开口、房间预览、无效门宽、取消、净面积、SVG、尺寸单位、修改和撤销重做、重启通过",
    );
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
