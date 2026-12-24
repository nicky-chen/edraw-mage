// 从各原始分类构造标准 mxGraph 命名空间，检查脱离外接图库的原生工程往返与缺包恢复。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

const packs = JSON.parse(readFileSync("src-tauri/src/engine/industry.json", "utf8"));
const names = packs.flatMap((pack) =>
  pack.stencils.map((s) => {
    const ns = pack.source.name.replace(/\.xml$/, "").replaceAll("/", ".");
    const id = s.id.slice(pack.source.id.slice("industry_".length).length + 1);
    return { name: "mxgraph." + ns + "." + id, key: pack.source.id + "/" + s.id };
  }),
);
const xml = (symbols) =>
  Buffer.from(
    '<mxGraphModel pageWidth="4000" pageHeight="6000"><root>' +
      symbols
        .map(
          ({ name }, i) =>
            '<mxCell id="s' +
            i +
            '" vertex="1" style="shape=' +
            name +
            ';"><mxGeometry x="' +
            (20 + 100 * (i % 38)) +
            '" y="' +
            (20 + 100 * Math.floor(i / 38)) +
            '" width="80" height="60"/></mxCell>',
        )
        .join("") +
      "</root></mxGraphModel>",
  ).toString("base64");
const dir = mkdtempSync(join(tmpdir(), "industry-import-"));
const db = join(dir, "links.db");
const external = join(dir, "stencils");
const resistor = packs.find((g) => g.source.id === "industry_electrical_resistors");
const check = (scene) => {
  assert.equal(scene.items.length, names.length);
  for (const [i, item] of scene.items.entries()) {
    assert.equal(item.stencil, names[i].key, names[i].name);
    assert(item.path && !/NaN|Infinity/.test(item.path));
  }
};
try {
  await withBridge(
    db,
    async (call) => {
      const result = await call("project", { kind: "import", data: xml(names) });
      check(result.scene);
      assert.deepEqual(result.warnings, []);
      const file = await call("project", { kind: "export", id: result.scene.doc.id });
      const copy = await call("project", { kind: "import", data: file.data });
      check(copy.scene);
      assert.deepEqual(copy.warnings, []);
      for (const [i, item] of copy.scene.items.entries()) {
        const original = result.scene.items[i];
        assert.notEqual(original.id, item.id);
        assert.equal(original.path, item.path);
        assert.equal(original.detail_path, item.detail_path);
      }
    },
    undefined,
    120000,
  );
  await withBridge(
    db,
    async (call) => {
      check(await call("doc_restore", { zoom: 1 }));
      await assert.rejects(call("stencil_import", { json: JSON.stringify(resistor) }));
      const externalPack = {
        ...resistor,
        source: { ...resistor.source, id: "electrical_resistors" },
      };
      assert((await call("stencil_import", { json: JSON.stringify(externalPack) })).persisted);
      const custom = await call("project", {
        kind: "import",
        data: xml([{ name: "mxgraph.electrical.resistors.resistor_1" }]),
      });
      assert.equal(
        custom.scene.items[0].stencil,
        "electrical_resistors/electrical_resistors_resistor_1",
      );
    },
    external,
    120000,
  );
  const restore = async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    const [s] = scene.items;
    assert.equal(s.stencil, "electrical_resistors/electrical_resistors_resistor_1");
    const current = await call("selection_set", { ids: [s.id], zoom: 1 });
    return current.glue_points.length;
  };
  await withBridge(db, async (call) => assert.equal(await restore(call), 4));
  await withBridge(db, async (call) => assert.equal(await restore(call), 2), external);
  console.log(names.length, "项 mxGraph 符号导入、工程往返、重启、外接库优先、缺包回退及恢复通过");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
