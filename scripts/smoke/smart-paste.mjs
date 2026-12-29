// 第 2 批「编辑手感」：打字即编辑（空格仍是平移）、悬停提示卡片、删除后的撤销提示条；
// 粘贴按内容分流——Mermaid 源码成图、缩进大纲成思维导图（落在可视区）、制表符表格成表格、
// 带图的网页按块排；「选择性粘贴」选纯文本照旧粘成文本框。真实浏览器 + 系统剪贴板。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-smart-paste-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
/** 1×1 的 PNG。 */
const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await withBridge(db, async (call, url) => {
    await call("doc_new", { title: "编辑手感" });
    const inserted = await call("element_insert", {
      shape: "rectangle",
      x: 120,
      y: 120,
      width: 200,
      height: 90,
      zoom,
    });
    const id = inserted.selection.ids[0];
    await call("text_commit", { id, content: "原文", zoom });
    await call("element_tooltip_set", { id, tooltip: "这是服务器", zoom });

    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1600, height: 960 },
      permissions: ["clipboard-read", "clipboard-write"],
    });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: "编辑手感", exact: true }).first().click();
    const viewport = p.locator("[data-canvas-viewport]");
    await viewport.waitFor();
    const scene = async () => call("scene_get", { zoom });
    const editor = () => p.getByRole("textbox", { name: "文字编辑" });
    const waitScene = async (predicate, what) => {
      for (let i = 0; i < 40; i++) {
        const current = await scene();
        if (predicate(current)) return current;
        await sleep(150);
      }
      const now = await scene();
      assert.fail(
        `${what}；现在页面上：${now.items.map((item) => `${item.kind}:${item.raw_text ?? ""}`).join(" | ")}`,
      );
    };

    // 打字即编辑：唯一选中 + 画布有焦点，敲一个字母就进编辑、内容就是那个字母
    await call("selection_set", { ids: [id], zoom });
    await viewport.focus();
    await p.keyboard.press("a");
    await editor().waitFor();
    assert.equal(await editor().textContent(), "a", "敲的字替换了原文");
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector('[role="textbox"]'));
    assert.equal(
      (await waitScene((s) => s.items[0].raw_text === "a", "收尾后内容就是敲的那个字")).items[0]
        .raw_text,
      "a",
    );
    await call("text_commit", { id, content: "原文", zoom });
    // 空格：平移键，不进编辑
    await call("selection_set", { ids: [id], zoom });
    await viewport.focus();
    await p.keyboard.press("Space");
    await sleep(200);
    assert.equal(await editor().count(), 0, "空格不进编辑");
    assert.equal(
      (await scene()).items.find((item) => item.id === id).raw_text,
      "原文",
      "原文没被动",
    );

    // 悬停提示：停在图形上约 600ms 出卡片
    const box = await viewport.locator(`[data-element-id="${id}"]`).first().boundingBox();
    await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await p.locator("[data-hover-card]").waitFor();
    assert.match(await p.locator("[data-hover-card]").textContent(), /这是服务器/);
    await p.mouse.move(5, 5);
    await p.waitForFunction(() => !document.querySelector("[data-hover-card]"));

    // 撤销提示条：删除后右下角出「已删除 1 个元素 · 撤销」，点了就回来
    await call("selection_set", { ids: [id], zoom });
    await viewport.focus();
    await p.keyboard.press("Delete");
    await p.locator("[data-undo-hint]").waitFor();
    assert.match(await p.locator("[data-undo-hint]").textContent(), /已删除 1 个元素/);
    assert.equal((await scene()).items.length, 0, "删掉了");
    await p.locator("[data-undo-hint]").getByRole("button", { name: "撤销" }).click();
    await p.waitForFunction(() => !document.querySelector("[data-undo-hint]"));
    assert.equal((await waitScene((s) => s.items.length === 1, "撤销后元素回来")).items[0].id, id);

    // 粘贴分流：系统剪贴板里是 Mermaid → 成图
    const paste = async () => {
      await viewport.focus();
      await p.keyboard.press("ControlOrMeta+v");
    };
    await p.evaluate(() => navigator.clipboard.writeText("flowchart LR\n  甲 --> 乙"));
    await paste();
    let current = await waitScene((s) => s.items.length > 1, "Mermaid 粘成图");
    assert.ok(
      current.items.some((item) => item.raw_text === "甲"),
      "有甲",
    );
    assert.match(
      current.selection?.mermaid_source?.[1] ?? "",
      /flowchart LR/,
      "是代码生成的图，选中后带着源码",
    );

    // 缩进大纲 → 思维导图，落在可视区中心附近
    const page = current.page;
    await p.evaluate(() => navigator.clipboard.writeText("项目计划\n  需求\n    调研\n  设计"));
    const before = current.items.length;
    await paste();
    current = await waitScene((s) => s.items.length > before + 2, "大纲粘成思维导图");
    const topics = current.items.filter((item) => item.raw_text === "调研");
    assert.equal(topics.length, 1, "大纲成了思维导图");
    assert.match(current.selection?.mermaid_source?.[1] ?? "", /mindmap/, "带来源");
    // 默认视图整页适配，可视区中心就是页面中心：新图的中心落在那里（不是「落点被夹回页面」）
    const center = current.items
      .filter((item) => !current.items.slice(0, before).includes(item))
      .reduce(
        (box, item) => ({
          minX: Math.min(box.minX, item.x),
          minY: Math.min(box.minY, item.y),
          maxX: Math.max(box.maxX, item.x + item.width),
          maxY: Math.max(box.maxY, item.y + item.height),
        }),
        { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity },
      );
    assert.ok(
      Math.abs((center.minX + center.maxX) / 2 - page.width / 2) < 2 &&
        Math.abs((center.minY + center.maxY) / 2 - page.height / 2) < 2,
      `大纲落在可视区中心：${JSON.stringify(center)}`,
    );

    // 制表符表格 → 表格（单元格有文字、带表格归属）
    await p.evaluate(() => navigator.clipboard.writeText("名称\t数量\n甲\t1\n乙\t2"));
    const cells = (s) => s.items.filter((item) => item.table_cell).length;
    const cellsBefore = await cells(current);
    await paste();
    current = await waitScene((s) => cells(s) >= cellsBefore + 6, "制表符表格粘成表格");
    const table = current.items.filter((item) => item.table_cell).slice(-6);
    assert.ok(
      table.some((item) => item.raw_text === "名称") && table.some((item) => item.raw_text === "2"),
    );

    // 带图的网页：文字块与图片按先后落下，一步撤销
    await p.evaluate(async (dot) => {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob(["网页文字"], { type: "text/plain" }),
          "text/html": new Blob([`<p>网页文字</p><img src="data:image/png;base64,${dot}">`], {
            type: "text/html",
          }),
        }),
      ]);
    }, DOT);
    const images = (s) => s.items.filter((item) => item.kind === "image").length;
    const imagesBefore = await images(current);
    await paste();
    current = await waitScene((s) => images(s) === imagesBefore + 1, "带图网页粘进图片");
    assert.ok(
      current.items.some((item) => item.raw_text === "网页文字"),
      "文字块也在",
    );
    await call("undo", { zoom });
    assert.equal(await images(await scene()), imagesBefore, "一步撤销撤掉整块");

    // 「选择性粘贴」选纯文本：同样的 Mermaid 源码，粘成文本框
    await p.evaluate(() => navigator.clipboard.writeText("flowchart LR\n  丙 --> 丁"));
    await p.keyboard.press("ControlOrMeta+Alt+v");
    const dialog = p.getByRole("dialog", { name: "选择性粘贴" });
    await dialog.getByRole("option", { name: "无格式文本" }).click();
    await dialog.getByRole("button", { name: "确定" }).click();
    await p.waitForFunction(() => !document.querySelector('[role="dialog"][aria-modal="true"]'));
    const plain = await waitScene(
      (s) => s.items.some((item) => item.kind === "text" && item.raw_text?.startsWith("flowchart")),
      "纯文本粘成文本框",
    );
    assert.ok(!plain.items.some((item) => item.raw_text === "丙"), "没有成图");

    assert.deepEqual(errors, []);
  });
  console.log(
    "编辑手感：打字即编辑、空格平移、悬停卡片、撤销提示条、Mermaid / 大纲 / 表格 / 带图网页粘贴、纯文本选择性粘贴通过",
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
