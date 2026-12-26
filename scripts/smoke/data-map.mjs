import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { pickWorksheet } from "./workbook.mjs";

const browser = await launchSmokeBrowser();
const dir = mkdtempSync(join(tmpdir(), "em-data-map-"));
try {
  for (const [idx, language] of ["zh", "zh-TW", "en"].entries()) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + language + ".json", "utf8"));
    const db = join(dir, language + ".db");
    const label = JSON.parse(readFileSync("src/lib/mapCatalog.json", "utf8")).find(
      (m) => m.id === "cn_zj",
    ).names[idx];
    const region = (scene, id = "cn_zj") => scene.items.find((i) => i.map_part.region === id);
    await withBridge(db, async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const doc = await call("doc_new", { title: "地图", zoom: 1 });
      const page = await browser.newPage({
        locale: language === "zh" ? "zh-CN" : language,
        viewport: { width: 1454, height: 902 },
      });
      page.setDefaultTimeout(8000);
      const errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      const scene = () => call("scene_get", { zoom: 1 });
      const role = (kind, name, root = page) => root.getByRole(kind, { name, exact: true });
      const button = (name, root) => role("button", name, root);
      const open = async (edit = false) => {
        await role("tab", t.tabs.insert).click();
        await button(t.ribbon.map).click();
        const name = edit ? t.maps.editData : t.maps.data;
        await button(name, role("dialog", t.maps.title)).click();
        const dialog = role("dialog", name);
        await dialog.waitFor();
        return dialog;
      };
      const ready = async (d, edit = false) => {
        const confirm = button(edit ? t.common.confirm : t.maps.insert, d);
        await confirm.and(page.locator(":enabled")).waitFor();
        const svg = d.locator('[aria-busy="false"] svg');
        await svg.waitFor();
        assert((await svg.boundingBox()).width > 240);
        return confirm;
      };
      const apply = async (d, edit = false) => {
        const ok = await ready(d, edit);
        const changed = page.waitForResponse((r) => r.url().endsWith("/arrange"));
        await ok.click();
        assert((await changed).ok());
        await d.waitFor({ state: "hidden" });
        return scene();
      };
      await page.goto(url);
      await page.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      let d = await open();
      assert.equal(await d.getByText(t.maps.emptyValue, { exact: true }).count(), 1);
      assert.equal(await d.locator("input[inputmode=decimal]").count(), 34);
      assert(await button(t.maps.insert, d).isDisabled());
      const field = () => role("textbox", label, d);
      await field().fill("1");
      await ready(d);
      await page.keyboard.press("Escape");
      await d.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).history, doc.history);
      d = await open();
      const input = d.locator("input[type=file]");
      const csv = (body) =>
        input.setInputFiles({ name: "data.csv", mimeType: "text/csv", buffer: Buffer.from(body) });
      await csv("地区,数值\n浙江,0\n广东,\nSichuan,20\nCN-BJ,-5");
      await ready(d);
      assert.equal(await field().inputValue(), "0");
      await csv("浙江,1\nCN-ZJ,2");
      await d.getByRole("alert").waitFor();
      assert.equal(await field().inputValue(), "0");
      const download = page.waitForEvent("download");
      await d.getByRole("button", { name: /XLSX/ }).click();
      const path = join(dir, language + ".xlsx");
      await (await download).saveAs(path);
      await button(t.maps.clear, d).click();
      assert.equal(await field().inputValue(), "");
      if (idx === 0) await pickWorksheet(d, input, path);
      else await input.setInputFiles(path);
      await ready(d);
      assert.equal(await field().inputValue(), "0");
      for (const name of [t.maps.labels, t.maps.green, t.maps.stepped])
        await role("checkbox", name, d).check();
      const control = (kind, name) => role(kind, t.maps[name], d);
      await control("checkbox", "fixed").check();
      await control("spinbutton", "low").fill("10");
      await control("spinbutton", "high").fill("5");
      assert(await button(t.maps.insert, d).isDisabled());
      await d.getByText(t.maps.badRange, { exact: true }).waitFor();
      await control("spinbutton", "low").fill("-2");
      await control("spinbutton", "high").fill("18");
      await control("checkbox", "vertical").check();
      await control("combobox", "legend").selectOption("topRight");
      await control("combobox", "size").selectOption("75");
      await d.getByLabel(t.maps.stroke, { exact: true }).fill("#a12345");
      await d.getByLabel(t.maps.blank, { exact: true }).fill("#171f21");
      for (const width of [1454, 1100]) {
        await page.setViewportSize({ width, height: width === 1454 ? 902 : 700 });
        await ready(d);
        assert(await d.evaluate((el) => el.scrollWidth <= el.clientWidth + 1));
      }
      if (process.env.EM_MAP_CHECK)
        await d.screenshot({ path: join(process.env.EM_MAP_CHECK, language + ".png") });
      assert.equal((await scene()).items.length, 0);
      const first = await apply(d);
      assert.equal(first.items.length, 39);
      assert.deepEqual(region(first).map_part.display, {
        range: [-2, 18],
        top: true,
        right: true,
        vertical: true,
        size: 75,
        stroke: "#a12345",
        empty: "#171f21",
      });
      assert.equal(region(first, "cn_gd").fill, "#171f21");
      assert.equal(region(first, "cn_bj").fill, region(first, "legend0").fill);
      assert.equal(region(first, "cn_sc").fill, region(first, "legend4").fill);
      assert.equal(region(first, "cn_sc").map_part.value, 20);
      assert.equal(region(first, "legend0").x, region(first, "legend4").x);
      assert(region(first, "legend4").y > region(first, "legend0").y);
      assert.equal(first.selection.ids.length, 39);
      assert.equal(first.history.undo.length, 1);
      assert.equal(region(first, "cn_gs").raw_text, ["甘肃", "甘肅", "Gansu"][idx]);
      assert.equal(region(first).map_part.value, 0);
      assert.equal(region(first, "cn_gd").map_part.value, null);
      assert.notEqual(region(first).fill, region(first, "cn_gd").fill);
      assert(
        first.items.every(
          (i) =>
            i.group_id === first.items[0].group_id &&
            i.map_part.green &&
            i.map_part.steps &&
            i.map_part.labels,
        ),
      );
      const svg = (await call("export_svg", {})).toString();
      assert(svg.includes(region(first).fill));
      await page.setViewportSize({ width: 1454, height: 902 });
      // 原图已覆盖右上、纵排、75%。其余每种组合都落图，再撤销至同一份基准。
      for (const vertical of [false, true]) {
        for (const corner of ["topLeft", "topRight", "bottomLeft", "bottomRight"]) {
          for (const size of [75, 90, 100]) {
            if (vertical && corner === "topRight" && size === 75) continue;
            d = await open(true);
            await control("checkbox", "vertical").setChecked(vertical);
            await control("combobox", "legend").selectOption(corner);
            await control("combobox", "size").selectOption(String(size));
            const changed = await apply(d, true);
            const start = region(changed, "legend0");
            const end = region(changed, "legend4");
            const top = corner.startsWith("top"), right = corner.endsWith("Right");
            assert.deepEqual(start.map_part.display, {
              ...region(first).map_part.display, vertical, top, right, size,
            });
            const initial = region(first, "legend0");
            assert(Math.abs(start.width / initial.width - size / 75) < 0.001);
            assert(Math.abs(start.height / initial.height - size / 75) < 0.001);
            assert(Math.abs(end.x - start.x - (vertical ? 0 : start.width * 4)) < 0.001);
            assert(Math.abs(end.y - start.y - (vertical ? start.height * 4 : 0)) < 0.001);
            assert.deepEqual(region(changed).map_part.value, 0);
            assert.equal(changed.history.undo.length, 2);
            const reverted = page.waitForResponse((r) => r.url().endsWith("/undo"));
            await button(t.qat.undo).click();
            assert((await reverted).ok());
            assert.deepEqual((await scene()).items, first.items);
          }
        }
      }
      console.log(language, "图例四角、横竖、三档大小共 24 种组合通过");
      d = await open(true);
      assert.equal(await field().inputValue(), "0");
      assert.equal(await control("spinbutton", "low").inputValue(), "-2");
      assert.equal(await control("combobox", "legend").inputValue(), "topRight");
      assert(await control("checkbox", "vertical").isChecked());
      await control("checkbox", "vertical").uncheck();
      await control("combobox", "legend").selectOption("bottomLeft");
      await control("combobox", "size").selectOption("90");
      await field().fill("NaN");
      assert(await button(t.common.confirm, d).isDisabled());
      await field().fill("12");
      const second = await apply(d, true);
      assert.equal(second.history.undo.length, 2);
      assert.equal(region(second, "legend0").y, region(second, "legend4").y);
      assert(region(second, "legend4").x > region(second, "legend0").x);
      const geometry = (s) =>
        s.items
          .filter((i) => i.map_part.region.startsWith("cn_"))
          .map(({ id, x, y, width, height }) => [id, x, y, width, height]);
      assert.deepEqual(geometry(first), geometry(second));
      assert.equal(region(second).map_part.value, 12);
      assert.deepEqual(
        first.items.map((i) => i.id),
        second.items.map((i) => i.id),
      );
      for (const [name, expected] of [
        ["undo", 0],
        ["redo", 12],
      ]) {
        const done = page.waitForResponse((r) => r.url().endsWith("/" + name));
        await button(t.qat[name]).click();
        assert((await done).ok());
        assert.equal(region(await scene()).map_part.value, expected);
      }
      // 先取消，再分离一个有数值的地区。其余地图须保持整组可回编。
      const pickGroup = async (state) => {
        const target = region(state, "legend2");
        const point = await page.locator('[data-canvas="page"]').evaluate((el, s) => {
          const m = el.getScreenCTM();
          return { x: m.e + (s.x + s.width / 2) * m.a, y: m.f + (s.y + s.height / 2) * m.d };
        }, target);
        await page.locator("[data-canvas-viewport]").focus();
        const cleared = page.waitForResponse((r) => r.url().endsWith("/selection_set"));
        await page.keyboard.press("Escape");
        await cleared;
        const picked = page.waitForResponse((r) => r.url().endsWith("/selection_pick"));
        await page.mouse.click(point.x, point.y);
        await picked;
      };
      await pickGroup(await scene());
      d = await open(true);
      await control("combobox", "split").selectOption("cn_sc");
      await ready(d, true);
      assert.equal(await d.locator("input[inputmode=decimal]").count(), 33);
      await page.keyboard.press("Escape");
      await d.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).items, second.items);
      d = await open(true);
      await control("combobox", "split").selectOption("cn_sc");
      const split = await apply(d, true);
      const single = region(split, "cn_sc");
      assert.equal(single.group_id, null);
      assert.deepEqual(split.selection.ids, [single.id]);
      assert.equal(split.history.undo.length, 3);
      assert.deepEqual(single, { ...region(second, "cn_sc"), group_id: null });
      assert.deepEqual(region(split, "legend0").map_part.detached, ["cn_sc"]);
      for (const [name, expected] of [
        ["undo", second.items],
        ["redo", split.items],
      ]) {
        const done = page.waitForResponse((r) => r.url().endsWith("/" + name));
        await button(t.qat[name]).click();
        await done;
        assert.deepEqual((await scene()).items, expected);
      }
      await pickGroup(split);
      assert.equal((await scene()).selection.ids.length, 38);
      d = await open(true);
      assert.equal(await d.locator("input[inputmode=decimal]").count(), 33);
      await d
        .locator("input[type=file]")
        .setInputFiles({
          name: "region.csv",
          mimeType: "text/csv",
          buffer: Buffer.from("CN-SC,30"),
        });
      await d.getByRole("alert").waitFor();
      assert.equal(await field().inputValue(), "12");
      await control("checkbox", "green").uncheck();
      const third = await apply(d, true);
      assert.deepEqual(region(third, "cn_sc"), single);
      assert.equal(region(third).map_part.green, false);
      assert.equal(third.history.undo.length, 4);
      assert.deepEqual(errors, []);
      await page.close();
    }, undefined, 180000);
    await withBridge(db, async (call) => {
      const restored = await call("doc_restore", { zoom: 1 });
      assert.equal(region(restored).map_part.value, 12);
      assert.equal(restored.items.length, 39);
      assert.equal(region(restored, "cn_sc").group_id, null);
      assert.equal(region(restored, "cn_sc").map_part.value, 20);
      assert.deepEqual(region(restored, "legend0").map_part.detached, ["cn_sc"]);
      assert.deepEqual(region(restored).map_part.display, {
        range: [-2, 18],
        top: false,
        right: false,
        vertical: false,
        size: 90,
        stroke: "#a12345",
        empty: "#171f21",
      });
    });
    console.log(
      language,
      "地区分离与回编、范围、图例、轮廓色、地图预览、表格往返、取消、彩色图例、SVG、编辑与撤销重做、重启通过",
    );
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
