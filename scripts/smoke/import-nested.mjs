import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";

const file = "src-tauri/src/engine/drawio/fixtures/nested.drawio";
const xml = readFileSync(file, "utf8");
function check(scene) {
  assert.equal(scene.pages.length, 2);
  assert.deepEqual(
    scene.page.layers.map((l) => [l.name, l.locked]),
    [
      ["", false],
      ["受理流程", false],
      ["背景", true],
    ],
  );
  assert.equal(scene.items.length, 5);
  const [panel, port, line, target, icon] = scene.items;
  assert(panel.group_id && scene.items.slice(0, 4).every((i) => i.group_id === panel.group_id));
  assert.deepEqual([panel.x, panel.y, panel.raw_text], [105, 105, "受理\nA & B"]);
  assert.deepEqual([port.x, port.y, port.width, port.height], [234, 129, 12, 12]);
  assert.deepEqual([target.shape, target.raw_text], ["rectangle", "未知部件"]);
  assert.deepEqual(line.ends, [
    { x: 246, y: 135 },
    { x: 360, y: 210 },
  ]);
  assert.equal(line.connector_kind, "orthogonal");
  assert.equal(line.end_arrow, "open");
  assert.match(line.path, /^M0 0 L69 0 L69 75 L114 75/);
  assert(icon.layer_locked && icon.kind === "image");
  return icon.href;
}
const browser = await launchSmokeBrowser();
const tmp = mkdtempSync(join(tmpdir(), "em-nested-"));
try {
  for (const lang of ["zh", "zh-TW", "en"])
    for (const gpu of [false, true]) {
      const db = join(tmp, lang + gpu + ".db");
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      await withBridge(db, async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(10000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        p.on("request", (r) => {
          if (/^https?:/.test(r.url()) && !r.url().startsWith(url + "/")) errors.push(r.url());
        });
        await p.goto(url);
        const chooser = p.waitForEvent("filechooser");
        await p.getByRole("button", { name: t.start.import, exact: true }).first().click();
        const response = p.waitForResponse((r) => r.url().endsWith("/ipc/project"));
        await (await chooser).setFiles(file);
        const reply = await (await response).json();
        assert.deepEqual(reply.warnings, ["drawio:shape", "drawio:style"]);
        const prompt = p.getByRole("dialog", { name: t.project.notice });
        assert.equal(
          await prompt.getByRole("alert").innerText(),
          [t.project.warnings, t.project.drawioShape, t.project.drawioStyle].join(" "),
        );
        await p.keyboard.press("Escape");
        await prompt.waitFor({ state: "hidden" });
        await p
          .locator(
            gpu ? 'canvas[data-current="true"]' : '[data-canvas="content"] [data-element-id]',
          )
          .first()
          .waitFor();
        check(reply.scene);
        assert.deepEqual(errors, []);
        await p.close();
        const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
        const before = await run("selection_set", { ids: [reply.scene.items[0].id] });
        const moved = await run("arrange", { action: { kind: "nudge", dx: 12, dy: 8 } });
        assert.deepEqual(moved.items[2].ends, [
          { x: 258, y: 143 },
          { x: 372, y: 218 },
        ]);
        assert.equal(moved.items[2].path, before.items[2].path);
        assert.deepEqual(moved.items[4], before.items[4]);
        assert.equal(moved.history.undo.length, before.history.undo.length + 1);
        assert.deepEqual((await run("undo")).items, before.items);
        assert.deepEqual((await run("redo")).items, moved.items);
        const stable = await run("undo");
        const docs = await call("doc_list");
        // 第二页才出现错误，第一页已读到图片。失败不能换文档或破坏重做记录。
        for (const malformed of [
          xml.replace('id="memo"', 'id="icon"'),
          xml.replace('id="memo" parent="2"', 'id="memo" parent="memo"'),
          xml.replace('x="240"', 'x="NaN"'),
        ]) {
          assert.notEqual(malformed, xml);
          await assert.rejects(
            call("project", { kind: "import", data: Buffer.from(malformed).toString("base64") }),
            /"code":"invalid_input"/,
          );
          assert.deepEqual(await call("doc_list"), docs);
          const after = await run("scene_get");
          for (const k of ["doc", "pages", "page", "items", "selection", "history"])
            assert.deepEqual(after[k], stable[k], k);
        }
        const archive = await call("project", { kind: "export", id: stable.doc.id });
        const copy = await call("project", { kind: "import", data: archive.data });
        assert.deepEqual(copy.warnings, []);
        assert.notEqual(copy.scene.doc.id, stable.doc.id);
        assert.equal(check(copy.scene), check(stable));
      });
      await withBridge(db, async (call) => {
        const scene = await call("doc_restore", { zoom: 1 });
        const href = check(scene);
        const archive = await call("page", { action: { kind: "switch", index: 1 }, zoom: 1 });
        assert.equal(archive.items.length, 1);
        assert.equal(archive.items[0].href, href);
        assert.deepEqual(
          archive.page.layers.map((l) => [l.name, l.visible]),
          [
            ["", true],
            ["归档流程", true],
            ["备注", false],
          ],
        );
        const shown = await call("layer_set", {
          id: archive.page.layers[2].id,
          visible: true,
          zoom: 1,
        });
        assert.equal(shown.items.length, 3);
        assert.equal(shown.items[1].raw_text, "复核");
        assert.deepEqual(shown.items[2].ends, [
          { x: 84, y: 72 },
          { x: 180, y: 75 },
        ]);
        assert.deepEqual((await call("undo", { zoom: 1 })).items, archive.items);
        console.log(lang, gpu ? "GPU" : "SVG", "nested import and rollback OK");
      });
    }
} finally {
  await browser.close();
  rmSync(tmp, { recursive: true, force: true });
}
