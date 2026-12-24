// 固定工程逐页运行五种布局。预览不能写入，应用和撤销必须与预览一致。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import JSZip from "jszip";
import { withBridge } from "./bridge.mjs";

await withBridge(
  ":memory:",
  async (call) => {
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const savedPage = async (id) => {
      const archive = await call("project", { kind: "export", id });
      const zip = await JSZip.loadAsync(archive.data, { base64: true });
      const doc = JSON.parse(await zip.file("document.json").async("string"));
      return doc.pages[doc.active_page];
    };
    const check = async (before, plan, tag) => {
      const original = await savedPage(before.doc.id);
      const preview = await call("layout_preview", plan);
      const cancelled = await run("scene_get");
      for (const key of ["items", "history", "selection", "page"])
        assert.deepEqual(cancelled[key], before[key], tag + " cancel " + key);
      const after = await run("arrange", { action: { kind: "auto_layout", plan } });
      assert.deepEqual(after.items, preview.page.items, tag + " preview");
      assert.equal(after.items.length, before.items.length);
      const offsets = new Map();
      for (const [index, item] of after.items.entries()) {
        const orig = before.items[index];
        for (const key of [
          "id",
          "group_id",
          "kind",
          "raw_text",
          "shape",
          "stencil",
          "connector_kind",
          "avoid",
          "begin_arrow",
          "end_arrow",
          "href",
          "layer_id",
        ])
          assert.deepEqual(item[key], orig[key], tag + " " + key);
        if (orig.locked || orig.layer_locked || orig.protection?.x || orig.protection?.y)
          assert.deepEqual(item, orig, tag + " protected");
        if (item.group_id) {
          const delta = [item.x - orig.x, item.y - orig.y];
          const ref = offsets.get(item.group_id) ?? delta;
          assert(
            delta.every((v, i) => Math.abs(v - ref[i]) < 1e-5),
            tag + " relative offset",
          );
          offsets.set(item.group_id, delta);
          if (item.kind === "connector") assert.equal(item.path, orig.path, tag + " bends");
        }
      }
      const saved = await savedPage(after.doc.id);
      assert.equal(saved.id, original.id);
      assert.deepEqual(saved.layers, original.layers);
      const byId = new Map(saved.elements.map((e) => [e.base.id, e]));
      for (const old of original.elements) {
        const next = byId.get(old.base.id);
        assert.equal(next.base.layer_id, old.base.layer_id);
        assert.equal(next.base.container_id, old.base.container_id);
        assert.deepEqual(next.ports, old.ports);
        if (old.type !== "connector") continue;
        const line = (s) => s.items.find((e) => e.id === old.base.id);
        for (const [i, key] of ["start", "end"].entries()) {
          const endpoint = old[key];
          if (endpoint.kind !== "port") continue;
          assert.deepEqual(next[key], endpoint, tag + " port reference");
          if (!line(before) || endpoint.port.kind === "auto") continue;
          const from = original.elements.find((e) => e.base.id === endpoint.element_id);
          const to = byId.get(endpoint.element_id);
          for (const axis of ["x", "y"]) {
            const delta = line(after).ends[i][axis] - line(before).ends[i][axis];
            assert(Math.abs(delta - (to.base[axis] - from.base[axis])) < 1e-5, tag + " " + key);
          }
        }
        const delta = offsets.get(old.base.group_id) ?? [0, 0];
        assert.equal(next.waypoints.length, old.waypoints.length);
        for (const [index, point] of old.waypoints.entries()) {
          for (const [i, axis] of ["x", "y"].entries())
            assert(
              Math.abs(next.waypoints[index][axis] - point[axis] - delta[i]) < 1e-5,
              tag + " waypoint",
            );
        }
      }
      if (!preview.count) {
        assert.deepEqual(after.items, before.items);
        assert.deepEqual(after.history, before.history);
        return 0;
      }
      assert.equal(after.history.undo.length, before.history.undo.length + 1);
      assert.deepEqual((await run("undo")).items, before.items, tag + " undo");
      assert.deepEqual((await run("redo")).items, after.items, tag + " redo");
      assert.deepEqual((await run("undo")).items, before.items);
      return 1;
    };
    for (const name of ["flow", "layers", "bpmn", "images", "nested"]) {
      const data = readFileSync(
        "src-tauri/src/engine/drawio/fixtures/" + name + ".drawio",
        "base64",
      );
      const { scene } = await call("project", { kind: "import", data });
      for (let i = 0; i < scene.pages.length; i++) {
        if (i) await run("page", { action: { kind: "switch", index: i } });
        const tag = name + "/" + i;
        let moves = 0;
        for (const mode of ["tree_down", "tree_right", "layered", "circle", "grid"]) {
          moves += await check(await run("scene_get"), { mode, gap: 32 }, tag + " " + mode);
        }
        // 单个组合、锁定图层没有足够的可排单元，再加两个独立对象验证它们与原内容的相互影响。
        if (!moves) {
          for (const x of [45, 220])
            await run("element_insert", {
              shape: "rectangle",
              x,
              y: 310,
              width: 70,
              height: 32,
              exact: true,
            });
          await run("selection_set", { ids: [] });
          for (const mode of ["tree_down", "tree_right", "layered", "circle", "grid"]) {
            moves += await check(
              await run("scene_get"),
              { mode, gap: 32 },
              tag + " extended " + mode,
            );
          }
          assert(moves > 0, tag);
        }
        console.log(tag, moves, "changed layouts OK");
      }
    }
  },
  undefined,
  120000,
);
