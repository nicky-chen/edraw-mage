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
    // 8pt 图块覆盖整页超过 4096 次。相邻单元图案重复，禁止退化成拉伸。
    await call("doc_new", {});
    for (const data_url of [
      "data:image/gif;base64,R0lGODdhCAAIAIEAAP///wAAAAAAAAAAACwAAAAACAAIAAAIGwADCAwAoCCAgQQNIjR4cCDDhQodRhT4UGLBgAA7",
      "data:image/webp;base64,UklGRi4AAABXRUJQVlA4ICIAAACQAQCdASoIAAgAAAAAJaQAAp1HI1AA/v//xR1//78gAAAA",
      "data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/2wBDAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wgARCAAIAAgDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAL/xAAUAQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIQAxAAAAGQf//EABUQAQEAAAAAAAAAAAAAAAAAAAAI/9oACAEBAAEFAoYf/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPwF//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPwF//8QAFxAAAwEAAAAAAAAAAAAAAAAAAAeGxv/aAAgBAQAGPwJoxOuP/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPyEH/9oADAMBAAIAAwAAABAD/8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAwEBPxB//8QAFBEBAAAAAAAAAAAAAAAAAAAAAP/aAAgBAgEBPxB//8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA3/9k=",
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAGElEQVR4nGNkQAL///+Hs5mQJZDB4JQAADL4Aw1i3UAYAAAAAElFTkSuQmCC",
      "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI4IiBoZWlnaHQ9IjgiPjxyZWN0IHdpZHRoPSI0IiBoZWlnaHQ9IjgiLz48L3N2Zz4=",
    ]) {
      const asset = await call("asset_upload", { data_url });
      await call("page", {
        zoom: 1,
        action: {
          kind: "set_background_image",
          image: { asset_id: asset.id, fit: "tile", width: 8, height: 8 },
        },
      });
      const pdf = await call("export_pdf");
      assert(pdf.includes("/PatternType"), data_url.slice(0, 20));
      const p = pixels(pdf);
      for (const x of [1, 9, 241, 505])
        assert(p[x] < 75 && p[x + 4] > 185, [data_url.slice(0, 18), x, p[x], p[x + 4]].join(" "));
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
    // 单独导出带字的水平线，实际栅格化后检查字、留白和线身三个区域。
    await call("doc_new", {});
    const line = await call("connector_insert", {
      start: { x: 180, y: 350 },
      end: { x: 400, y: 350 },
      connector: "straight",
      zoom: 1,
    });
    await call("text_commit", { id: line.selection.ids[0], content: "Approved", zoom: 1 });
    for (const pdf of [
      await call("export_pdf"),
      render("rsvg-convert", ["--format=pdf", "--dpi-x=72", "--dpi-y=72"], await call("export_svg", {})),
    ]) {
      const raster = pixels(pdf);
      const stride = Math.ceil(line.page.width);
      const inkAt = (y) => raster.subarray(stride * y, stride * (y + 1)).some((v) => v < 240);
      assert(Array.from({ length: 30 }, (_, i) => 312 + i).some(inkAt), "标注文字缺失");
      assert(![344, 345, 346].some(inkAt), "横线与文字间没有留白");
      assert([349, 350].some(inkAt), "横线缺失");
    }
    await call("doc_new", {});
    await call("element_insert", { shape: "predefined_process", x: 100, y: 100, width: 200, height: 100, exact: true, zoom: 1 });
    await call("element_style_set", {
      stroke: { color: "#ff0000", width: 8, compound: "double", line_gradient: { to: "#0000ff", angle: 0 } },
      zoom: 1,
    });
    for (const pdf of [
      await call("export_pdf"),
      render("rsvg-convert", ["--format=pdf", "--dpi-x=72", "--dpi-y=72"], await call("export_svg", {})),
    ]) {
      const ppm = render("pdftoppm", ["-singlefile", "-r", "72", "-"], pdf);
      const [, header, width] = ppm.toString("ascii", 0, 40).match(/^(P6\s+(\d+)\s+\d+\s+255\s)/);
      const at = (x) => header.length + 3 * (Number(width) * 150 + x);
      // 两条分隔线分别在 15% 和 85% 处。内线要连续，不能跟随双线边框镂空。
      assert(ppm[at(130)] > 185 && ppm[at(130) + 2] < 70);
      assert(ppm[at(270) + 2] > 185 && ppm[at(270)] < 70);
    }
    console.log(ids.size + " 个模板、PDF 中文、图文混排、三种背景、撤销重做、水印和渐变细节线通过");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
