// 几何真值来自两个矩形的面积与三次贝塞尔曲线积分。SVG 经 librsvg 重绘，PDF 由 Poppler 直接解码。
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { withBridge } from "./bridge.mjs";

const run = (tool, args, input) => execFileSync(tool, args, { input, maxBuffer: 16000000 });
function raster(pdf) {
  const raw = run("pdftoppm", ["-singlefile", "-r", "144", "-"], pdf);
  const [, header, w, h] = raw.toString("ascii", 0, 48).match(/^(P6\s+(\d+)\s+(\d+)\s+255\s)/);
  const rgb = raw.subarray(header.length);
  assert.equal(rgb.length, 3 * w * h);
  // 白底、红色填充、蓝色描边，相邻像素的抗锯齿允许有差异。
  const mask = Buffer.alloc(w * h);
  for (let i = 0; i < mask.length; i++) {
    const [r, g, b] = [rgb[i * 3], rgb[i * 3 + 1], rgb[i * 3 + 2]];
    mask[i] = g > 160 ? 0 : r > b ? 1 : 2;
  }
  return { mask, at: (x, y) => mask[2 * y * w + 2 * x] };
}

await withBridge(":memory:", async (call) => {
  const cmd = (key, req = {}) => call(key, { zoom: 1, ...req });
  const check = async (name, area, probes) => {
    const svg = await cmd("export_svg", { transparent: false });
    const fromSvg = run("rsvg-convert", ["--format=pdf", "--dpi-x=72", "--dpi-y=72"], svg);
    const direct = await cmd("export_pdf");
    const [a, b] = [fromSvg, direct].map(raster);
    assert.equal(a.mask.length, b.mask.length);
    let delta = 0;
    for (let i = 0; i < a.mask.length; i++) if (a.mask[i] !== b.mask[i]) delta++;
    assert(delta / (4 * area) < 0.025, name + " pixel difference " + delta);
    for (const img of [a, b]) {
      for (const [x, y, expected] of probes)
        assert.equal(img.at(x, y), expected, [name, x, y].join(" "));
    }
    await cmd("element_style_set", { stroke: { width: 0 } });
    const flat = raster(await cmd("export_pdf"));
    const actual = flat.mask.reduce((sum, px) => sum + Number(px === 1), 0) / 4;
    assert(Math.abs(actual - area) < area * 0.015, name + " area " + actual + " expected " + area);
    console.log(name, "area", actual, "pixel difference", delta);
  };
  const style = () =>
    cmd("element_style_set", {
      fill: { kind: "solid", color: "#e01010" },
      stroke: { color: "#1030de", width: 4 },
    });
  for (const [operation, area] of Object.entries({
    union: 20000,
    intersect: 10000,
    combine: 10000,
    clip_top: 5000,
    clip_bottom: 5000,
    split: 20000,
    hole: 12000,
  })) {
    await cmd("doc_new", { title: operation });
    const rect = (x, y, width, height) =>
      cmd("element_insert", { shape: "rectangle", x, y, width, height, exact: true });
    await rect(60, 60, 150, 100);
    if (operation === "hole") await rect(100, 80, 60, 50);
    else await rect(110, 60, 150, 100);
    await cmd("selection_all");
    await cmd("arrange", {
      action: { kind: "boolean", operation: operation === "hole" ? "combine" : operation },
    });
    await style();
    const probes =
      operation === "hole"
        ? [
            [75, 90, 1],
            [125, 105, 0],
            [100, 105, 2],
            [60, 90, 2],
          ]
        : [
            [80, 110, +!["intersect", "clip_bottom"].includes(operation)],
            [145, 110, +["union", "intersect", "split"].includes(operation)],
            [230, 110, +!["intersect", "clip_top"].includes(operation)],
          ];
    await check(operation, area, probes);
  }
  // 交换绘制层级并逆序点选。剪掉哪一层、留下谁的样式只由绘制顺序决定。
  for (const reversed of [false, true]) {
    for (const hole of [false, true]) {
      await cmd("doc_new", { title: "direction" });
      const shapes = [
        { x: 60, y: 60, width: 150, height: 100, color: "#a03020" },
        { x: 110, y: 80, width: hole ? 60 : 150, height: 50, color: "#2050c0" },
      ];
      if (reversed) shapes.reverse();
      for (const { color, ...rect } of shapes) {
        await cmd("element_insert", { shape: "rectangle", exact: true, ...rect });
        await cmd("element_style_set", { fill: { kind: "solid", color } });
      }
      const before = await cmd("scene_get");
      const ids = before.items.map((item) => item.id).reverse();
      assert.notEqual(before.items[0].fill, before.items[1].fill);
      for (const [index, operation] of ["clip_top", "clip_bottom"].entries()) {
        const selected = await cmd("selection_set", { ids });
        const result = await cmd("arrange", { action: { kind: "boolean", operation } });
        const keep = before.items[index];
        if (hole && keep.width === 60) {
          assert.deepEqual(result.items, before.items);
          assert.deepEqual(result.history, selected.history);
          continue;
        }
        assert.equal(result.items.length, 1);
        assert.equal(result.items[0].fill, keep.fill);
        assert.equal(result.items[0].path.split("M").length - 1, hole ? 2 : 1);
        assert.equal(result.history.undo.length, before.history.undo.length + 1);
        assert.deepEqual((await cmd("undo")).items, before.items);
      }
    }
  }
  console.log("剪除两个方向、互换层级、样式继承、带孔、空结果与一步撤销通过");
  const scene = await cmd("doc_new", { title: "cubic" });
  await call("path_edit", {
    page_id: scene.page.id,
    id: null,
    commit: true,
    op: {
      kind: "draw",
      closed: true,
      nodes: [
        { point: { x: 60, y: 180 }, outgoing: { x: 60, y: 60 } },
        { point: { x: 260, y: 180 }, outgoing: { x: 260, y: 300 } },
        { point: { x: 260, y: 320 } },
        { point: { x: 60, y: 320 } },
      ],
    },
  });
  await style();
  await check("cubic", 200 * (140 + 0.6 * 120), [
    [160, 70, 0],
    [160, 90, 2],
    [160, 120, 1],
    [160, 320, 2],
  ]);
});
