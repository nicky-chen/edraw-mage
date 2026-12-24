// 多图映射与文档统计。只使用隔离数据库，坏文件和读取失败由测试主动注入。
import assert from "node:assert/strict";
import { readFileSync, mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const dir = mkdtempSync(join(tmpdir(), "em-image-batch-"));
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    const db = join(dir, lang + ".db");
    let saved;
    await withBridge(
      db,
      async (call, url) => {
        const run = (cmd, req = {}) => call(cmd, { ...req, zoom: 1 });
        if (lang !== "en") await useSvgFixture(call);
        const doc = await run("doc_new", { title: "Batch" });
        for (const x of [210, 310, 410]) {
          await run("image_insert", {
            x,
            y: 240,
            data_url:
              "data:image/png;base64," + readFileSync("src-tauri/icons/32x32.png", "base64"),
          });
        }
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: { width: lang === "zh" ? 1454 : 1100, height: 760 },
        });
        p.setDefaultTimeout(10000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        const b = (name, root = p) => root.getByRole("button", { name, exact: true });
        const act = async (cmd, fn) => {
          const [res] = await Promise.all([
            p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
            fn(),
          ]);
          return res;
        };
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        await p.locator("[data-canvas-viewport]").focus();
        await act("selection_all", () =>
          p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a"),
        );
        const before = await run("scene_get");
        const open = () => b(t.image.batchTitle).click();
        const dialog = p.getByRole("dialog", { name: t.image.batchTitle });
        const choose = async (index, file) => {
          const [picker] = await Promise.all([
            p.waitForEvent("filechooser"),
            b(t.image.choose, dialog).nth(index).click(),
          ]);
          await picker.setFiles(file);
          const name = typeof file === "string" ? file.split("/").at(-1) : file.name;
          await dialog.getByRole("listitem").nth(index).getByText(name, { exact: true }).waitFor();
        };
        const confirm = (n) => b(t.image.batchConfirm.replace("{{n}}", String(n)), dialog);
        await open();
        assert(await confirm(0).isDisabled());
        const icon = "src-tauri/icons/128x128.png";
        await choose(0, icon);
        await b(t.image.removeDraft, dialog).first().click();
        assert(await confirm(0).isDisabled());
        await choose(1, icon);
        await p.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        const same = async () => {
          const actual = await run("scene_get");
          for (const key of ["items", "page", "history", "selection"])
            assert.deepEqual(actual[key], before[key], key);
        };
        await same();
        await open();
        await choose(0, icon);
        await choose(2, { name: "bad.png", mimeType: "image/png", buffer: Buffer.from("broken") });
        await act("image_replace_batch", () => confirm(2).click());
        await dialog.getByRole("alert").waitFor();
        await same();
        await choose(2, "src-tauri/icons/128x128@2x.png");
        const res = await act("image_replace_batch", () => confirm(2).click());
        assert(res.ok(), await res.text());
        await dialog.waitFor({ state: "hidden" });
        saved = await res.json();
        assert.equal(saved.history.undo.length, before.history.undo.length + 1);
        assert.deepEqual(saved.selection.ids, before.selection.ids);
        for (const [i, width] of [128, 32, 256].entries()) {
          const item = saved.items[i];
          const old = before.items[i];
          assert.equal(item.href === old.href, i === 1);
          for (const field of ["x", "y", "width", "height", "rotation"])
            assert.equal(item[field], old[field]);
          assert.equal((await call("asset_get", { id: item.href.slice(6) })).width, width);
        }
        const undo = await act("undo", () => b(t.qat.undo).first().click());
        assert.deepEqual((await undo.json()).items, before.items);
        const redo = await act("redo", () => b(t.qat.redo).first().click());
        assert.deepEqual((await redo.json()).items, saved.items);
        const advanced = p.getByRole("tab", { name: t.tabs.advanced, exact: true });
        await b(t.qat.collapseRibbon).click();
        await advanced.click();
        const stats = p.getByRole("dialog", { name: t.shapeData.stats });
        let release;
        const hold = new Promise((done) => {
          release = done;
        });
        await p.route(
          "**/ipc/doc_stats",
          async (route) => {
            await hold;
            await route.fulfill({ status: 500, body: '{"message":"test failure"}' });
          },
          { times: 1 },
        );
        const trigger = b(t.ribbon.shapeStats);
        await trigger.focus();
        await trigger.press("Enter");
        await b(t.shapeData.summary, stats).click();
        await stats.getByRole("status").waitFor();
        assert.equal(await stats.getByRole("table").count(), 0);
        release();
        await stats.getByRole("alert").waitFor();
        assert.equal(await stats.getByRole("table").count(), 0);
        await b(t.shapeData.statsRetry, stats).click();
        await stats.getByRole("table").waitFor();
        assert.equal(await stats.getByRole("cell").last().innerText(), "3");
        await b(t.shapeData.detail, stats).click();
        await p.keyboard.press("Escape");
        await stats.waitFor({ state: "hidden" });
        assert(await trigger.evaluate((el) => el === document.activeElement));
        await p.keyboard.press("Escape");
        assert(await advanced.evaluate((el) => el === document.activeElement));
        assert(await b(t.qat.expandRibbon).isVisible());
        await advanced.click();
        await trigger.click();
        await stats.waitFor();
        await p.mouse.click(5, 5);
        await stats.waitFor({ state: "hidden" });
        assert(await trigger.isVisible());
        assert(await trigger.evaluate((el) => el === document.activeElement), "点击遮罩后回到统计按钮");
        await b(t.qat.expandRibbon).click();
        await trigger.click();
        await stats.waitFor();
        await p.keyboard.press("Escape");
        await stats.waitFor({ state: "hidden" });
        assert.deepEqual((await run("scene_get")).history, saved.history);
        assert.deepEqual(errors, []);
        await p.close();
      },
      undefined,
      90000,
    );
    await withBridge(db, async (call) => {
      const scene = await call("doc_restore", { zoom: 1 });
      assert.deepEqual(scene.items, saved.items);
      for (const item of scene.items)
        assert((await call("asset_get", { id: item.href.slice(6) })).data_url);
    });
    console.log(lang, "批量图片取消、坏文件、部分替换、整批撤销重做、统计失败和重试、重启通过");
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
