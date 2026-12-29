// 第 7 批「文档管理」：主题悬停预览、文档标签（右键改标签 + 「打开」按标签筛选）、
// 打开对话框缩略图、页面分节（新建 / 移入 / 改名 / 解除 / 折叠 / 拖过分节边界）、便签簿（存入 + 拖到画布落图）。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-doc-admin-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const docB = await call("doc_new", { title: "文档乙" });
    const idB = docB.doc.id;
    const docA = await call("doc_new", { title: "文档甲" });
    const idA = docA.doc.id;
    await call("element_insert", {
      shape: "rectangle",
      x: 300,
      y: 200,
      width: 120,
      height: 80,
      exact: true,
      zoom,
    });
    await call("page", { action: { kind: "add" }, zoom });
    await call("page", { action: { kind: "add" }, zoom });
    await call("page", { action: { kind: "switch", index: 0 }, zoom });
    await call("doc_set_tags", { id: idA, tags: ["设计", "归档"] });
    await call("doc_set_tags", { id: idB, tags: ["归档"] });

    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + idA + '"]').click();
    const canvas = p.locator('[data-canvas="page"]');
    await canvas.waitFor();
    const scene = () => call("scene_get", { zoom });
    const xy = async (x, y) =>
      canvas.evaluate(
        (node, [px, py]) => {
          const point = new DOMPoint(px, py).matrixTransform(node.getScreenCTM());
          return [point.x, point.y];
        },
        [x, y],
      );
    const waitScene = async (predicate, what) => {
      for (let i = 0; i < 60; i++) {
        const now = await scene();
        if (predicate(now)) return now;
        await sleep(100);
      }
      assert.fail(what + "：" + JSON.stringify(await scene()));
    };
    const menuItem = (name, rootEl = p) => rootEl.getByRole("menuitem", { name, exact: true });
    const waitFor = async (check, what) => {
      for (let i = 0; i < 50; i++) {
        if (await check()) return;
        await sleep(100);
      }
      assert.fail("界面没有跟上：" + what);
    };

    // ---- 主题悬停预览：悬停 120ms 后盖住画布，移开就收起 ----
    await p.getByRole("tab", { name: "设计", exact: true }).click();
    const theme = p
      .locator('[data-ribbon-tab="design"]')
      .getByRole("button", { name: "商务蓝", exact: true })
      .first();
    await theme.hover();
    await p.locator("[data-theme-preview]").waitFor();
    assert.ok((await p.locator("[data-theme-preview] svg").count()) >= 1, "预览里画着当前页");
    await p.mouse.move(8, 940);
    await p.locator("[data-theme-preview]").waitFor({ state: "detached" });

    // ---- 页面分节：右键新建 / 折叠 / 移到分节 / 重命名 / 解除分节 / 拖过分节边界 ----
    const initial = await scene();
    assert.equal(initial.pages.length, 3);
    const [p0, p1, p2] = initial.pages.map((page) => page.id);
    await p.locator('[data-page-tab="2"]').click({ button: "right" });
    await menuItem("新建分节").click();
    let dialog = p.getByRole("dialog", { name: "新建分节" });
    await dialog.getByRole("textbox", { name: "分节名称" }).fill("第一节");
    await dialog.getByRole("button", { name: "确定", exact: true }).click();
    let s = await waitScene((now) => now.sections.length === 1, "新建分节");
    const sectionId = s.sections[0].id;
    assert.equal(s.pages[2].section_id, sectionId);
    const header = p.locator('[data-section-header="' + sectionId + '"]');
    await header.waitFor();
    assert(await header.textContent().then((text) => text.includes("第一节")));
    // 折叠 / 展开
    await header.getByRole("button").click();
    await p.locator('[data-page-tab="2"]').waitFor({ state: "hidden" });
    await header.getByRole("button").click();
    await p.locator('[data-page-tab="2"]').waitFor({ state: "visible" });
    // 第 1 页移到第一节（菜单里的「移到分节」对话框）
    await p.locator('[data-page-tab="0"]').click({ button: "right" });
    await menuItem("移到分节").click();
    dialog = p.getByRole("dialog", { name: "移到分节" });
    await dialog.getByRole("radio", { name: "第一节" }).click();
    await dialog.getByRole("button", { name: "确定", exact: true }).click();
    s = await waitScene(
      (now) =>
        now.pages[0].id === p1 && now.pages[2].id === p0 && now.pages[2].section_id === sectionId,
      "第 1 页移进第一节并排到节尾",
    );
    assert.equal(s.pages[1].id, p2);
    assert.equal(s.pages[1].section_id, sectionId);
    // 等界面把新页序与分节归属换过来
    await waitFor(
      async () =>
        (await p.locator('[data-page-tab="1"]').getAttribute("data-page-section")) === sectionId,
      "页面标签的分节归属更新",
    );
    // 重命名分节
    await p.locator('[data-page-tab="1"]').click({ button: "right" });
    await menuItem("重命名分节").click();
    dialog = p.getByRole("dialog", { name: "重命名分节" });
    await dialog.getByRole("textbox", { name: "分节名称" }).fill("改名节");
    await dialog.getByRole("button", { name: "确定", exact: true }).click();
    s = await waitScene((now) => now.sections[0]?.name === "改名节", "分节改名");
    await waitFor(async () => (await header.textContent()).includes("改名节"), "节标题改名");
    // 解除分节：把第 2 页（原 p2）移出；第一节还剩第 1 页
    await p.locator('[data-page-tab="1"]').click({ button: "right" });
    await menuItem("解除分节").click();
    s = await waitScene(
      (now) => now.pages[1].id === p2 && now.pages[1].section_id == null,
      "第 2 页解除分节",
    );
    assert.equal(s.sections.length, 1, "节里还有一页");
    assert.equal(s.pages[2].section_id, sectionId);
    await waitFor(
      async () =>
        (await p.locator('[data-page-tab="1"]').getAttribute("data-page-section")) === "" &&
        (await p.locator('[data-page-tab="2"]').getAttribute("data-page-section")) === sectionId,
      "解除分节后页面标签的归属更新",
    );
    // 把未分节的第 2 页（下标 0，p1）拖过分节边界：落到节标题上就进这一节
    const tabBox = await p.locator('[data-page-tab="0"]').boundingBox();
    const headerBox = await p.locator('[data-section-header="' + sectionId + '"]').boundingBox();
    await p.mouse.move(tabBox.x + tabBox.width / 2, tabBox.y + tabBox.height / 2);
    await p.mouse.down();
    await p.mouse.move(headerBox.x + headerBox.width / 2, headerBox.y + headerBox.height / 2, {
      steps: 8,
    });
    await p.mouse.up();
    s = await waitScene(
      (now) => now.pages[1]?.id === p1 && now.pages[1]?.section_id === sectionId,
      "拖过分节边界移进第一节",
    );
    assert.equal(s.pages[0].id, p2, "没分节的那页留原位");
    await waitFor(
      async () =>
        (await p.locator('[data-page-tab="1"]').getAttribute("data-page-section")) === sectionId,
      "拖完页面标签的归属更新",
    );

    // ---- 文档标签：标签条右键「标签…」改标签 ----
    await p.locator('[data-doc-id="' + idB + '"]').click({ button: "right" });
    await menuItem("标签…").click();
    dialog = p.getByRole("dialog", { name: "文档标签" });
    const tagInput = dialog.getByRole("textbox", { name: "文档标签" });
    assert.equal(await tagInput.inputValue(), "归档");
    await tagInput.fill("设计，发布");
    await dialog.getByRole("button", { name: "保存", exact: true }).click();
    for (let i = 0; i < 40; i++) {
      const list = await call("doc_list", {});
      const meta = list.find((doc) => doc.id === idB);
      if (meta?.tags?.includes("发布")) break;
      await sleep(100);
    }
    const listed = await call("doc_list", {});
    assert.deepEqual(listed.find((doc) => doc.id === idB).tags, ["设计", "发布"]);

    // ---- 打开对话框：缩略图 + 按标签筛选 ----
    await p.getByRole("button", { name: "文件", exact: true }).click();
    await menuItem("打开").click();
    dialog = p.getByRole("dialog", { name: "打开" });
    await dialog.locator('[data-doc-thumb="' + idA + '"] svg').waitFor();
    await dialog.locator('[data-doc-thumb="' + idB + '"] svg').waitFor();
    const rows = () => dialog.locator("li");
    assert.equal(await rows().count(), 2);
    const filter = dialog.getByRole("group", { name: "按标签筛选" });
    await filter.getByRole("button", { name: "发布", exact: true }).click();
    assert.equal(await rows().count(), 1);
    assert((await rows().first().textContent()).includes("文档乙"));
    await filter.getByRole("button", { name: "发布", exact: true }).click();
    assert.equal(await rows().count(), 2);
    await p.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });

    // ---- 便签簿：把选中的图形存进去，再拖到画布落图 ----
    const before = await scene();
    const shape = before.items.find((item) => item.kind === "shape");
    assert.ok(shape, "当前页有一个图形");
    const at = await xy(shape.x + shape.width / 2, shape.y + shape.height / 2);
    await p.mouse.click(at[0], at[1]);
    for (let i = 0; i < 30; i++) {
      const selected = (await scene()).selection?.ids ?? [];
      if (selected.includes(shape.id)) break;
      await sleep(100);
    }
    assert.deepEqual((await scene()).selection?.ids, [shape.id], "点中图形");
    const library = p.locator('aside[data-pane="symbols"]');
    await library.getByRole("tab", { name: "便签簿", exact: true }).click();
    const addButton = library.getByRole("button", { name: "存入便签簿", exact: true });
    for (let i = 0; i < 30 && !(await addButton.isEnabled()); i++) await sleep(100);
    assert(await addButton.isEnabled(), "有选区时可存入便签簿");
    await addButton.click();
    const item = library.locator("[data-scratch-item]");
    await item.waitFor();
    assert.equal(await item.count(), 1);
    assert.deepEqual((await scene()).items.length, before.items.length, "存便签不动文档");
    const itemButton = item.locator("button").first();
    const itemBox = await itemButton.boundingBox();
    const dropAt = await xy(600, 400);
    const countBefore = (await scene()).items.length;
    await p.mouse.move(itemBox.x + itemBox.width / 2, itemBox.y + itemBox.height / 2);
    await p.mouse.down();
    await p.mouse.move(dropAt[0], dropAt[1], { steps: 12 });
    await p.mouse.up();
    const pasted = await waitScene(
      (now) => now.items.length === countBefore + 1,
      "便签拖到画布落图",
    );
    assert.equal(pasted.history.undo[0].kind, "paste");
    assert.equal(pasted.history.undo[0].count, 1);
    const added = pasted.items.find((entry) => entry.id !== shape.id);
    const cx = added.x + added.width / 2;
    const cy = added.y + added.height / 2;
    assert(Math.abs(cx - 600) < 2 && Math.abs(cy - 400) < 2, `落点中心 (${cx}, ${cy})`);

    assert.deepEqual(errors, [], "没有页面错误");
    console.log(
      "doc-admin 通过：主题悬停预览、文档标签与筛选、打开对话框缩略图、页面分节（新建/折叠/移入/改名/解除/拖过边界）、便签簿存入与拖放",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
