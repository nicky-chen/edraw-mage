// 第 5 批「页面与视图」：页面导航的后退 / 前进（状态栏按钮、⌘⌥[ / ⌘⌥]、点页面链接也压栈）、
// 只读查看模式（横幅、按钮置灰、能选不能拖、框选与切页照常、换文档恢复可写）、Tab 轮换形状。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-nav-readonly-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
const mod = process.platform === "darwin" ? "Meta" : "Control";
const t = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8"));

try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const doc = await call("doc_new", { title: "导航与只读" });
    // 三页：第一页一个矩形；第二页一个带页面链接（点它跳到第三页）的矩形
    await call("page", { action: { kind: "add" }, zoom });
    await call("page", { action: { kind: "add" }, zoom });
    const pages = (await call("scene_get", { zoom })).pages;
    assert.equal(pages.length, 3);
    await call("page", { action: { kind: "switch", index: 0 }, zoom });
    await call("element_insert", {
      shape: "rectangle",
      x: 200,
      y: 180,
      width: 160,
      height: 90,
      exact: true,
      zoom,
    });
    const rect = (await call("scene_get", { zoom })).selection.ids[0];
    await call("page", { action: { kind: "switch", index: 1 }, zoom });
    await call("element_insert", {
      shape: "rectangle",
      x: 300,
      y: 180,
      width: 120,
      height: 70,
      exact: true,
      zoom,
    });
    const linkEl = (await call("scene_get", { zoom })).selection.ids[0];
    await call("element_link_set", {
      ids: [linkEl],
      link: `#draw?page=${pages[2].id}`,
      link_click: "hyperlink",
      zoom,
    });
    await call("selection_set", { ids: [], zoom });
    await call("page", { action: { kind: "switch", index: 0 }, zoom });
    const second = await call("doc_new", { title: "另一份文档" });
    await call("doc_open", { id: doc.doc.id, zoom });

    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const canvas = p.locator('[data-canvas="page"]');
    await canvas.waitFor();
    const scene = () => call("scene_get", { zoom });
    const activeIndex = async () => (await scene()).doc.active_page;
    const waitActive = async (index) => {
      for (let i = 0; i < 40; i++) {
        if ((await activeIndex()) === index) return;
        await p.waitForTimeout(100);
      }
      assert.fail(`应当停在第 ${index} 页，现在在第 ${await activeIndex()} 页`);
    };
    // 画布上某个元素的屏幕坐标（文档坐标经 SVG 的 CTM 折算）
    const xy = async (x, y) => canvas.evaluate((node, [px, py]) => {
      const point = new DOMPoint(px, py).matrixTransform(node.getScreenCTM());
      return [point.x, point.y];
    }, [x, y]);
    const item = async (id) => (await scene()).items.find((i) => i.id === id);

    // ---- 页面导航：点页面标签切页压栈，状态栏「后退 / 前进」走栈 ----
    const backButton = p.getByRole("button", { name: t.status.navBack, exact: true });
    const forwardButton = p.getByRole("button", { name: t.status.navForward, exact: true });
    await waitActive(0);
    await p.locator('[data-page-tab="1"]').click();
    await waitActive(1);
    for (let i = 0; i < 40 && !(await backButton.isEnabled()); i++) await p.waitForTimeout(100);
    assert(await backButton.isEnabled(), "切过页之后「后退」可用");
    assert(await forwardButton.isDisabled(), "还没退过「前进」灰着");
    // 点页面链接跳到第三页：也压栈
    const linkAt = await xy((await item(linkEl)).x + 60, (await item(linkEl)).y + 35);
    await p.mouse.click(...linkAt);
    await waitActive(2);
    // 后退两次：第三页 → 第二页 → 第一页
    await backButton.click();
    await waitActive(1);
    await backButton.click();
    await waitActive(0);
    assert(await forwardButton.isEnabled(), "退过之后「前进」可用");
    // 键盘 ⌘⌥] / ⌘⌥[（⌥ 加方括号在 macOS 上 key 会变成 ⌥ 变出来的字符，按物理键位认）
    await p.keyboard.press(`${mod}+Alt+]`);
    await waitActive(1);
    await p.keyboard.press(`${mod}+Alt+[`);
    await waitActive(0);

    // ---- 只读查看模式 ----
    await call("selection_set", { ids: [rect], zoom });
    // 先做一步可撤销的修改（换文档会清掉撤销栈）：只读下 ⌘Z 得有东西可拦
    await call("arrange", { action: { kind: "nudge", dx: 10, dy: 0 }, zoom });
    // 状态栏的「只读」开关
    const readOnlyButton = p.getByRole("button", { name: t.status.readOnly, exact: true });
    await readOnlyButton.click();
    await p.locator("[data-read-only-bar]").waitFor();
    for (let i = 0; i < 40 && !(await scene()).read_only; i++) await p.waitForTimeout(100);
    assert.equal((await scene()).read_only, true, "引擎进入只读");
    // 按钮置灰：取色色带的色块改不了填充
    const band = p.getByRole("group", { name: t.library.colorStrip, exact: true });
    const chip = band.getByRole("button", { name: /^#[0-9a-f]{6}$/i }).first();
    assert(await chip.isDisabled(), "只读下行色块的色块灰着");
    // 能选中（重新点一下矩形），但拖不动：位置不变
    const before = await item(rect);
    const at = await xy(before.x + before.width / 2, before.y + before.height / 2);
    await p.mouse.click(...at);
    for (let i = 0; i < 30; i++) {
      const selected = (await scene()).selection?.ids ?? [];
      if (selected.length === 1 && selected[0] === rect) break;
      await p.waitForTimeout(100);
    }
    assert.deepEqual((await scene()).selection?.ids, [rect], "只读下点得中");
    await p.mouse.move(...at);
    await p.mouse.down();
    await p.mouse.move(at[0] + 80, at[1] + 50, { steps: 6 });
    await p.mouse.up();
    await p.waitForTimeout(300);
    const after = await item(rect);
    assert.equal(after.x, before.x, "只读下拖不动");
    assert.equal(after.y, before.y);
    // 框选照常：从空白拖一个框把矩形框进来
    const from = await xy(150, 120);
    const to = await xy(420, 320);
    await p.mouse.move(...from);
    await p.mouse.down();
    await p.mouse.move(...to, { steps: 6 });
    await p.mouse.up();
    for (let i = 0; i < 30; i++) {
      const selected = (await scene()).selection?.ids ?? [];
      if (selected.includes(rect)) break;
      await p.waitForTimeout(100);
    }
    assert.deepEqual((await scene()).selection?.ids, [rect], "只读下框选照常");
    // 只读下 ⌘Z 不撤销：快捷键在界面自己拦下（引擎的增量撤销通道也拦，两边都要有）
    const undoDepth = (await scene()).history.undo.length;
    assert.ok(undoDepth > 0, "进只读前有可撤销的步骤");
    await p.locator("[data-canvas-viewport]").focus();
    await p.keyboard.press(`${mod}+z`);
    await p.waitForTimeout(300);
    assert.equal((await scene()).history.undo.length, undoDepth, "只读下 ⌘Z 不撤销");
    // 「设计」里改页面属性的三个入口（背景图片 / 边框和标题 / 水印）灰着：主体与箭头都是
    const more = (name) => t.ribbon.moreOptionsNamed.replace("{{name}}", name);
    await p.getByRole("tab", { name: t.tabs.design, exact: true }).click();
    for (const label of [t.ribbon.bgImage, t.ribbon.borderTitle, t.ribbon.watermark]) {
      const main = p.getByRole("button", { name: label, exact: true });
      assert.equal(await main.count(), 1, `「设计」里有「${label}」`);
      assert(await main.isDisabled(), `只读下「${label}」灰着`);
      const arrow = p.getByRole("button", { name: more(label), exact: true });
      if ((await arrow.count()) > 0) assert(await arrow.isDisabled(), `只读下「${label}」的箭头也灰着`);
    }
    await p.getByRole("tab", { name: t.tabs.home, exact: true }).click();
    // 橡皮擦：划过矩形，只读下元素还在、不入历史（预览照画，松手不删）
    const toolMenu = async () => {
      await p.getByRole("button", { name: more(t.ribbon.select), exact: true }).click();
      const menu = p.getByRole("menu", { name: t.ribbon.select, exact: true });
      await menu.waitFor();
      return menu;
    };
    await (await toolMenu()).getByRole("menuitem", { name: t.ribbon.tools.eraser, exact: true }).click();
    const strokeFrom = await xy(before.x - 10, before.y + before.height / 2);
    const strokeTo = await xy(before.x + before.width + 10, before.y + before.height / 2);
    await p.mouse.move(...strokeFrom);
    await p.mouse.down();
    await p.mouse.move(strokeTo[0], strokeTo[1], { steps: 8 });
    await p.mouse.up();
    await p.waitForTimeout(300);
    assert.ok((await scene()).items.some((i) => i.id === rect), "只读下橡皮擦删不掉元素");
    assert.equal((await scene()).history.undo.length, undoDepth, "只读下橡皮擦不入历史");
    await (await toolMenu()).getByRole("menuitem", { name: t.ribbon.select, exact: true }).click();
    // 切页照常
    await p.locator('[data-page-tab="2"]').click();
    await waitActive(2);
    await p.locator('[data-page-tab="0"]').click();
    await waitActive(0);

    // Tab 这时候不换形状（只读）；退出只读后 Tab 才轮换
    await call("selection_set", { ids: [rect], zoom });
    await p.locator("[data-canvas-viewport]").focus();
    await p.keyboard.press("Tab");
    await p.waitForTimeout(300);
    assert.equal((await item(rect)).shape, "rectangle", "只读下 Tab 不换形状");

    // 横幅上的「退出」离开只读
    await p.locator("[data-read-only-bar]").getByRole("button", { name: t.readOnly.exit }).click();
    await p.locator("[data-read-only-bar]").waitFor({ state: "hidden" });
    for (let i = 0; i < 40 && (await scene()).read_only; i++) await p.waitForTimeout(100);
    assert.equal((await scene()).read_only, false);

    // ---- Tab / Shift + Tab 换形状（画布有焦点、单个图形选中） ----
    await call("selection_set", { ids: [rect], zoom });
    await p.locator("[data-canvas-viewport]").focus();
    await p.keyboard.press("Tab");
    for (let i = 0; i < 30 && (await item(rect)).shape === "rectangle"; i++) await p.waitForTimeout(100);
    assert.equal((await item(rect)).shape, "square", "Tab 换到基本形状的下一个（矩形 → 正方形）");
    // 引擎已经换了，等界面把新场景装进会话再接下一次按键（按键按的是界面手里的场景）
    await p.waitForTimeout(400);
    await p.keyboard.press("Shift+Tab");
    for (let i = 0; i < 30 && (await item(rect)).shape !== "rectangle"; i++) await p.waitForTimeout(100);
    assert.equal((await item(rect)).shape, "rectangle", "Shift + Tab 换回去");
    // 换形状是一步撤销
    const history = (await scene()).history.undo;
    assert.equal(history[0].kind, "arrange.replace_shape");

    // ---- 换文档后恢复可写（只读是会话级） ----
    await readOnlyButton.click();
    await p.locator("[data-read-only-bar]").waitFor();
    await p.locator('[data-doc-id="' + second.doc.id + '"]').click();
    for (let i = 0; i < 40 && (await scene()).doc.id !== second.doc.id; i++) await p.waitForTimeout(100);
    assert.equal((await scene()).read_only, false, "换到另一份文档就是可写的");
    // 页面切到新文档之后横幅收起来（等界面把场景换过来）
    for (let i = 0; i < 40 && (await p.locator("[data-read-only-bar]").count()) > 0; i++)
      await p.waitForTimeout(100);
    assert.equal(await p.locator("[data-read-only-bar]").count(), 0);
    // 切回第一份文档（重建编辑器）也是可写的
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    for (let i = 0; i < 40 && (await scene()).doc.id !== doc.doc.id; i++) await p.waitForTimeout(100);
    assert.equal((await scene()).read_only, false, "切回来也是新的会话");
    // 文档内容还在（只读期间什么都没改）
    assert.equal((await item(rect)).shape, "rectangle");

    assert.deepEqual(errors, [], "没有页面错误");
    console.log("nav-readonly 通过：后退/前进与页面链接、只读横幅与置灰（色带、设计组、⌘Z、橡皮擦）、能选不能拖、框选与切页、换文档可写、Tab 轮换");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
