// 宽松恢复：库里一页的元素坏了个别几个（字段缺、种类不认识），文档照样打得开——能修的修、修不了的
// 跳过，场景带着处理记录，画布上方出一条提示；改过一下提示就收起。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-repair-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
let docId;
let pageId;
let pageName;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const title = "宽松恢复";
    const doc = await call("doc_new", { title });
    docId = doc.doc.id;
    pageName = doc.page.name;
    pageId = doc.page.id;
    const cx = doc.page.width / 2;
    const cy = doc.page.height / 2;
    const rect = (dx, dy) =>
      call("element_insert", { shape: "rectangle", x: cx + dx, y: cy + dy, width: 80, height: 50, exact: true, zoom });
    await rect(-200, -25);
    const thin = (await rect(120, -25)).selection.ids[0];
    // 直接改库：第二个元素的宽度字段丢了，末尾再多一个认不出种类的元素
    const content = execFileSync("sqlite3", [db, `SELECT content FROM pages WHERE id='${pageId}'`], { encoding: "utf8" }).trim();
    const elements = JSON.parse(content);
    assert.equal(elements.length, 2);
    delete elements[1].base.width;
    elements.push({ type: "hologram", base: { id: "x" } });
    const damaged = JSON.stringify(elements).replace(/'/g, "''");
    execFileSync("sqlite3", [db, `UPDATE pages SET content='${damaged}' WHERE id='${pageId}'`]);

    // 换到别的文档再切回来：重新从库里读
    await call("doc_new", { title: "另一份" });
    const opened = await call("doc_open", { id: doc.doc.id, zoom });
    assert.equal(opened.scene.items.length, 2, "坏元素跳过、缺字段的原样补上");
    assert.deepEqual(opened.scene.repair_report, [
      `「${doc.page.name}」第 2 个元素（${thin}）缺少 \`width\`，已按缺省值补上`,
      `「${doc.page.name}」第 3 个元素的种类「hologram」这里不认识，已跳过`,
    ]);

    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    // 画布上方出提示，明细在悬停里
    const banner = p.getByRole("status").filter({ hasText: "文档里有 2 处内容损坏" });
    await banner.waitFor();
    assert.match(await banner.getAttribute("title"), /缺少 `width`/);
    // 点一下第一个图形、按方向键微调：改过一下提示就收起
    const xy = (dx, dy) =>
      page.evaluate(
        (node, [x, y]) => {
          const pt = new DOMPoint(x, y).matrixTransform(node.getScreenCTM());
          return [pt.x, pt.y];
        },
        [cx + dx, cy + dy],
      );
    await p.mouse.click(...(await xy(-160, 0)));
    const nudged = p.waitForResponse((r) => r.url().endsWith("/ipc/arrange"), { timeout: 6000 });
    await p.keyboard.press("ArrowRight");
    await nudged;
    await banner.waitFor({ state: "detached" });
    assert.equal((await call("scene_get", { zoom })).repair_report ?? null, null);
    assert.deepEqual(errors, []);
    // 再写坏一次，重启联调桥：重启之后打开也走宽松恢复
    const saved = execFileSync("sqlite3", [db, `SELECT content FROM pages WHERE id='${pageId}'`], { encoding: "utf8" }).trim();
    const savedElements = JSON.parse(saved);
    savedElements.push({ type: "hologram" });
    execFileSync("sqlite3", [db, `UPDATE pages SET content='${JSON.stringify(savedElements).replace(/'/g, "''")}' WHERE id='${pageId}'`]);
  });
  await withBridge(db, async (call) => {
    const restored = (await call("doc_open", { id: docId, zoom })).scene;
    assert.equal(restored.doc.id, docId, "重新打开的是刚写坏的那一份");
    assert.equal(restored.items.length, 2, "坏元素跳过，两个图形都在");
    assert.deepEqual(restored.repair_report, [`「${pageName}」第 3 个元素的种类「hologram」这里不认识，已跳过`]);
  });
  console.log("宽松恢复：坏元素跳过 / 缺字段补上、文档照样打开、场景带处理记录、画布提示与改后收起、重启后再打开通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
