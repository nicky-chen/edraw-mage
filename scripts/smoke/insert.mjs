import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-insert-"));
const db = join(dir, "sheet.db");
try {
  await withBridge(db, async (call, url) => {
    const browser = await chromium.launch({
      channel: process.env.EM_BROWSER ?? "chrome",
      headless: true,
    });
    try {
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(4000);
      p.on("pageerror", (e) => {
        throw e;
      });
      const control = (role, name) => p.getByRole(role, { name, exact: true });
      const click = (role, name) => control(role, name).click();
      const press = (name) => click("button", name);
      const scene = () => call("scene_get", { zoom: 1 });
      const snap = async (name) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
      };
      await p.goto(url);
      await press("新建");

      await p.locator('[data-canvas="page"]').first().waitFor();
      await click("tab", "插入");
      await snap("insert1454");
      const fieldText = p.locator("[data-canvas=page] [data-decoration=title] text");
      const sub = async (name) => {
        await control("menuitem", name).hover();
        const group = control("group", name);
        await group.waitFor();
        return group.getByRole("menuitemradio");
      };
      await press("页码");
      assert(await control("menuitem", "页码位置").isDisabled());
      assert(await control("menuitem", "删除页码").isDisabled());
      const nums = await sub("页码样式");
      assert.deepEqual(await nums.allTextContents(), ["无", "1", "1/1", "页 1", "~1~"]);
      await snap("number82");
      await nums.nth(2).click();
      await fieldText.filter({ hasText: "1/1" }).waitFor();
      await press("空白页");
      await fieldText.filter({ hasText: "2/2" }).waitFor();
      await press("页码");
      const aligns = await sub("页码位置");
      assert.equal(await aligns.count(), 3);
      await aligns.last().click();
      await press("日期");
      assert(await control("menuitem", "样式").isDisabled());
      const types = await sub("类型");
      assert.equal(await types.count(), 4);
      await types.nth(1).click();
      await fieldText.nth(1).waitFor();
      await press("日期");
      const formats = await sub("样式");
      assert.equal(await formats.count(), 18);
      await snap("date82");
      await formats.nth(14).click();
      await fieldText.filter({ hasText: "星期" }).waitFor();
      await press("日期");
      const positions = await sub("位置");
      assert.equal(await positions.count(), 6);
      await positions.last().click();
      await press("日期");
      await control("menuitem", "位置").focus();
      await p.keyboard.press("ArrowRight");
      await control("menuitemradio", "右下").and(p.locator(":focus")).waitFor();
      await p.keyboard.press("Escape");
      await control("group", "位置").waitFor({ state: "hidden" });
      await control("menu", "日期").waitFor();
      await p.keyboard.press("Escape");
      await control("menu", "日期").waitFor({ state: "hidden" });
      const pages = await call("pages_render");
      assert.equal(pages[0].decorations[0].lines[0].content, "1/2");
      const [num, date] = pages[1].decorations[0].lines;
      assert(date.y < num.y && Math.abs(num.x + num.width - date.x - date.width) < 0.01);
      assert((await call("export_svg", { page: 0 })).toString().includes("1/2"));
      await snap("fields82");
      await press("日期");
      await click("menuitem", "删除日期");
      await fieldText.nth(1).waitFor({ state: "hidden" });
      await press("页码");
      await click("menuitem", "删除页码");
      await fieldText.first().waitFor({ state: "hidden" });
      await press("撤销");
      await fieldText.filter({ hasText: "2/2" }).waitFor();
      await press("撤销");
      await fieldText.filter({ hasText: "星期" }).waitFor();
      const title = (await scene()).doc.title;
      await p.reload();
      await click("tab", title);
      await fieldText.filter({ hasText: "星期" }).waitFor();
      await click("tab", "插入");
      assert.equal((await scene()).page.fields.position, "bottom_right");
      console.log("动态页码、18 项日期格式、位置避让、层级键盘、重启回读、预览及导出通过");
      await press("空白页更多选项");
      await click("menuitem", "空白页");
      await fieldText.filter({ hasText: "3/3" }).waitFor();
      await p.reload();
      await click("tab", title);
      await fieldText.filter({ hasText: "3/3" }).waitFor();
      await click("tab", "插入");
      const beforeInsert = (await scene()).history.undo.length;
      const undo = async () => {
        await press("撤销");
        await p
          .getByRole("button", { name: "重做", exact: true })
          .and(p.locator(":enabled"))
          .waitFor();
      };
      await press("空白页更多选项");
      await snap("page81");
      assert.equal((await scene()).pages.length, 3);
      assert(await control("menuitem", "复制本页").isEnabled());
      await click("menuitem", "空白页");
      await undo();
      await press("图片更多选项");
      await click("menuitem", "图片库");
      await p.locator("[data-pane=image]").waitFor();
      await press("图表更多选项");
      await snap("charts81");
      await click("menuitem", "Apache ECharts图表");
      await control("img", "图表预览").waitFor();
      await control("textbox", "图表数据").fill("-2 5");
      assert(await control("button", "插入 SVG 图片").isDisabled());
      await control("textbox", "图表数据").fill("5 10 20");
      await press("环形图");
      await press("插入 SVG 图片");
      await control("button", "撤销").and(p.locator(":enabled")).waitFor();
      assert.equal((await scene()).items[0].kind, "image");
      await undo();
      await press("图表更多选项");
      await click("menuitem", "图示图表");
      await press("年度预算占比饼图");
      await control("button", "撤销").and(p.locator(":enabled")).waitFor();
      assert((await scene()).items.length > 0);
      await undo();
      const dialog = control("dialog", "插入时间线");
      const options = dialog.getByRole("radio");
      await press("时间线");
      await options.first().waitFor();
      assert.equal(await options.count(), 11);
      assert(await options.first().isChecked());
      assert(await dialog.getByRole("checkbox").isChecked());
      const rect = await dialog.boundingBox();
      assert.deepEqual([rect.width, rect.height], [560, 480]);
      const card = await options.first().locator("..").boundingBox();
      assert.deepEqual([card.width, card.height], [248, 140]);
      await snap("timeline81");
      await options.last().click();
      await snap("timelineV81");
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await scene()).items.length, 0);
      await press("时间线");
      await options.first().waitFor();
      await dialog.getByRole("checkbox").uncheck();
      await options.nth(1).dblclick();
      await dialog.waitFor({ state: "hidden" });
      await control("button", "撤销").and(p.locator(":enabled")).waitFor();
      await p.locator("[data-pane=chart]").waitFor();
      assert.equal((await scene()).history.undo.length, beforeInsert + 1);
      await undo();
      await press("时间线");
      await options.first().waitFor();
      await p.keyboard.press("Enter");
      const pane = p.locator("[data-pane=template]");
      await pane.getByRole("button", { name: "箭头时间线" }).waitFor();
      assert.equal(await pane.getByRole("button").count(), 11);
      const placed = await scene();
      assert(placed.items.length > 10);
      await snap("timelinePlaced81");
      await press("空白页更多选项");
      await click("menuitem", "复制本页");
      await control("button", "重做").and(p.locator(":disabled")).waitFor();
      const copy = await scene();
      assert.equal(copy.pages.length, 4);
      assert.equal(copy.items.length, placed.items.length);
      await undo();
      await p.setViewportSize({ width: 1100, height: 740 });
      await snap("insert1100");
      await pane.getByRole("combobox").selectOption("");
      await press("时间线");
      await options.last().focus();
      await p.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      await pane
        .getByRole("combobox")
        .and(p.locator(":has(option[value=timeline]:checked)"))
        .waitFor();
      assert.equal((await scene()).history.undo.length, beforeInsert + 2);
      console.log(
        "插入分体菜单、复制本页、图表、11 种时间线、取消、快捷键、图库定位及一步撤销通过",
      );
    } finally {
      await browser.close();
    }
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", { zoom: 1 });
    assert.equal(restored.page.fields.position, "bottom_right");
    assert.equal(restored.page.fields.format, 14);
    assert.equal(restored.pages[0].decorations[0].lines[0].content, "1/3");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
