import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { withBridge } from "./bridge.mjs";

// 逐对象验证场景选择和实际手势回滚，鼠标命中与浮条另由 catalog-workspaces 走浏览器测试。
const results = [];
await withBridge(
  ":memory:",
  async (call) => {
    const run = (name, params = {}) => call(name, { zoom: 1, ...params });
    const { categories } = await run("template_catalog");
    const seen = new Set();
    for (const group of categories.filter((g) => g.id !== "featured")) {
      for (const sub of group.subcategories.filter((g) => g.id !== "all")) {
        for (const { id: template } of sub.templates) {
          if (seen.has(template)) continue;
          seen.add(template);
          const original = await run("doc_new_from_template", { template });
          const items = new Map(original.items.map((i) => [i.id, i]));
          const row = {
            category: group.id,
            template,
            items: items.size,
            selected: 0,
            canceled: 0,
            moved: 0,
            pinned: 0,
            undone: 0,
            protected: 0,
          };
          results.push(row);
          for (const item of items.values()) {
            const selection = await run("selection_set", { ids: [item.id], nested: true });
            assert.deepEqual(selection.history.undo, original.history.undo, template);
            if (item.protection?.select) {
              assert(!selection.selection?.ids.includes(item.id));
              row.protected++;
              continue;
            }
            assert.deepEqual(selection.selection?.ids, [item.id], template + " " + item.id);
            row.selected++;
            const { x, y } = selection.selection.geometry.center;
            assert(Number.isFinite(x) && Number.isFinite(y));
            if (item.locked || item.protection?.x || item.protection?.y) {
              row.protected++;
              continue;
            }
            await run("gesture_begin", { kind: { kind: "move" }, x, y });
            const point = {
              x: x + 13,
              y: y + 9,
              shift: false,
              snap: false,
            };
            const frame = await run("gesture_update", point);
            const changed = frame.items.some(
              (e) => e.x !== items.get(e.id)?.x || e.y !== items.get(e.id)?.y,
            );
            if (changed) row.moved++;
            else {
              assert(
                item.kind === "connector" && selection.selection.bound_ends?.every(Boolean),
                template + " " + item.kind + " " + item.raw_text,
              );
              row.pinned++;
            }
            const restored = await run("gesture_cancel");
            assert.deepEqual(restored.items, original.items, template + " " + item.id);
            assert.deepEqual(restored.history, selection.history, template);
            row.canceled++;
            if (changed) {
              await run("gesture_begin", { kind: { kind: "move" }, x, y });
              const applied = await run("gesture_end", point);
              assert.equal(applied.history.undo.length, 1, template);
              const undone = await run("undo");
              assert.deepEqual(undone.items, original.items, template + " " + item.id);
              row.undone++;
            }
          }
          assert(row.items > 0);
          assert.equal(row.undone, row.moved);
          assert.equal(row.canceled + row.protected, row.items);
          await run("doc_close", { id: original.doc.id });
        }
      }
      console.log(group.id, results.length);
    }
  },
  undefined,
  360000,
);
assert(results.length > 0);
console.log(
  "Templates",
  results.length,
  Object.fromEntries(
    ["items", "selected", "canceled", "moved", "pinned", "undone", "protected"].map((k) => [
      k,
      results.reduce((n, r) => n + r[k], 0),
    ]),
  ),
);
if (process.env.EM_OBJECT_RESULTS)
  writeFileSync(process.env.EM_OBJECT_RESULTS, JSON.stringify(results, null, 2));
