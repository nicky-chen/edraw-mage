// 大纲成图：缩进文本 → 思维导图。解析带预览与问题行号；插入一步撤销；按文本更新一张代码生成的图
// （中心不动、来源跟着新图走）；大纲面板的文本模式带出缩进好的大纲，改完点「更新这张图」。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-outline-text-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
const OUTLINE = "项目计划\n  需求\n    调研\n  设计\n";
const GROWN = "项目计划\n  需求\n    调研\n  设计\n  开发\n";
try {
  await withBridge(db, async (call, url) => {
    const title = "大纲成图";
    const doc = await call("doc_new_from_template", { template: "mind_plan", title, zoom });
    assert.equal(doc.doc.workspace?.category, "mindmap");

    // IPC：解析（不动文档）
    const parsed = await call("outline_parse", { text: OUTLINE });
    assert.deepEqual(parsed.issues, []);
    assert.equal(parsed.topics, 4);
    assert.equal(parsed.preview.items.length, 7, "四个主题三条线");
    const split = await call("outline_parse", { text: "甲\n乙\n" });
    assert.equal(split.preview ?? null, null);
    assert.equal(split.issues[0].line, 2);
    assert.match(split.issues[0].message, /只能有一个中心主题/);
    const wrapped = await call("outline_parse", { text: "甲\n乙\n", root: "计划" });
    assert.deepEqual(wrapped.issues, []);
    assert.equal(wrapped.topics, 3);

    // IPC：清掉模板自带的内容，按文本生成一张——它带着来源，大纲每一行都记着
    await call("selection_all", { zoom });
    await call("element_delete", { zoom });
    await call("outline_insert", { text: OUTLINE, zoom });
    const scene = () => call("scene_get", { zoom });
    const shapes = (s) => s.items.filter((item) => item.kind === "shape");
    const middle = (s) => {
      const xs = shapes(s);
      return [
        (Math.min(...xs.map((i) => i.x)) + Math.max(...xs.map((i) => i.x + i.width))) / 2,
        (Math.min(...xs.map((i) => i.y)) + Math.max(...xs.map((i) => i.y + i.height))) / 2,
      ];
    };
    const first = await scene();
    assert.equal(shapes(first).length, 4);
    const owner = first.outline[0].owner;
    assert.ok(owner, "大纲行带来源");
    assert.ok(first.outline.every((row) => row.owner === owner));
    // 按文本更新：多一个主题，整张图还在原处，来源换到新图上
    const before = middle(first);
    await call("outline_insert", { text: GROWN, replace: owner, zoom });
    const updated = await scene();
    assert.equal(shapes(updated).length, 5);
    assert.ok(
      Math.abs(middle(updated)[0] - before[0]) < 1 && Math.abs(middle(updated)[1] - before[1]) < 1,
      `${before} → ${middle(updated)}`,
    );
    const nextOwner = updated.outline[0].owner;
    assert.ok(nextOwner && nextOwner !== owner, "来源跟着新图走");
    // 两个中心主题：整张不插，报出第一条的行号；来源不在这一页上也明说
    await assert.rejects(call("outline_insert", { text: "甲\n乙\n", zoom }), /第 2 行/);
    await assert.rejects(call("outline_insert", { text: OUTLINE, replace: "nope", zoom }), /nope/);
    await call("undo", { zoom });
    assert.equal(shapes(await scene()).length, 4, "一步撤销");

    // 界面：大纲面板切成文本模式
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(6000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: title, exact: true }).click();
    await p.getByRole("button", { name: "大纲", exact: true }).first().click();
    const pane = p.locator('aside[aria-label="大纲"]');
    await pane.waitFor();
    await pane.getByRole("button", { name: "文本", exact: true }).click();
    const area = pane.getByRole("textbox", { name: "大纲文本" });
    await area.waitFor();
    const draft = await area.inputValue();
    assert.match(draft, /^项目计划\n  需求\n    调研\n  设计$/, draft);
    await pane.getByRole("img", { name: "大纲预览" }).waitFor();
    const update = pane.getByRole("button", { name: "更新这张图", exact: true });
    await update.waitFor();
    // 多写一个主题再更新：图形多一个，面板回到结构模式
    await area.fill(`${draft}\n  开发`);
    await p.waitForFunction(
      () => !document.querySelector("[data-outline-text] button")?.hasAttribute("disabled"),
    );
    const replaced = p.waitForResponse((r) => r.url().endsWith("/ipc/outline_insert"), { timeout: 6000 });
    await update.click();
    assert.equal(shapes(await (await replaced).json()).length, 5);
    await area.waitFor({ state: "detached" });
    assert.equal(shapes(await scene()).length, 5);
    // Tab 在文本里缩进两格
    await pane.getByRole("button", { name: "文本", exact: true }).click();
    await area.waitFor();
    const prior = await area.inputValue();
    await area.evaluate((el) => el.setSelectionRange(el.value.length, el.value.length));
    await area.press("Enter");
    await area.press("Tab");
    assert.equal(await area.inputValue(), `${prior}\n  `, "回车另起一行，Tab 缩进两格");
    assert.deepEqual(errors, []);
  });
  console.log("大纲成图：解析预览与问题行号、插入一步撤销、按文本更新（中心不动、来源跟着走）、面板文本模式通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
