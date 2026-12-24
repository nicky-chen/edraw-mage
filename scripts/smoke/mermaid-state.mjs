// 流程子图与复合状态从预览到可编辑容器。原生端点、层级、错误行和撤销都从真实命令回读。
import assert from "node:assert/strict";
import JSZip from "jszip";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const flow = process.env.EM_FLOW === "1";
const code = flow
  ? `flowchart LR
X --> g
subgraph g ["Services"]
  direction TB
  A --> h
  subgraph h[Cache]
    B --> C
  end
end
g --> Y
style g fill:#def,stroke:#036,font-size:18pt`
  : `stateDiagram-v2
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
        await dialog.getByRole("combobox").selectOption("1");
        for (const invalid of [
          "sequenceDiagram\nloop retry\nend",
          "sequenceDiagram\n->>B: bad",
          "sequenceDiagram\ndeactivate B",
        ]) {
          const rejected = await fire("mermaid_parse", () => input.fill(invalid));
          assert.equal(rejected.issues[0].line, 2);
          await dialog.getByRole("alert").waitFor();
          assert(await insert.isDisabled());
          await assert.rejects(call("mermaid_insert", { code: invalid, zoom: 1 }));
          const unchanged = await call("scene_get", { zoom: 1 });
          assert.deepEqual(unchanged.history, doc.history);
          assert.deepEqual(unchanged.items, []);
        }
        const branches = `sequenceDiagram
autonumber
par reserve
  critical stock
    A->>+B: save
  option retry
    Note left of A: wait
    activate B
    B-->>A: again
    deactivate B
  end
and cancel
  break timeout
    Note right of B: timeout
    B-->>-A: cancel
  end
end`;
        const sequence = await fire("mermaid_parse", () => input.fill(branches));
        assert.deepEqual(sequence.issues, []);
        const valid = await fire("mermaid_insert", () => insert.click());
        await dialog.waitFor({ state: "hidden" });
        const messageText = (s) =>
          s.items.filter((i) => i.kind === "connector").map((i) => i.raw_text);
        assert.deepEqual(messageText(sequence.preview), ["1. save", "2. again", "3. cancel"]);
        assert.deepEqual(messageText(valid), messageText(sequence.preview));
        const headers = valid.items.filter((i) => i.kind === "text");
        assert.equal(headers.length, 5);
        for (const header of headers) {
          assert.equal(header.text.length, 1, header.raw_text);
          for (const other of headers)
            if (other.id !== header.id)
              assert(header.y + header.height <= other.y || other.y + other.height <= header.y);
        }
        assert((await call("export_svg", {})).includes("3. cancel"));
        const bars = valid.items.filter((i) => i.kind === "shape" && i.width === 10);
        assert.equal(bars.length, 2);
        const actor = valid.items.find((i) => i.raw_text === "B");
        assert(actor.group_id);
        assert.equal(valid.items.filter((i) => i.group_id === actor.group_id).length, 4);
        for (const bar of bars) assert.equal(bar.group_id, actor.group_id);
        assert.equal(bars[1].x - bars[0].x, 5);
        await key("Escape", "selection_set");
        await p.getByRole("button", { name: t.status.fitWhole, exact: true }).click();
        if (gpu)
          await p
            .locator('canvas[data-native-canvas="gpu"][data-current="true"]')
            .waitFor({ timeout: 20000 });
        const [ax, ay] = await p.locator("[data-canvas=page]").evaluate((el, i) => {
          const q = new DOMPoint(i.x + i.width / 2, i.y + i.height / 2).matrixTransform(
            el.getScreenCTM(),
          );
          return [q.x, q.y];
        }, actor);
        await p.mouse.move(ax, ay);
        await p.mouse.down();
        await fire("gesture_begin", () => p.mouse.move(ax + 27, ay, { steps: 5 }));
        const shifted = await fire("gesture_end", () => p.mouse.up());
        const movedBy = (i) => shifted.items.find((j) => j.id === i.id).x - i.x;
        const shift = movedBy(actor);
        assert(shift > 4);
        for (const i of valid.items.filter((i) => i.kind !== "connector"))
          close(movedBy(i), i.group_id === actor.group_id ? shift : 0);
        for (const c of valid.items.filter((i) => i.kind === "connector")) {
          const updated = shifted.items.find((i) => i.id === c.id);
          close(updated.x + updated.width - c.x - c.width, shift);
        }
        assert.deepEqual((await key(mod + "+z", "undo")).items, valid.items);
        const undone = await key(mod + "+z", "undo");
        assert.equal(undone.items.length, 0);
        assert.equal(undone.history.redo.length, 2);
        // 再次预览（含语法错误）不得清掉刚插入时序图的重做。
        await p
          .getByRole("button", { name: /Mermaid/ })
          .first()
          .click();
        await dialog.getByRole("combobox").selectOption("3");
        await dialog.getByRole("img", { name: t.mermaid.preview }).waitFor();
        assert.equal(await input.inputValue(), t.mermaid.statesSample);
        assert.match(await input.inputValue(), / as Order \{/);
        await input.fill(
          flow ? code.replace("end\nend", "end") : code.replace("\n}\nActive", "\nActive"),
        );
        await dialog.getByRole("alert").getByRole("button").first().click();
        assert.equal(
          await input.evaluate((e) => e.value.slice(e.selectionStart, e.selectionEnd)),
          code.split("\n")[2],
        );
        assert(await insert.isDisabled());
        const parsed = await fire("mermaid_parse", () => input.fill(code));
        assert.deepEqual(parsed.issues, []);
        assert.equal(parsed.preview.items.length, flow ? 13 : 17);
        assert.deepEqual((await call("scene_get", { zoom: 1 })).history, undone.history);
        const inserted = await fire("mermaid_insert", () => insert.click());
        await dialog.waitFor({ state: "hidden" });
        assert.equal(inserted.history.undo.length, 1);
        assert.equal(inserted.history.redo.length, 0);
        const [outer, inner] = inserted.items.filter((i) => i.shape === "container");
        const byId = (s, id) => s.items.find((i) => i.id === id);
        assert(outer && inner);
        assert.equal(inserted.items.length, flow ? 13 : 17);
        assert.equal(inserted.items.filter((i) => i.kind === "connector").length, flow ? 4 : 6);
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
          const q = new DOMPoint(f.x + f.width - 4, f.y + f.height * 0.075).matrixTransform(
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
        assert(
          dx > 4 && dy > 4,
          JSON.stringify({
            dx,
            dy,
            selection: moved.selection?.ids,
            changed: moved.items
              .filter((i) => i.x !== byId(inserted, i.id)?.x)
              .map((i) => [i.shape, i.raw_text]),
          }),
        );
        for (const i of inserted.items.filter((i) => i.kind !== "connector")) {
          const inside =
            i.x >= outer.x &&
            i.x + i.width <= outer.x + outer.width &&
            i.y >= outer.y &&
            i.y + i.height <= outer.y + outer.height;
          close(byId(moved, i.id).x - i.x, inside ? dx : 0);
          close(byId(moved, i.id).y - i.y, inside ? dy : 0);
        }
        if (flow) {
          const [incoming, , , outgoing] = moved.items.filter((i) => i.kind === "connector");
          close(incoming.x + incoming.width, outer.x + dx);
          close(outgoing.x, outer.x + outer.width + dx);
          assert(!inserted.items.some((i) => ["g", "h"].includes(i.raw_text)));
        }
        assert.deepEqual((await key(mod + "+z", "undo")).items, inserted.items);
        const svg = (await call("export_svg", {})).toString();
        for (const text of flow ? ["Services", "Cache"] : ["Active processing", "Review", "Draft"])
          assert(svg.includes(text));
        const replacement = flow
          ? code.replace("Services", "Commerce")
          : code.replaceAll("Review", "Check");
        const openSource = async () => {
          await p
            .getByRole("button", { name: /Mermaid/ })
            .first()
            .click();
          await dialog.getByRole("button", { name: t.mermaid.readSource, exact: true }).click();
          assert.equal(await input.inputValue(), code);
          await dialog.getByRole("img", { name: t.mermaid.preview }).waitFor();
        };
        await openSource();
        const update = dialog.getByRole("button", { name: t.mermaid.update, exact: true });
        assert(await update.isDisabled());
        await fire("mermaid_parse", () => input.fill("bad syntax"));
        assert(await update.isDisabled());
        await dialog.getByRole("button", { name: t.common.cancel, exact: true }).click();
        assert.deepEqual((await call("scene_get", { zoom: 1 })).items, inserted.items);
        await openSource();
        await fire("mermaid_parse", () => input.fill(replacement));
        const updated = await fire("mermaid_insert", () => update.click());
        await dialog.waitFor({ state: "hidden" });
        assert.equal(updated.selection.mermaid_source[1], replacement);
        assert.equal(updated.items.length, inserted.items.length);
        assert.equal(updated.history.undo.length, 2);
        assert.deepEqual((await key(mod + "+z", "undo")).items, inserted.items);
        assert.deepEqual((await key(mod + "+Shift+z", "redo")).items, updated.items);
        const updatedSvg = (await call("export_svg", {})).toString();
        assert(updatedSvg.includes(flow ? "Commerce" : "Check"));
        await p
          .getByRole("button", { name: /Mermaid/ })
          .first()
          .click();
        await dialog.getByRole("button", { name: t.mermaid.readSource, exact: true }).click();
        assert.equal(await input.inputValue(), replacement);
        const copyButton = dialog.getByRole("button", { name: t.mermaid.copy, exact: true });
        const copy = await fire("mermaid_insert", () => copyButton.click());
        await dialog.waitFor({ state: "hidden" });
        assert.equal(copy.items.length, 2 * updated.items.length);
        assert.notEqual(copy.selection.mermaid_source[0], updated.selection.mermaid_source[0]);
        assert.equal(copy.selection.mermaid_source[1], replacement);
        assert.deepEqual((await key(mod + "+z", "undo")).items, updated.items);
        // 在同一份临时文档试验双向分支，撤销回原文档再重启。
        await p
          .getByRole("button", { name: /Mermaid/ })
          .first()
          .click();
        await dialog.getByRole("combobox").selectOption("5");
        await dialog.getByRole("img", { name: t.mermaid.preview }).waitFor();
        assert.equal(await input.inputValue(), t.mermaid.mindmapSample);
        const invalidTree = await fire("mermaid_parse", () => input.fill("mindmap\nroot\nsecond"));
        assert.equal(invalidTree.issues[0].line, 3);
        assert(await insert.isDisabled());
        const treePreview = await fire("mermaid_parse", () => input.fill(t.mermaid.mindmapSample));
        assert.deepEqual(treePreview.issues, []);
        assert.equal(treePreview.preview.items.length, 17);
        const map = await fire("mermaid_insert", () => insert.click());
        await dialog.waitFor({ state: "hidden" });
        assert.equal(map.selection.mermaid_source[1], t.mermaid.mindmapSample);
        const newItems = map.items.filter((i) => map.selection.ids.includes(i.id));
        const root = newItems[0];
        const links = newItems.filter((i) => i.kind === "connector");
        assert.equal(links.length, 8);
        assert(
          links.every(
            (i) =>
              i.connector_kind === "curved" && i.begin_arrow === "none" && i.end_arrow === "none",
          ),
        );
        assert(newItems[1].x > root.x && newItems[4].x < root.x);
        await key("Escape", "selection_set");
        await p.getByRole("button", { name: t.status.fitWhole, exact: true }).click();
        const [mx, my] = await paper.evaluate((el, f) => {
          const q = new DOMPoint(f.x + f.width / 2, f.y + f.height / 2).matrixTransform(
            el.getScreenCTM(),
          );
          return [q.x, q.y];
        }, root);
        await p.mouse.move(mx, my);
        await p.mouse.down();
        await fire("gesture_begin", () => p.mouse.move(mx + 24, my + 12, { steps: 6 }));
        const dragged = await fire("gesture_end", () => p.mouse.up());
        const shiftX = byId(dragged, root.id).x - root.x;
        assert(shiftX > 4);
        // 曲线控制点可越过端点，外接框边缘不是曲线起点。比较真正的 M 与 C 末点。
        const curveEnds = (i) => {
          const values = i.path.match(/-?\d+(?:\.\d+)?/g).map(Number);
          assert.equal(values.length, 8);
          return [i.x + values[0], i.y + values[1], i.x + values[6], i.y + values[7]];
        };
        const shiftY = byId(dragged, root.id).y - root.y;
        for (const link of links.slice(0, 3)) {
          const before = curveEnds(link),
            after = curveEnds(byId(dragged, link.id));
          for (const [idx, delta] of [shiftX, shiftY, 0, 0].entries())
            assert(
              Math.abs(after[idx] - before[idx] - delta) < 0.002,
              JSON.stringify({ before, after, idx, delta }),
            );
        }
        assert.deepEqual((await key(mod + "+z", "undo")).items, map.items);
        assert.deepEqual((await key(mod + "+z", "undo")).items, updated.items);
        assert.deepEqual(errors, []);
        await p.close();
        stable = updated;
      });
      await withBridge(db, async (call) => {
        const { scene } = await call("doc_open", { id: stable.doc.id, zoom: 1 });
        assert.deepEqual(scene.items, stable.items);
        for (const i of scene.items) {
          if (i.shape !== "container" && i.kind !== "connector") continue;
          const { selection } = await call("selection_set", { ids: [i.id], zoom: 1 });
          assert.deepEqual(selection.mermaid_source, stable.selection.mermaid_source);
          if (i.kind === "connector") assert.deepEqual(selection.bound_ends, [true, true]);
          else assert.equal(selection.bound_members, flow ? 3 : 4);
        }
        console.log(lang, gpu ? "GPU" : "SVG", flow ? "nested subgraphs OK" : "nested states OK");
      });
    }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}

// 六种语法在工程导入时都会换标识，来源和副本不得互相串用。
await withBridge(":memory:", async (call) => {
  const samples = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8")).mermaid;
  const run = (name, req = {}) => call(name, { zoom: 1, ...req });
  for (const code of [
    samples.sample,
    samples.sequenceSample,
    samples.classesSample,
    samples.statesSample,
    samples.entitiesSample,
    samples.mindmapSample,
  ]) {
    const { doc } = await run("doc_new", { title: "roundtrip" });
    const original = await run("mermaid_insert", { code });
    const archive = await call("project", { kind: "export", id: doc.id });
    const { scene } = await call("project", { kind: "import", data: archive.data });
    // 新增副本会改变避障路径，因此对比两次导出的原始图元、端点和折点。
    const originalElements = async () => {
      const saved = await call("project", { kind: "export", id: scene.doc.id });
      const zip = await JSZip.loadAsync(saved.data, { base64: true });
      const file = JSON.parse(await zip.file("document.json").async("string"));
      return file.pages[0].elements.filter((e) => e.base.mermaid?.owner === owner);
    };
    const target = await run("selection_set", { ids: [scene.items.at(-1).id] });
    assert.equal(target.selection.mermaid_source[1], code);
    const owner = target.selection.mermaid_source[0];
    assert.notEqual(original.selection.mermaid_source[0], owner);
    const before = await originalElements();
    assert.equal(before.length, scene.items.length);
    await run("selection_all");
    const cloned = await run("clipboard", { action: "duplicate" });
    const copyOwner = cloned.selection.mermaid_source[0];
    assert.notEqual(copyOwner, owner);
    const result = await run("mermaid_insert", { code: "graph LR\nA-->B", replace: copyOwner });
    assert.equal(result.items.length, scene.items.length + 3);
    assert.deepEqual(await originalElements(), before);
    const active = await run("selection_set", { ids: [owner] });
    assert.equal(active.selection.mermaid_source[1], code);
    await assert.rejects(run("mermaid_insert", { code, replace: copyOwner }));
    const corrected = code + "\n%% update";
    const updated = await run("mermaid_insert", { code: corrected, replace: owner });
    assert.equal(updated.selection.mermaid_source[1], corrected);
    assert.equal(updated.items.length, result.items.length);
    console.log(code.split("\n")[0], "archive, clone and replace OK");
  }
});
