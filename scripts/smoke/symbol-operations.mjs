import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { withBridge } from "./bridge.mjs";

const rows = [];
const near = (a, b) => assert(Math.abs(a - b) < 0.01, a + " != " + b);
await withBridge(
  ":memory:",
  async (call) => {
    const run = (command, req = {}) => call(command, { zoom: 1, ...req });
    const arrange = (kind, fields = {}) => run("arrange", { action: { kind, ...fields } });
    const select = (...ids) => run("selection_set", { ids });
    const drag = async (kind, start, end, cancel = false) => {
      await run("gesture_begin", { kind, x: start.x, y: start.y });
      const frame = { ...end, shift: false, snap: false };
      await run("gesture_update", frame);
      return cancel ? run("gesture_cancel") : run("gesture_end", frame);
    };
    for (const group of await call("symbol_catalog")) {
      if (process.env.EM_SYMBOL_GROUP && !group.category.startsWith(process.env.EM_SYMBOL_GROUP)) continue;
      for (const symbol of group.symbols) {
        const { id: key, width, height, ports } = symbol;
        const row = { category: group.category, key, handles: 0, ports: 0, hits: 0, reconnected: 0, filled: symbol.filled };
        rows.push(row);
        try {
          const x = 230,
            y = 190;
          const doc = await run("doc_new");
          const base = await run("element_insert", {
            x,
            y,
            width,
            height,
            exact: true,
            ...(key.includes("/") ? { shape: "rectangle", stencil: key } : { shape: key }),
          });
          const [node] = base.items;
          const { id } = node;
          assert.equal(node.stencil ?? node.shape, key);
          assert(node.path && !/NaN|Infinity/.test(node.path));
          const { center, handles, rotate_handle } = base.selection.geometry;
          // 用实际绘出的轮廓起点做拾取。空心符号和开口线条不能假定中心有填充。
          const checkOutline = async (current) => {
            const item = current.items[0];
            // 长导轨旋转越过页顶时，自动扩页会整体平移图元。拾取使用变换后的选区中心。
            const { center } = current.selection.geometry;
            const first = /^M\s*([-+\d.eE]+)[,\s]+([-+\d.eE]+)/.exec(item.path);
            assert(first, item.path.slice(0, 40));
            const dx = (Number(first[1]) - item.width / 2) * (item.flip_h ? -1 : 1);
            const dy = (Number(first[2]) - item.height / 2) * (item.flip_v ? -1 : 1);
            const angle = item.rotation * Math.PI / 180;
            const pick = (x, y) => run("selection_pick", { x, y, additive: false });
            assert.equal((await pick(item.x - width - height, item.y - width - height)).selection, null);
            const hit = await pick(
              center.x + dx * Math.cos(angle) - dy * Math.sin(angle),
              center.y + dx * Math.sin(angle) + dy * Math.cos(angle),
            );
            assert.deepEqual(hit.selection?.ids, [id], key + " 轮廓拾取");
            assert.deepEqual(hit.history, current.history);
            row.hits++;
          };
          await checkOutline(base);
          const restore = async () => {
            assert.deepEqual((await run("undo")).items, base.items);
            await select(id);
          };
          const to = { x: center.x + 35, y: center.y + 17 };
          const canceled = await drag({ kind: "move" }, center, to, true);
          assert.deepEqual(canceled.items, base.items);
          assert.deepEqual(canceled.history, base.history);
          const moved = await drag({ kind: "move" }, center, to);
          near(moved.items[0].x, x + 35);
          near(moved.items[0].y, y + 17);
          await restore();
          assert.deepEqual((await run("redo")).items, moved.items);
          await restore();
          for (const h of handles) {
            const dx = h.handle.includes("e") ? 16 : h.handle.includes("w") ? -16 : 0;
            const dy = h.handle.includes("s") ? 14 : h.handle.includes("n") ? -14 : 0;
            const scaled = await drag({ kind: "resize", handle: h.handle }, h, {
              x: h.x + dx,
              y: h.y + dy,
            });
            near(scaled.items[0].width, node.width + Math.abs(dx));
            near(scaled.items[0].height, node.height + Math.abs(dy));
            await restore();
            row.handles++;
          }
          assert(row.handles >= 4);
          const rotated = await drag({ kind: "rotate" }, rotate_handle, {
            x: center.x + 100,
            y: center.y,
          });
          near(rotated.items[0].rotation, 90);
          await checkOutline(rotated);
          await restore();
          for (const horizontal of [true, false]) {
            const flipped = await arrange("flip", { horizontal });
            assert(flipped.items[0][horizontal ? "flip_h" : "flip_v"]);
            await checkOutline(flipped);
            await restore();
          }
          const label = await run("text_commit", { id, content: "图形 01" });
          assert.equal(label.items[0].raw_text, "图形 01");
          await restore();
          const styled = await run("element_style_set", {
            fill: { kind: "solid", color: "#aaccee", opacity: 1 },
            stroke: { color: "#224466", width: 3 },
          });
          assert.equal(styled.items[0].stroke.toLowerCase(), "#224466");
          near(styled.items[0].stroke_width, 3);
          if (symbol.filled) assert.equal(styled.items[0].fill.toLowerCase(), "#aaccee");
          await restore();
          const replacement = key === "rectangle" ? "ellipse" : "rectangle";
          assert.equal(
            (await arrange("replace_shape", { shape: replacement })).items[0].shape,
            replacement,
          );
          await restore();
          for (const action of ["duplicate", "paste"]) {
            if (action === "paste") await run("clipboard", { action: "copy" });
            const pair = await run("clipboard", { action });
            assert.equal(pair.items.length, 2);
            assert.equal(pair.items[1].path, node.path);
            assert.notEqual(pair.items[1].id, id);
            await select(...pair.items.map((i) => i.id));
            const grouped = await arrange("group");
            assert(
              grouped.items[0].group_id && grouped.items[0].group_id === grouped.items[1].group_id,
            );
            assert((await arrange("ungroup")).items.every((i) => !i.group_id));
            await run("undo");
            await run("undo");
            await restore();
          }
          const locked = await arrange("lock");
          assert(locked.items[0].locked);
          assert.deepEqual((await run("element_delete")).items, locked.items);
          await restore();
          assert.equal((await run("element_delete")).items.length, 0);
          await restore();
          const port = (kind, extra) => run("ports_edit", { action: { kind, id, ...extra } });
          assert.equal((await port("add", { point: center })).custom_ports.length, 1);
          near(
            (await port("move", { point: to, index: 0 })).custom_ports[0].x,
            // 自定义连接点在距边 1pt 内贴边，包括刚好 1pt。
            x + width - to.x <= 1 ? x + width : to.x,
          );
          assert.equal((await port("remove", { index: 0 })).custom_ports.length, 0);
          await run("undo");
          await run("undo");
          await restore();
          for (const [index, p] of ports.entries()) {
            const source = { x: x + p.x, y: y + p.y };
            const start = { kind: "port", element_id: id, port: { kind: "index", index } };
            // 自由端始终落在图形外。专业图形可比纸宽更长，固定终点可能落在自身端口上。
            const end = { x: x + width + 100, y: y + height + 60 };
            const line = await drag({ kind: "connect", start }, source, end);
            assert.equal(line.items.length, 2, key + " 端口 " + index);
            near(line.items[1].ends[1].x, end.x);
            near(line.items[1].ends[1].y, end.y);
            const tip = line.items[1].ends[0];
            near(tip.x, source.x);
            near(tip.y, source.y);
            await select(id);
            const replaced = await arrange("replace_shape", { shape: replacement });
            const newTip = replaced.items[1].ends[0];
            assert(replaced.glue_points.some(p => Math.hypot(p.x-newTip.x, p.y-newTip.y) < 0.01));
            const shifted = await drag({ kind: "move" }, center, to);
            near(shifted.items[1].ends[0].x, newTip.x + 35);
            near(shifted.items[1].ends[0].y, newTip.y + 17);
            assert.deepEqual(shifted.items[1].ends[1], line.items[1].ends[1]);
            assert.deepEqual((await run("undo")).items, replaced.items);
            const restored = await run("undo");
            assert.deepEqual(restored.items, line.items);
            assert.deepEqual(restored.selection.ids, [id]);
            assert.equal(replaced.history.undo[0].kind, "arrange.replace_shape");
            assert.equal(replaced.history.undo[0].count, 1);
            row.reconnected++;
            const attached = await drag({ kind: "move" }, center, to);
            near(attached.items[1].ends[0].x, tip.x + 35);
            near(attached.items[1].ends[0].y, tip.y + 17);
            assert.deepEqual(attached.items[1].ends[1], line.items[1].ends[1]);
            await run("undo");
            await restore();
            row.ports++;
          }
          assert(row.ports > 0);
          const svg = (await call("export_svg", {})).toString();
          assert(svg.includes("<svg") && svg.includes("<path") && !/NaN|Infinity/.test(svg));
          await run("doc_close", { id: doc.doc.id });
          const opened = await run("doc_open", { id: doc.doc.id });
          assert.deepEqual(opened.scene.items, base.items);
          await run("doc_close", { id: doc.doc.id });
          row.passed = true;
        } catch (e) {
          console.error("Symbol failed", key, row, e.message.slice(0, 480));
          throw e;
        }
      }
      console.log(group.category, group.symbols.length);
    }
  },
  "design/stencils",
  1800000,
);
assert(rows.length > 0);
console.log(
  "Symbols",
  rows.length,
  "outline hits",
  rows.reduce((a, b) => a + b.hits, 0),
  "reconnected",
  rows.reduce((a, b) => a + b.reconnected, 0),
  "handles",
  rows.reduce((a, b) => a + b.handles, 0),
  "ports",
  rows.reduce((a, b) => a + b.ports, 0),
);
if (process.env.EM_SYMBOL_RESULTS)
  writeFileSync(process.env.EM_SYMBOL_RESULTS, JSON.stringify(rows, null, 2));
