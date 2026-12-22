import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { join } from "node:path";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const svg of [false, true])
    await withBridge(":memory:", async (call, url) => {
      if (svg) await useSvgFixture(call);
      const p = await browser.newPage({
        locale: "zh-CN",
        viewport: { width: svg ? 595 : 1454, height: svg ? 740 : 902 },
      });
      p.setDefaultTimeout(5500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      const doc = await call("doc_new_from_template", { template: "mind_tree", zoom: 1 });
      const state = () => call("scene_get", { zoom: 1 });
      const btn = (name) => p.getByRole("button", { name, exact: true }).first();
      const row = (name) => p.getByRole("treeitem", { name, exact: true });
      const selected = (name) => row(name).and(p.locator("[aria-selected=true]")).waitFor();
      const fire = async (cmd, act) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          act(),
        ]);
        assert(r.ok(), await r.text());
        return r.json();
      };
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await btn("大纲").click();
      await row("账号体系").click();
      await selected("账号体系");
      assert.equal(await p.getByRole("treeitem").count(), doc.outline.length);
      assert.deepEqual((await state()).history, doc.history);
      await p.keyboard.press("ArrowDown");
      await selected("注册登录");
      await p.keyboard.press("ArrowDown");
      await selected("权限管理");
      if (process.env.EM_SHOTS)
        await p.screenshot({
          path: join(process.env.EM_SHOTS, "outline-" + (svg ? "narrow" : "wide") + ".png"),
        });
      const pick = (s, name) => s.items.find((i) => i.raw_text === name).id;
      const parent = (s) => s.outline.find((r) => r.id === pick(s, "权限管理")).parent;
      const lower = await fire("arrange", () => p.keyboard.press("Alt+ArrowRight"));
      assert.equal(parent(lower), pick(doc, "注册登录"));
      await row("权限管理").and(p.locator('[aria-level="4"]')).waitFor();
      const raise = await fire("arrange", () => btn("提升一级").click());
      assert.equal(parent(raise), pick(doc, "账号体系"));
      await row("权限管理").and(p.locator('[aria-level="3"]')).waitFor();
      assert.equal(parent(await fire("undo", () => btn("撤销").click())), pick(doc, "注册登录"));
      assert.deepEqual((await fire("undo", () => btn("撤销").click())).items, doc.items);
      await row("账号体系").click();
      await selected("账号体系");
      const folded = await fire("arrange", () => p.keyboard.press("ArrowLeft"));
      await row("权限管理").waitFor({ state: "detached" });
      assert(!folded.items.some((i) => i.id === pick(doc, "权限管理")));
      await fire("arrange", () => btn("展开「账号体系」").click());
      await row("权限管理").waitFor();
      await row("权限管理").click();
      await selected("权限管理");
      await p.keyboard.press("Enter");
      const input = p.locator('[contenteditable="true"][role="textbox"]');
      await input.waitFor();
      if (svg) {
        const box = await input.boundingBox();
        assert(box.height >= 12 && box.x >= 0 && box.x + box.width <= 595, JSON.stringify(box));
      }
      await input.fill("权限校验");
      await fire("text_commit", () => input.blur());
      await row("权限校验").waitFor();
      await fire("undo", () => btn("撤销").click());
      await row("权限管理").waitFor();
      await row("账号体系").click();
      await selected("账号体系");
      await btn("子主题").click();
      await input.waitFor();
      assert.equal((await state()).outline.length, doc.outline.length + 1);
      await p.keyboard.press("Escape");
      await input.waitFor({ state: "hidden" });
      await fire("undo", () => btn("撤销").click());
      await row("账号体系").click();
      await selected("账号体系");
      await p.keyboard.press("Escape");
      assert(
        await p.locator("[data-canvas-viewport]").evaluate((e) => document.activeElement === e),
      );
      assert.deepEqual((await state()).items, doc.items);
      assert.deepEqual(errors, []);
      console.log(svg ? "SVG narrow" : "Native wide", "Outline passed");
      await p.close();
    });
} finally {
  await browser.close();
}
