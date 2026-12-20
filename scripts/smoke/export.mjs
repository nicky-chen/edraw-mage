// cargo build && node scripts/smoke/export.mjs。需 Poppler 和 librsvg。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

function render(tool, args, input) {
  const result = spawnSync(tool, args, { input, maxBuffer: 16000000 });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr.toString());
  assert.equal(result.stderr.length, 0, result.stderr.toString());
  return result.stdout;
}
function pixels(pdf) {
  const bytes = render("pdftoppm", ["-singlefile", "-gray", "-r", "72", "-"], pdf);
  const [, header, width, height] = bytes
    .toString("ascii", 0, 40)
    .match(/^(P5\s+(\d+)\s+(\d+)\s+255\s)/);
  const image = bytes.subarray(header.length);
  assert.equal(image.length, Number(width) * Number(height));
  return image;
}
const dir = mkdtempSync(join(tmpdir(), "em-render-"));
try {
  await withBridge(join(dir, "test.db"), async (call) => {
    const catalog = await call("template_catalog", { zoom: 1 });
    const ids = new Set(
      catalog.categories.flatMap((c) =>
        c.subcategories.flatMap((g) => g.templates.map((t) => t.id)),
      ),
    );
    assert(ids.size >= 46);
    for (const template of ids) {
      const scene = await call("doc_new_from_template", { template, zoom: 1 });
      const svg = (await call("export_svg", {})).toString();
      const lineCount = scene.items.reduce((n, i) => n + i.text.length, 0);
      assert((svg.match(/text-anchor="start"/g) || []).length >= lineCount, template);
      assert(!/text-anchor="(middle|end)"/.test(svg), template);
    }
    await call("doc_new_from_template", { template: "order", zoom: 1 });
    const order = await call("export_pdf");
    const img = pixels(order);
    // 取长标签所在矩形的内部像素，避开轮廓与连线。没有字时全是浅蓝色。
    let ink = 0;
    for (let y = 325; y < 385; y++)
      for (let x = 355; x < 514; x++) if (img[595 * y + x] < 140) ink++;
    assert(ink > 100, "PDF 文字缺失");
    const a = await call("asset_upload", {
      data_url:
        "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    });
    for (const fit of ["stretch", "center", "tile"]) {
      const image = { asset_id: a.id, fit, width: 60, height: 45 };
      await call("page", { zoom: 1, action: { kind: "set_background_image", image } });
      assert((await call("export_svg", {})).includes("asset:" + a.id));
      const pdf = await call("export_pdf");
      assert(pdf.includes("/Image") && pdf.includes("/G0 "));
      pixels(pdf);
      assert.equal((await call("undo", { zoom: 1 })).page.background_image, null);
      assert.equal((await call("redo", { zoom: 1 })).page.background_image.fit, fit);
      await call("undo", { zoom: 1 });
    }
    await call("doc_new", {});
    await call("page", {
      zoom: 1,
      action: {
        kind: "set_watermark",
        watermark: {
          text: "CHECK",
          color: "#000000",
          opacity: 30,
          font_size: 56,
          rotation: 0,
          layout: "center",
        },
      },
    });
    for (const pdf of [
      await call("export_pdf"),
      render("rsvg-convert", ["--format=pdf"], await call("export_svg", {})),
    ]) {
      const min = pixels(pdf).reduce((a, b) => Math.min(a, b), 255);
      assert(Math.abs(min - 179) <= 3, "水印灰阶 " + min);
    }
    console.log(ids.size + " 个模板、PDF 中文、图文混排、三种背景、撤销重做和水印灰阶通过");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
