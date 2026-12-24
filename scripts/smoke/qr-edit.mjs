import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-qr-"));
const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    for (const gpu of [false, true]) {
      const db = join(root, lang + gpu + ".db");
      let before, after;
      await withBridge(db, async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const { doc } = await call("doc_new", { title: "QR", zoom: 1 });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(8000);
        const load = async () => {
          await p.goto(url);
          await p.locator('[data-doc-id="' + doc.id + '"]').click();
        };
        await load();
        await p.getByRole("tab", { name: t.tabs.insert, exact: true }).click();
        const btn = (parent, name) => parent.getByRole("button", { name, exact: true });
        await btn(p, t.ribbon.qr).first().click();
        const dialog = p.getByRole("dialog");
        const input = dialog.locator("textarea");
        const preview = dialog.getByRole("img", { name: t.qrcode.preview });
        const rotation = dialog.getByRole("combobox", { name: t.qrSettings.rotate });
        await input.fill("初稿");
        await rotation.selectOption("90");
        await preview.waitFor();
        await btn(dialog, t.qrcode.insert).click();
        await dialog.waitFor({ state: "hidden" });
        const scene = () => call("scene_get", { zoom: 1 });
        before = await scene();
        const copy = await call("page", { action: { kind: "duplicate", index: 0 }, zoom: 1 });
        assert.notEqual(copy.items[0].id, before.items[0].id);
        assert.equal(copy.items[0].href, before.items[0].href);
        await load();
        const edit = async (expected) => {
          if (gpu)
            await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
          const [x, y] = await p.locator("[data-canvas=page]").evaluate((el, i) => {
            const pt = new DOMPoint(i.x + i.width / 2, i.y + i.height / 2).matrixTransform(
              el.getScreenCTM(),
            );
            return [pt.x, pt.y];
          }, copy.items[0]);
          await p.mouse.dblclick(x, y);
          await p.getByRole("dialog", { name: t.qrcode.edit }).waitFor();
          assert.equal(await input.inputValue(), expected);
          assert.equal(await rotation.inputValue(), "90");
        };
        await edit("初稿");
        await input.fill("取消");
        await p.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        const canceled = await scene();
        assert.deepEqual(canceled.items, copy.items);
        await edit("初稿");
        await input.fill("新内容");
        await preview.waitFor();
        await btn(dialog, t.common.apply).click();
        await dialog.waitFor({ state: "hidden" });
        after = await scene();
        assert.equal(after.history.undo.length, canceled.history.undo.length + 1);
        const original = copy.items[0],
          next = after.items[0];
        assert.notEqual(next.href, original.href);
        for (const k of ["id", "x", "y", "width", "height", "rotation"])
          assert.equal(next[k], original[k]);
        const key = async (cmd, s) => {
          const res = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
          await p.keyboard.press(s);
          return (await res).json();
        };
        assert.deepEqual((await key("undo", mod + "+z")).items, copy.items);
        assert.deepEqual((await key("redo", mod + "+Shift+z")).items, after.items);
        await p.close();
      });
      await withBridge(db, async (call) => {
        const restored = await call("doc_open", { id: before.doc.id, zoom: 1 });
        const at = (index) => call("page", { action: { kind: "switch", index }, zoom: 1 });
        assert.equal(restored.scene.pages.length, 2);
        assert.deepEqual((await at(0)).items, before.items);
        assert.deepEqual((await at(1)).items, after.items);
        const saved = await call("asset_get", { id: after.items[0].href.slice(6) });
        const svg = Buffer.from(saved.data_url.split(",")[1], "base64").toString();
        const meta = /<metadata id="local-qr-v1">([^<]+)</.exec(svg)[1];
        assert.equal(JSON.parse(Buffer.from(meta, "base64").toString()).fields.text, "新内容");
        console.log(
          lang,
          gpu ? "GPU" : "SVG",
          "QR edit, cancel, duplicate, undo/redo and restart OK",
        );
      });
    }
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
