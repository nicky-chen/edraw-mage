import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-sheet-"));
const db = join(dir, "sheet.db");
try {
  await withBridge(db, async (call, url) => {
    const browser = await launchSmokeBrowser();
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
      await click("tab", "视图");
      // 从 DOM 实测纸张、横纵标尺的主刻度和零点，避免只改状态栏百分比。
      const checkPaper = async (percent, step) => {
        const paper = p.locator('[data-canvas="page"]');
        await paper.waitFor();
        const ratio = (percent / 100) * (96 / 72);
        await p.waitForFunction(
          (w) => Math.abs(document.querySelector('[data-canvas="page"]').getBoundingClientRect().width - w) < 0.1,
          842 * ratio,
        );
        const bounds = await paper.boundingBox();
        assert(Math.abs(bounds.height - 595 * ratio) < 0.1);
        for (const axis of ["x", "y"]) {
          const bar = p.locator(axis === "x" ? '[data-canvas="ruler-h"]' : '[data-canvas="ruler-v"]');
          const box = await bar.boundingBox();
          assert.equal(axis === "x" ? box.height : box.width, 18);
          const ticks = await bar.locator("svg text").evaluateAll((labels, axis) =>
            labels.map((label) => {
              const mark = label.parentElement.querySelector("line");
              return [Number(label.textContent), mark.getBoundingClientRect()[axis]];
            }), axis);
          assert(ticks.length > 4);
          assert.equal(ticks[1][0] - ticks[0][0], step);
          for (const [mm, position] of ticks) {
            const expected = bounds[axis] + (mm * 72 / 25.4) * ratio;
            assert(Math.abs(position - expected) < 0.1, JSON.stringify({axis, percent, mm, position, expected}));
          }
        }
      };
      assert.equal(await control("slider", "缩放").inputValue(), "100");
      await checkPaper(100, 10);
      for (const [percent, step] of [[25, 50], [200, 5], [100, 10]]) {
        await press("缩放预设");
        await click("option", percent + "%");
        await checkPaper(percent, step);
      }
      console.log("横向 A4、默认实际大小、两轴零点、25/100/200% 毫米刻度通过");
      const gridTitle = "网格和页边距";
      const quick = control("menu", gridTitle);
      const gridDialog = control("dialog", gridTitle);
      const gridOpen = "打开网格和页边距设置";
      await press(gridTitle);
      await quick.waitFor();
      await snap("view-grid");
      assert.equal((await quick.boundingBox()).width, 360);
      assert.equal((await quick.boundingBox()).height, 558);
      const auto = control("checkbox", "根据标尺自动计算");
      assert(await auto.isDisabled());
      await click("checkbox", "显示背景网格线");
      await auto.click();
      await press("增加 网格水平间距");
      const pattern = p.locator('[data-canvas="page"] pattern').first();
      assert(Math.abs(Number(await pattern.getAttribute("width")) - 72 / 2.54) < 0.001);
      await click("checkbox", "显示页边距");
      const left = control("textbox", "页边距（左）");
      assert(await left.isDisabled());
      await p.keyboard.press("Escape");
      await quick.waitFor({ state: "hidden" });
      await press(gridOpen);
      await gridDialog.waitFor();
      await snap("view-dialog");
      assert.equal((await gridDialog.boundingBox()).width, 360);
      assert.equal((await gridDialog.boundingBox()).height, 616);
      await click("checkbox", "显示页边距");
      await left.fill("12.5");
      await press("取消");
      const line = p.locator('[data-canvas="margins"]');
      assert.equal(await line.count(), 0);
      await press(gridOpen);
      await click("checkbox", "显示页边距");
      assert.equal(await left.inputValue(), "10.00");
      await left.fill("12.5");
      await press("确定");
      await line.waitFor();
      assert(Math.abs(Number(await line.getAttribute("x")) - (12.5 * 72) / 25.4) < 0.001);
      assert.equal((await scene()).history.undo.length, 0);
      await p.reload();
      await press("新建");
      await line.waitFor();
      assert(Math.abs(Number(await line.getAttribute("x")) - (12.5 * 72) / 25.4) < 0.001);
      await click("tab", "视图");
      await snap("view-tab");
      await click("checkbox", "网格线");
      console.log("网格快捷设置、对话框、隐藏、取消、重载通过");
      await click("tab", "插入");
      await press("空白页");
      await click("tab", "开始");
      await click("tab", "视图");
      const preview = control("region", "页面预览");
      const snapshots = preview.locator("[data-preview-page]");
      const view = p.locator('[data-ribbon-tab="view"]');
      for (const width of [1100, 1280, 1300, 1312, 1454]) {
        await p.setViewportSize({ width, height: 902 });
        const dims = await view.evaluate((el) => [
          el.scrollWidth,
          el.clientWidth,
          ...[...el.children].map((g) => Math.round(g.getBoundingClientRect().right)),
        ]);
        console.log("视图", width, dims);
        assert.equal(dims[0], dims[1]);
        await snap("view" + width);
      }
      const prior = await scene();
      await press("缩放预设");
      await control("menu", "缩放预设").waitFor();
      const zoomPopup = control("menu", "缩放预设");
      assert.deepEqual(await zoomPopup.getByRole("option").allTextContents(),
        ["400%", "200%", "150%", "125%", "100%", "75%", "50%", "25%"]);
      await snap("view-presets");
      await click("option", "125%");
      const slider = control("slider", "缩放");
      assert.equal(await slider.inputValue(), "125");
      await press("缩放预设");
      assert(await control("option", "125%").evaluate(el => el === document.activeElement));
      await control("option", "75%").hover();
      await p.keyboard.press("ArrowUp");
      assert(await control("option", "100%").evaluate(el => el === document.activeElement));
      await p.keyboard.press("Escape");
      assert.equal(await slider.inputValue(), "125");
      await press("缩放");
      assert.equal(await control("menuitemcheckbox", "125%").getAttribute("aria-checked"), "true");
      await p.keyboard.press("Escape");
      await press("放大");
      assert.equal(await slider.inputValue(), "130");
      await press("缩放预设");
      assert.equal(await zoomPopup.getByRole("option", { selected: true }).count(), 0);
      await p.keyboard.press("Escape");
      await press("缩小");
      assert.equal(await slider.inputValue(), "125");
      await press("缩放");
      await click("menuitemcheckbox", "100%");
      assert.equal(await slider.inputValue(), "100");
      console.log("八档显示比例、125% 双入口回显、单步加减及非预设态通过");
      await press("页面预览");
      await preview.waitFor();
      assert.equal((await preview.boundingBox()).height, 170);
      assert.equal(await snapshots.count(), 2);
      await snap("view-preview");
      assert(
        await preview.evaluate((el) => {
          const r = el.getBoundingClientRect();
          return el.contains(document.elementFromPoint(r.x + 280, r.y + 34));
        }),
      );
      assert.equal(await snapshots.nth(prior.doc.active_page).getAttribute("aria-current"), "page");
      assert.equal((await scene()).history.undo.length, prior.history.undo.length);
      await snapshots.first().focus();
      await p.keyboard.press("ArrowRight");
      assert(await snapshots.last().evaluate((el) => el === document.activeElement));
      await snapshots.nth(1 - prior.doc.active_page).click();
      await preview
        .locator('[aria-current="page"]')
        .getByText(prior.pages[1 - prior.doc.active_page].name, { exact: true })
        .waitFor();
      await snapshots.nth(prior.doc.active_page).click();
      await preview
        .locator('[aria-current="page"]')
        .getByText(prior.pages[prior.doc.active_page].name, { exact: true })
        .waitFor();
      await p.keyboard.press("Escape");
      await preview.waitFor({ state: "hidden" });
      assert(await p.locator("[data-canvas-viewport]").evaluate(el=>el===document.activeElement));
      console.log("页面预览缩略图、键盘、切换及返回通过");
      const before = await scene();
      assert.equal(before.pages.length, 2);
      await click("tab", "设计");
      const ribbon = p.locator('[data-ribbon-tab="design"]');
      for (const width of [1100, 1150, 1220, 1290, 1360, 1430, 1454]) {
        await p.setViewportSize({ width, height: 902 });
        const [full, visible, strip] = await ribbon.evaluate((el) => [
          el.scrollWidth,
          el.clientWidth,
          el.querySelector(".theme-track").clientWidth,
        ]);
        console.log("设计", width, full, visible, strip);
        assert.equal((strip + 8) % 72, 0);
        assert.equal(full, visible);
      }
      await snap("design-blank");
      await press("主题");
      const grid = control("menu", "主题");
      const cards = grid.getByRole("menuitemradio");
      assert((await cards.count()) >= 12);
      await snap("theme-grid");
      await p.keyboard.press("ArrowDown");
      assert(await cards.nth(6).evaluate((el) => el === document.activeElement));
      await p.keyboard.press("Escape");
      assert(await control("button", "主题").evaluate((el) => el === document.activeElement));
      await press("一键美化更多选项");
      await control("menu", "一键美化").waitFor();
      await p.keyboard.press("Escape");
      await press("颜色");
      await control("menu", "颜色").waitFor();
      await p.keyboard.press("Escape");
      const launcher = p.locator('[data-ribbon-tab="design"]').getByRole("button", { name: "页面设置", exact: true });
      await launcher.click();
      const dialog = control("dialog", "页面设置");
      const box = await dialog.boundingBox();
      assert.deepEqual([box.width, box.height], [488, 628]);
      await snap("setup-page");
      await click("combobox", "预设页面大小");
      await snap("setup-list");
      await p.keyboard.press("End");
      await p.keyboard.press("Escape");
      await dialog.waitFor();
      await press("取消");
      assert.deepEqual((await scene()).pages, before.pages);
      await launcher.click();
      await click("combobox", "预设页面大小");
      await click("option", "Letter Small, 8 1/2 英寸 x 11 英寸");
      await click("radio", "所有页面");
      await click("radio", "纵向");
      await click("combobox", "页面比例尺");
      await click("option", "1 : 50");
      await click("tab", "跳线样式");
      await click("combobox", "设置跳线逻辑");
      await click("option", "显示在先添加的线条上");
      await click("combobox", "交点样式");
      await snap("setup-jumps");
      await click("option", "正方形");
      await press("确定");
      const waitSetup = async (active) => {
        for (let i = 0; i < 30; i++) {
          const now = await scene();
          if (Boolean(now.page.setup) === active) return now;
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        throw Error("未更新页面");
      };
      const result = await waitSetup(true);
      assert.equal(result.page.id, before.page.id);
      assert.equal(result.pages.length, 2);
      for (const sheet of result.pages) {
        assert.deepEqual(sheet.setup, { rule: "earlier", paper: "Letter Small", scale: 50 });
        assert.deepEqual([sheet.width, sheet.height, sheet.line_jump], [612, 792, "square"]);
      }
      await press("撤销");
      assert.deepEqual((await waitSetup(false)).pages, before.pages);
      await press("重做");
      assert.deepEqual((await waitSetup(true)).pages, result.pages);
      await launcher.click();
      assert.match(await control("combobox", "预设页面大小").textContent(), /Letter Small/);
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      await press("方向");
      await snap("page-direction");
      await p.keyboard.press("Escape");
      await press("跳线样式");
      await snap("page-jumps");
      await p.keyboard.press("Escape");
      await press("页面大小");
      const option = control("option", "Letter Small");
      assert.equal(await option.getAttribute("aria-selected"), "true");
      assert(await option.evaluate((el) => el === document.activeElement));
      await snap("page-sizes");
      await p.keyboard.press("PageDown");
      await p.keyboard.press("a");
      await p.keyboard.press("4");
      assert(await control("option", "A4").evaluate((el) => el === document.activeElement));
      await press("自定义页面大小…");
      await control("textbox", "宽度").fill("612.25");
      await press("取消");
      await press("页面大小");
      await option.waitFor();
      await click("option", "横版海报");
      await launcher.click();
      assert.match(await control("combobox", "预设页面大小").textContent(), /横版海报/);
      await press("取消");
      const poster = await scene();
      assert.deepEqual([poster.page.width, poster.page.height], [675, 375]);
      assert.deepEqual(poster.page.setup, { paper: "poster", scale: 50, rule: "earlier" });
      assert.equal(poster.page.line_jump, "square");
      assert.equal(poster.pages[0].setup.paper, "Letter Small");
      await press("撤销");
      await press("页面大小");
      assert.equal(await option.getAttribute("aria-selected"), "true");
      await p.keyboard.press("Escape");
    } finally {
      await browser.close();
    }
  });
  await withBridge(db, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    assert.equal(scene.pages.length, 2);
    assert(
      scene.pages.every(
        (x) => x.setup.paper === "Letter Small" && x.setup.scale === 50 && x.line_jump === "square",
      ),
    );
  });
  console.log("页面设置尺寸、两级取消、跨页草稿、整组撤销重做和 SQLite 重启通过");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
