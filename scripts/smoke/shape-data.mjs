import { pickWorksheet } from "./workbook.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import JSZip from "jszip";
import { useSvgFixture, withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-properties-"));
const db = join(dir, "test.db");
const browser = await launchSmokeBrowser();
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(4500);
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const snap = async (name) => {
  if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
};
const button = (name, root = p) => root.getByRole("button", { name, exact: true }).first();
const dialog = p.getByRole("dialog");
const input = (name) =>
  ["类型", "小数点位置", "格式"].includes(name)
    ? dialog.getByRole("combobox", { name, exact: true })
    : dialog.getByLabel(name, { exact: true });
const panel = p.locator("[data-shape-data]");
const set = async (action) => {
  const result = p.waitForResponse((r) => r.url().endsWith("/shape_data_set"));
  await action();
  const response = await result;
  assert.ok(response.ok(), await response.text());
  return response.json();
};
try {
  await withBridge(db, async (call, url) => {
    await call("doc_new", {});
    for (const x of [270, 450])
      await call("element_insert", {
        shape: "rectangle",
        x,
        y: 200,
        width: 110,
        height: 60,
        zoom: 1,
        exact: true,
      });
    await useSvgFixture(call);
    // 故意把首次适配缩放的旧选区留到点选返回之后，再交给编辑器。
    const paused = Promise.withResolvers();
    const release = Promise.withResolvers();
    await p.route("**/ipc/scene_get", async (route) => {
      const response = await route.fetch();
      paused.resolve();
      await release.promise;
      await route.fulfill({ response });
    }, { times: 1 });
    await p.goto(url);
    await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
    const figures = p.locator("[data-canvas=page] g[data-element-id]");
    const firstId = await figures.first().getAttribute("data-element-id");
    await paused.promise;
    const picked = p.waitForResponse((r) => r.url().endsWith("/selection_pick"));
    await figures.first().click();
    assert.deepEqual((await (await picked).json()).selection.ids, [firstId]);
    const zoomed = p.waitForResponse((r) => r.url().endsWith("/scene_get"));
    release.resolve();
    assert.notDeepEqual((await (await zoomed).json()).selection?.ids, [firstId]);
    await p.getByRole("tab", { name: "高级", exact: true }).click();
    const bounds = await p
      .locator("[data-ribbon-tab=advanced]>div")
      .evaluateAll((nodes) => nodes.map((n) => n.getBoundingClientRect().right));
    assert.deepEqual(bounds, [202, 359, process.env.EM_BROWSER === "webkit" ? 568 : 569]);
    await button("形状统计").click();
    await dialog.getByText("当前选中部分图形数量总计：1").waitFor();
    await snap("properties-count");
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await p.locator("[data-selection] [data-handle]").first().waitFor();
    await button("形状数据").click();
    assert.equal((await panel.locator("..").boundingBox()).width, 361);
    await button("形状属性", panel).click();
    assert.equal(await input("名称").inputValue(), "属性1");
    assert.equal(await input("类型").locator("option").count(), 10);
    assert.equal((await dialog.boundingBox()).width, 642);
    await input("名称").fill("位置");
    await input("值").fill("C-1");
    await button("新建", dialog).click();
    await dialog.getByText("属性1", { exact: true }).waitFor();
    await input("名称").fill("费用");
    await input("类型").selectOption("number");
    await input("值").fill("1234.56");
    await input("单位/货币").fill("元");
    await input("小数点位置").selectOption("2");
    await input("使用千位分隔符").check();
    await snap("properties-define");
    await button("新建", dialog).click();
    await dialog.getByText("属性1", { exact: true }).waitFor();
    await input("名称").fill("尺寸");
    await input("类型").selectOption("list");
    await input("数据").fill("大；中；小");
    await input("值").selectOption("中");
    const saved = await set(() => button("确定", dialog).click());
    assert.equal(saved.items[0].id, firstId);
    assert.equal(saved.items[0].properties.length, 3);
    assert.equal(saved.items[1].properties?.length ?? 0, 0);
    await panel.getByText("1,234.56 元").waitFor();
    await snap("properties-panel");
    // 「复制占位符」把 `%属性名%` 写进系统剪贴板；粘进任意文字，显示时换成属性值
    await p.context().grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: new URL(url).origin,
    });
    await panel.locator("button[aria-label^='复制「']").click();
    const copied = await p.evaluate(() => navigator.clipboard.readText());
    assert.ok(["%位置%", "%费用%", "%尺寸%"].includes(copied), `剪贴板：${copied}`);
    await panel.getByText("位置").click({ button: "right" });
    const moved = await set(() => p.getByRole("menuitem", { name: "下移" }).click());
    assert.equal(moved.items[0].properties[0].name, "费用");
    await panel.getByText("C-1").click();
    const inline = panel.getByRole("textbox", { name: "位置" });
    await inline.fill("B-2");
    await inline.press("Escape");
    await panel.getByText("C-1").waitFor();
    await panel.getByText("C-1").click();
    await inline.fill("A-2");
    await set(() => inline.press("Enter"));
    await panel.getByText("A-2").waitFor();
    await button("撤销").click();
    await panel.getByText("C-1").waitFor();
    await button("重做").click();
    await panel.getByText("A-2").waitFor();
    await figures.last().click();
    await panel.getByText("位置").waitFor({ state: "hidden" });
    await button("导出数据", panel).click();
    await button("确定", dialog).click();
    await dialog.getByRole("alert").waitFor();
    await input("导出整页形状数据").check();
    await input("自定义表格模板").check();
    const template = new JSZip();
    template.file(
      "xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>现场清单</t></is></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>位置</t></is></c></row></sheetData></worksheet>',
    );
    await input("上传模板").setInputFiles({
      name: "layout.xlsx",
      mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      buffer: await template.generateAsync({ type: "nodebuffer" }),
    });
    await input("带图片导出").check();
    await input("表头位置（行）").fill("3");
    await snap("properties-export");
    const download = async () => {
      const result = p.waitForEvent("download");
      await button("确定", dialog).click();
      const file = await result;
      return readFileSync(await file.path());
    };
    const zip = await JSZip.loadAsync(await download());
    const sheet = await zip.file("xl/worksheets/sheet1.xml").async("string");
    assert.ok(
      sheet.includes("现场清单") &&
        sheet.includes('r="A3"') &&
        sheet.includes("A-2") &&
        sheet.includes("1,234.56 元"),
    );
    assert.ok((await zip.file("xl/media/shape1.png").async("nodebuffer")).length > 100);
    await figures.first().click();
    for (const ext of ["csv", "txt"]) {
      await button("导出数据", panel).click();
      await input("格式").selectOption(ext);
      const text = (await download()).toString();
      assert.ok(text.includes("A-2") && text.includes(ext === "csv" ? '","' : '"\t"'));
    }
    await set(() => button("删除", panel).click());
    await panel.getByText("费用").waitFor({ state: "hidden" });
    await button("撤销").click();
    await panel.getByText("费用").waitFor();
    await p.setViewportSize({ width: 595, height: 740 });
    await button("展开侧栏").waitFor();
    assert.ok((await panel.boundingBox()).width < 270);
    await button("整页").click();
    const paper = p.locator("[data-canvas=page]");
    await p.waitForFunction(
      () => document.querySelector("[data-canvas=page]").getBoundingClientRect().width > 120,
    );
    assert.ok((await paper.boundingBox()).width < 250);
    await snap("properties-narrow");
    await button("展开侧栏").click();
    await panel.waitFor({ state: "hidden" });
    await button("形状数据").click();
    await panel.waitFor();
    await p.setViewportSize({ width: 1454, height: 902 });
    await button("收起侧栏").waitFor();
    assert.equal((await panel.locator("..").boundingBox()).width, 361);
    const apply = async () => {
      const result = p.waitForResponse((r) => r.url().endsWith("/arrange"));
      await button("应用", dialog).click();
      const response = await result;
      assert.ok(response.ok(), await response.text());
      await dialog.waitFor({state:"hidden"});
      return (await response.json()).items[0];
    };
    await figures.first().click();
    await panel.getByText("费用").waitFor();
    await button("条件填色",panel).click();
    await dialog.getByRole("combobox",{name:"名称",exact:true}).selectOption("费用");
    await dialog.getByRole("combobox",{name:"条件",exact:true}).selectOption("at_least");
    await input("值").fill("1000");
    await input("颜色").fill("#fbe192");
    await snap("properties-rule");
    const highlighted = await apply();
    assert.equal(highlighted.fill.toLowerCase(),"#fbe192");
    assert.match((await call("export_svg",{})).toString(),/#fbe192/i);
    await button("字段映射", panel).click();
    const mapping = dialog.getByRole("textbox").first();
    await mapping.fill("位置,费用\nA-2,30");
    const source = dialog.locator('input[type="file"]');
    await source.setInputFiles({name:"bad.xlsx",mimeType:"application/octet-stream",buffer:Buffer.from("invalid")});
    await dialog.getByRole("alert").waitFor();
    assert.equal(await mapping.inputValue(),"位置,费用\nA-2,30");
    const data = new JSZip();
    data.file("xl/worksheets/sheet1.xml",
      '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>位置</t></is></c><c r="B1" t="inlineStr"><is><t>费用</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>A-2</t></is></c><c r="B2"><v>28</v></c></row></sheetData></worksheet>');
    await pickWorksheet(dialog,source,data);
    assert.equal(await mapping.inputValue(),'"位置"\t"费用"\n"A-2"\t"28"');
    await dialog.getByRole("combobox",{name:"匹配到"}).selectOption("位置");
    await snap("properties-map");
    const changed = await apply();
    assert.equal(changed.properties[0].value,"28");
    assert.notEqual(changed.fill?.toLowerCase(),"#fbe192");
    await button("撤销").click();
    await panel.getByText("1,234.56 元").waitFor();
    const snapshot = async () => call("scene_get", { zoom: 1 });
    const before = await snapshot();
    const refresh = panel.getByRole("button", { name: /刷新数据/ });
    assert.match(await refresh.innerText(), /multi\.xlsx.*明细/);
    await refresh.click();
    const csv = (text) => source.setInputFiles({
      name: "moved.csv", mimeType: "text/csv", buffer: Buffer.from(text),
    });
    const submit = button("应用", dialog);
    const confirm = dialog.getByRole("checkbox", { name: /用表格覆盖/ });
    await csv("位置,其他\nA-2,12");
    await dialog.getByText(/缺少列 费用/).waitFor();
    assert(await submit.isDisabled());
    await csv("位置,费用\nA-2,12\n A-2 ,300");
    await dialog.getByText(/空值或重复值/).waitFor();
    assert(await submit.isDisabled());
    await csv("费用,位置\n29,A-2\n10,不存在");
    await confirm.check();
    await submit.click();
    await dialog.getByRole("alert").waitFor();
    assert.deepEqual((await snapshot()).items, before.items);
    await csv("费用,位置,新列\n32,A-2,other");
    await dialog.getByText("other").waitFor();
    assert(!(await confirm.isChecked()));
    assert(await submit.isDisabled());
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    assert.deepEqual((await snapshot()).history, before.history);
    assert.match(await refresh.innerText(), /multi\.xlsx/);
    await refresh.click();
    await csv("费用,位置,新列\n32,A-2,other");
    await confirm.check();
    const updated = await apply();
    assert.equal(updated.properties[0].value,"32");
    assert.equal(updated.properties.length,3);
    assert.notEqual(updated.fill?.toLowerCase(),"#fbe192");
    assert.equal((await snapshot()).history.undo.length,before.history.undo.length+1);
    await button("撤销").click();
    await panel.getByText("1,234.56 元").waitFor();
    assert.deepEqual((await snapshot()).items,before.items);
    await button("重做").click();
    await panel.getByText("32.00 元").waitFor();
    assert.match(await refresh.innerText(), /moved\.csv/);
    await refresh.click();
    const next = new JSZip();
    const xml = await data.file("xl/worksheets/data.xml").async("string");
    next.file("xl/worksheets/sheet1.xml",xml.replace("<v>28</v>","<v>1780</v>"));
    await pickWorksheet(dialog,source,next);
    await confirm.check();
    assert.equal((await apply()).fill.toLowerCase(),"#fbe192");
    await panel.getByText("1,780.00 元").waitFor();
    const values = new Map(await call("view_preferences", { edits: [] }));
    const savedSource = values.get("editor.mapping." + before.doc.id + "." + before.page.id);
    assert.match(savedSource,/multi\.xlsx/);
    assert.doesNotMatch(savedSource,/A-2|1780|other/);
    assert.deepEqual(errors, []);
  });
  await withBridge(db, async (call,url) => {
    const restored = await call("doc_restore");
    const item = restored.items[0];
    assert.equal(item.properties[0].value, "1780");
    await p.goto(url);
    await p.locator('[data-doc-id]').first().click();
    await p.getByRole("tab", { name: "高级", exact: true }).click();
    if (!await panel.isVisible()) await button("形状数据").click();
    const refresh = panel.getByRole("button", { name: /刷新数据/ });
    await refresh.waitFor();
    assert.match(await refresh.innerText(), /multi\.xlsx/);
    const saved = p.waitForResponse(r => r.url().endsWith("/view_preferences") &&
      r.request().postData().includes("editor.mapping."));
    await button("忘记映射",panel).click();
    await saved;
    await refresh.waitFor({ state:"hidden" });
    const current = await call("scene_get", { zoom: 1 });
    assert.deepEqual(current.history,restored.history);
    assert.deepEqual(current.items,restored.items);
    assert.deepEqual(errors, []);
    assert.equal(item.properties[1].value,"A-2");
    assert.equal(item.data_rule.field,"费用");
    assert.equal(item.fill.toLowerCase(),"#fbe192");
  });
  console.log("形状属性编辑、撤销重做、三种格式、CSV 和 XLSX 刷新、冲突与取消、跨重启恢复通过");
} catch (e) {
  await snap("properties-error");
  console.error(errors);
  throw e;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
