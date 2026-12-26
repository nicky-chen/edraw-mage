// 实测所有入口派发的任务、所需选区和关闭行为。这里不发生成请求，结果路径见 ai.mjs。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const pixel =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
try {
  for (const width of [1100, 1454])
    for (const lang of ["zh", "zh-TW", "en"]) {
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      await withBridge(":memory:", async (call, url) => {
        const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
        await useSvgFixture(call);
        const doc = await run("doc_new", { title: "AI 入口验收" });
        const x = doc.page.width / 2,
          y = doc.page.height / 2;
        const shape = await run("element_insert", {
          shape: "rectangle",
          x: x - 100,
          y: y - 30,
          width: 90,
          height: 60,
          exact: true,
        });
        const id = shape.selection.ids[0];
        await run("text_commit", { id, content: "示例" });
        const picture = await run("image_insert", { x: x + 60, y, data_url: pixel });
        const image = picture.selection.ids[0];
        await run("arrange", {
          action: { kind: "set_size", width: 80, height: 60, keep_ratio: false },
        });
        const before = await run("selection_set", { ids: [] });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width, height: 902 },
        });
        p.setDefaultTimeout(6500);
        const errors = [];
        const unexpected = [];
        p.on("pageerror", (error) => errors.push(error.message));
        p.on("request", (r) => {
          if (
            r.url().endsWith("/ipc/local_ai") &&
            ["start", "apply"].includes(r.postDataJSON()?.req?.kind)
          )
            unexpected.push(r.postDataJSON().req.kind);
        });
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        const panel = p.locator("[data-local-ai]");
        const ribbon = p.locator('[data-ribbon-tab="ai"]');
        const tools = p.locator("[data-selection-tools]");
        const button = (root, name) => root.getByRole("button", { name, exact: true });
        const task = (name) => button(ribbon, t.ai.task[name]);
        const figure = (id) => p.locator('[data-canvas="content"] [data-element-id="' + id + '"]');
        async function check(name) {
          await panel.locator("strong").filter({ hasText: t.ai.task[name] }).first().waitFor();
          assert.equal(await panel.locator("strong").first().textContent(), t.ai.task[name]);
        }
        const close = async () => {
          await button(panel, t.common.close).click();
          await panel.waitFor({ state: "detached" });
        };
        await figure(id).waitFor();
        const rail = p.getByRole("navigation", { name: t.rail.nav });
        await button(rail, t.rail.sticker).click();
        const stickers = p.locator('aside[data-pane="sticker"]');
        const generateSticker = button(stickers, t.rail.generateSticker);
        for (const keyword of ["", "Mt. Blue"]) {
          await stickers.getByRole("searchbox").fill(keyword);
          await generateSticker.click();
          await check("generate");
          assert.equal(
            await panel.locator("textarea").inputValue(),
            t.aiHome.chosen
              .replace("{{type}}", t.aiKind.sticker)
              .replace("{{prompt}}", keyword || t.aiSample.sticker),
          );
          assert(await generateSticker.isDisabled());
          await close();
          assert.equal(await stickers.getByRole("searchbox").inputValue(), keyword);
        }
        await button(rail, t.rail.symbols).click();
        await button(p, t.ai.symbol).click();
        await check("diagram");
        assert.equal(await panel.locator("textarea").inputValue(), t.ai.symbolPrompt);
        assert(await button(panel, t.ai.send).isDisabled());
        await panel.locator("textarea").press("Enter");
        assert(await button(panel, t.ai.configure).first().isEnabled());
        assert.equal(await p.getByRole("dialog").count(), 0);
        await close();
        await button(p, t.ribbon.openAssistant).click();
        await check("agent");
        for (const name of ["diagram", "generate", "analyze", "help"]) {
          await button(panel, t.ai.task[name]).click();
          await check(name);
          await button(panel, t.ai.back).click();
          await check("agent");
        }
        await close();
        await p.getByRole("tab", { name: t.tabs.ai, exact: true }).click();
        for (const name of ["rewrite", "cutout", "erase", "enhance"])
          assert(await task(name).isDisabled());
        const activate = async (name) => {
          await task(name).click();
          await check(name);
          await close();
        };
        for (const name of ["agent", "diagram", "generate", "analyze", "help", "ocr"])
          await activate(name);
        await p.locator("[data-canvas-viewport]").focus();
        await p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
        await button(tools, t.tabs.ai).click();
        await check("agent");
        await close();
        await p.locator("[data-canvas-viewport]").focus();
        await p.keyboard.press("Escape");
        await tools.waitFor({ state: "detached" });
        await figure(id).click();
        await activate("rewrite");
        const context = async (target, name, disabled) => {
          await figure(target).click({ button: "right" });
          const parent = p.locator('[data-menu-id="local-ai"]');
          await parent.hover();
          await parent.click();
          const item = (key) => p.locator('[data-menu-id="ai-' + key + '"]');
          assert.equal(await item(disabled).getAttribute("aria-disabled"), "true");
          await item(name).click();
          await check(name);
          await close();
        };
        await context(id, "rewrite", "cutout");
        await figure(image).click();
        for (const name of ["cutout", "erase", "enhance", "ocr"]) await activate(name);
        await context(image, "ocr", "rewrite");
        await button(ribbon, t.autoLayout.tidy).click();
        const layout = p.getByRole("dialog", { name: t.autoLayout.title });
        await layout.waitFor();
        await p.keyboard.press("Escape");
        await layout.waitFor({ state: "detached" });
        const after = await run("scene_get");
        assert.deepEqual(after.items, before.items);
        assert.deepEqual(after.history, before.history);
        assert.deepEqual(unexpected, []);
        assert.deepEqual(errors, []);
        await p.close();
        console.log(
          lang,
          width,
          "功能区十项、整理、助手面板、右键、图库及两个画布浮栏通过，未发生成或应用请求",
        );
      });
    }
} finally {
  await browser.close();
}
