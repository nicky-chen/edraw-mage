// 从工程包检查所有模板的副本。原页与副本除了内部标识和页名外应能逐字段对应。
import assert from "node:assert/strict";
import JSZip from "jszip";
import { withBridge } from "./bridge.mjs";

function checkCopy(original, copy, template) {
  assert.equal(original.elements.length, copy.elements.length, template);
  const ids = new Map();
  const link = (a, b) => {
    if (!a) return;
    assert(b && a !== b, template + " " + a);
    if (ids.has(a)) assert.equal(ids.get(a), b, template);
    ids.set(a, b);
  };
  link(original.id, copy.id);
  for (const [i, from] of original.elements.entries()) {
    const to = copy.elements[i];
    link(from.base.id, to.base.id);
    link(from.base.group_id, to.base.group_id);
    link(from.base.timeline?.series, to.base.timeline?.series);
    link(from.part?.series, to.part?.series);
  }
  assert.equal(new Set(ids.values()).size, ids.size);
  for (const id of ids.values()) assert(!ids.has(id));
  const expected = JSON.parse(JSON.stringify(original, (_, value) => ids.get(value) ?? value));
  expected.name = copy.name;
  assert.deepEqual(copy, expected, template);
}

await withBridge(
  ":memory:",
  async (call) => {
    const run = (cmd, args = {}) => call(cmd, { zoom: 1, ...args });
    const { categories } = await run("template_catalog");
    const seen = new Set();
    let count = 0;
    const actions = {};
    for (const cat of categories.filter((g) => g.id !== "featured")) {
      for (const sub of cat.subcategories.filter((s) => s.id !== "all")) {
        for (const { id: template } of sub.templates) {
          if (seen.has(template)) continue;
          seen.add(template);
          const original = await run("doc_new_from_template", { template });
          const copy = await run("page", { action: { kind: "duplicate", index: 0 } });
          const pages = async () => {
            const data = await call("project", { kind: "export", id: original.doc.id });
            const archive = await JSZip.loadAsync(data.data, { base64: true });
            return JSON.parse(await archive.file("document.json").async("string")).pages;
          };
          const [a, b] = await pages();
          checkCopy(a, b, template);
          count += a.elements.length;
          const select = (id) => run("selection_set", { ids: [id] });
          const arrange = (action) => run("arrange", { action });
          const items = copy.items;
          const bar = items.find((i) => i.task);
          const event = items.find((i) => i.timeline_field);
          const cell = items.find((i) => i.table_cell);
          const lane = items.find((i) => i.shape === "container");
          const title = items.find((i) => i.raw_text && i.kind !== "connector" && !i.locked);
          let changed, action;
          if (bar) {
            action = "task";
            await select(bar.id);
            changed = await arrange({
              kind: "task",
              id: bar.id,
              action: { kind: "name", value: "Task copy" },
            });
            assert.equal(changed.items.find((i) => i.id === bar.id).task.name, "Task copy");
          } else if (event) {
            action = "timeline";
            const { selection } = await select(event.id);
            const data = selection.timeline;
            assert(data?.rows.length, template);
            data.rows[0].event = "Copy";
            changed = await arrange({ kind: "timeline", data });
            assert(
              changed.items.some((i) => i.raw_text === "Copy"),
              template,
            );
          } else if (cell) {
            action = "cell";
            await select(cell.id);
            changed = await arrange({
              kind: "table",
              group: cell.group_id,
              action: { kind: "insert", column: false, index: 1 },
            });
            assert(changed.items.length > items.length, template);
          } else if (lane && sub.id === "swimlane") {
            action = "lane";
            await select(lane.id);
            changed = await arrange({ kind: "lane", action: { kind: "duplicate" } });
            assert(changed.items.length > items.length, template);
          } else {
            action = "title";
            assert(title, template);
            changed = await run("text_commit", { id: title.id, content: "Copy" });
            assert(
              changed.items.some((i) => i.raw_text === "Copy"),
              template,
            );
          }
          actions[action] = (actions[action] ?? 0) + 1;
          assert.equal(changed.history.undo.length, copy.history.undo.length + 1, template);
          assert.deepEqual((await pages())[0], a, template);
          assert.deepEqual((await run("undo")).items, items, template);
          assert.deepEqual((await run("redo")).items, changed.items, template);
          assert.deepEqual(
            (await run("page", { action: { kind: "switch", index: 0 } })).items,
            original.items,
            template,
          );
        }
      }
    }
    assert(seen.size >= 57);
    console.log(seen.size, count, actions);
  },
  undefined,
  120000,
);
