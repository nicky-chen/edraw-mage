// 复合状态从预览到可编辑容器。原生端点、层级、错误行和撤销都从真实命令回读。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const code = `stateDiagram-v2
[*] --> Active
state "Active processing" as Active {
  direction LR
  [*] --> Review
  state Review {
    direction TB
    [*] --> Draft
    Draft --> [*]
  }
  Review --> [*]
}
Active --> [*]`;
const dir = mkdtempSync(join(tmpdir(), "em-mermaid-state-"));
const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
const close = (a, b) => assert(Math.abs(a - b) < 1e-5, JSON.stringify([a, b]));
try {
  for (const lang of ["zh", "zh-TW", "en"])
    for (const gpu of [false, true]) {
      const db = join(dir, lang + gpu + ".db");
      const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      let stable;
      await withBridge(db, async (call, url) => {
        if (!gpu) await useSvgFixture(call);
        const doc = await call("doc_new", { title: "States", zoom: 1 });
        const p = await browser.newPage({
          locale: lang === "zh" ? "zh-CN" : lang,
          viewport: gpu ? { width: 1100, height: 700 } : { width: 1454, height: 902 },
        });
        p.setDefaultTimeout(10000);
        const errors = [];
        p.on("pageerror", (e) => errors.push(e.message));
        const fire = async (cmd, action) => {
          const response = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
          await action();
          const res = await response;
          assert(res.ok(), await res.text());
          return res.json();
        };
        const key = (s, cmd) => fire(cmd, () => p.keyboard.press(s));
        await p.goto(url);
        await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
        await p.getByRole("tab", { name: t.tabs.insert, exact: true }).click();
        await p
          .getByRole("button", { name: /Mermaid/ })
          .first()
          .click();
        const dialog = p.getByRole("dialog");
        const input = dialog.locator("textarea");
        const insert = dialog.getByRole("button", { name: t.mermaid.insert, exact: true });
        await dialog.getByRole("combobox").selectOption("3");
        await dialog.getByRole("img", { name: t.mermaid.preview }).waitFor();
        assert.equal(await input.inputValue(), t.mermaid.statesSample);
        assert.match(await input.inputValue(), / as Order \{/);
        await input.fill(code.replace("\n}\nActive", "\nActive"));
        await dialog.getByRole("alert").getByRole("button").first().click();
        assert.equal(
          await input.evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd)),
          code.split("\n")[2],
        );
        assert(await insert.isDisabled());
        const parsed = await fire("mermaid_parse", () => input.fill(code));
        assert.deepEqual(parsed.issues, []);
        assert.equal(parsed.preview.items.length, 17);
        assert.deepEqual((await call("scene_get", { zoom: 1 })).history, doc.history);
        const inserted = await fire("mermaid_insert", () => insert.click());
        await dialog.waitFor({ state: "hidden" });
        assert.equal(inserted.history.undo.length, 1);
        const [outer, inner] = inserted.items.filter((i) => i.shape === "container");
        const byId = (s, id) => s.items.find((i) => i.id === id);
        assert(outer && inner);
        assert.equal(inserted.items.length, 17);
        assert.equal(inserted.items.filter((i) => i.kind === "connector").length, 6);
        assert.equal((await key(mod + "+z", "undo")).items.length, 0);
        assert.deepEqual((await key(mod + "+Shift+z", "redo")).items, inserted.items);
        await key("Escape", "selection_set");
        await p.getByRole("button", { name: t.status.fitWhole, exact: true }).click();
        const paper = p.locator("[data-canvas=page]");
        if (gpu)
          await p
            .locator('canvas[data-native-canvas="gpu"][data-current="true"]')
            .waitFor({ timeout: 20000 });
        const [x, y] = await paper.evaluate((el, f) => {
          const q = new DOMPoint(f.x + f.width - 18, f.y + f.height * 0.075).matrixTransform(
            el.getScreenCTM(),
          );
          return [q.x, q.y];
        }, outer);
        const view = await p.locator("[data-canvas-viewport]").boundingBox();
        assert(x > view.x && x < view.x + view.width && y > view.y && y < view.y + view.height);
        await p.mouse.move(x, y);
        await p.mouse.down();
        await fire("gesture_begin", () => p.mouse.move(x + 23, y + 19, { steps: 5 }));
        const moved = await fire("gesture_end", () => p.mouse.up());
        const dx = byId(moved, outer.id).x - outer.x,
          dy = byId(moved, outer.id).y - outer.y;
        assert(dx > 4 && dy > 4);
        for (const i of inserted.items.filter((i) => i.kind !== "connector")) {
          const inside = i.y >= outer.y && i.y + i.height <= outer.y + outer.height;
          close(byId(moved, i.id).x - i.x, inside ? dx : 0);
          close(byId(moved, i.id).y - i.y, inside ? dy : 0);
        }
        assert.deepEqual((await key(mod + "+z", "undo")).items, inserted.items);
        const svg = (await call("export_svg", {})).toString();
        for (const text of ["Active processing", "Review", "Draft"]) assert(svg.includes(text));
        assert.deepEqual(errors, []);
        await p.close();
        stable = inserted;
      });
      await withBridge(db, async (call) => {
        const { scene } = await call("doc_open", { id: stable.doc.id, zoom: 1 });
        assert.deepEqual(scene.items, stable.items);
        for (const i of scene.items) {
          if (i.shape !== "container" && i.kind !== "connector") continue;
          const { selection } = await call("selection_set", { ids: [i.id], zoom: 1 });
          if (i.kind === "connector") assert.deepEqual(selection.bound_ends, [true, true]);
          else assert.equal(selection.bound_members, 4);
        }
        console.log(lang, gpu ? "GPU" : "SVG", "nested states OK");
      });
    }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
