// cargo build && node scripts/smoke/export.mjs。需 Poppler 和 librsvg。
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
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
function pixels(pdf, dpi = 72) {
  const bytes = render("pdftoppm", ["-singlefile", "-gray", "-r", String(dpi), "-"], pdf);
  const [, header, width, height] = bytes
    .toString("ascii", 0, 40)
    .match(/^(P5\s+(\d+)\s+(\d+)\s+255\s)/);
  const image = bytes.subarray(header.length);
  assert.equal(image.length, Number(width) * Number(height));
  return image;
}
// 设置 EM_BROWSER 时从实际工具栏下载同一份 PDF，走后面相同的像素断言。
async function toolbarPdf(call, url, doc, probes) {
  if (!process.env.EM_BROWSER) return call("export_pdf");
  const { chromium, webkit } = await import("playwright-core");
  const browser = process.env.EM_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : await chromium.launch({ channel: process.env.EM_BROWSER });
  try {
    const page = await browser.newPage({
      viewport: { width: 1520, height: 1080 }, locale: "zh-CN", acceptDownloads: true,
    });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.goto(url);
    await page.locator('[data-doc-id="' + doc.id + '"]').click();
    const canvas = page.locator('canvas[data-native-canvas="gpu"][data-current="true"]');
    await canvas.waitFor();
    // 画布的透明像素按白纸合成，和下方解析文件时的取样口径相同。
    const samples = await canvas.evaluate((node, points) => {
      const m = document.querySelector('[data-canvas="page"]').getScreenCTM();
      const rect = node.getBoundingClientRect();
      const ctx = node.getContext("2d");
      return points.map(({ x, y }) => {
        const u = ((m.e + m.a * x - rect.left) * node.width) / rect.width;
        const v = ((m.f + m.d * y - rect.top) * node.height) / rect.height;
        const [red, , , alpha] = ctx.getImageData(Math.floor(u), Math.floor(v), 1, 1).data;
        return Math.round(255 - (255 - red) * (alpha / 255));
      });
    }, probes);
    probes.forEach(({ x, y, gray }, i) =>
      assert(Math.abs(samples[i] - gray) < 8, "画布灰阶 " + [x, y, samples[i], gray]),
    );
    await page.getByRole("button", { name: "导出", exact: true }).click();
    const [download] = await Promise.all([
      page.waitForEvent("download"),
      page.getByRole("menuitem", { name: "导出为PDF" }).click(),
    ]);
    assert(download.suggestedFilename().endsWith(".pdf"));
    assert.deepEqual(errors, []);
    return readFileSync(await download.path());
  } finally {
    await browser.close();
  }
}

const dir = mkdtempSync(join(tmpdir(), "em-render-"));
try {
  await withBridge(join(dir, "test.db"), async (call, url) => {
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
    // 一页覆盖整个图案目录。局部原点特意不与单元尺寸对齐，避免整页平铺误通过。
    const tiled = await call("doc_new", { title: "平铺与纹理" });
    const tiles = await call("fill_tile_catalog");
    assert.equal(tiles.length, 16);
    const samples = [];
    for (const [i, { kind, style }] of tiles.entries()) {
      const x = 37 + (i % 4) * 136;
      const y = 53 + Math.floor(i / 4) * 144;
      const shape = i === 8 ? "ellipse" : "rectangle";
      const scene = await call("element_insert", {
        shape, x, y, width: 104, height: 104, exact: true, zoom: 1,
      });
      await call("element_style_set", {
        fill: { kind, color: "#000000", tile: { style, background: "#cccccc" }, opacity: 0.5 },
        zoom: 1,
      });
      if (style === "diagonal")
        await call("arrange", { action: { kind: "flip", horizontal: true }, zoom: 1 });
      if (style === "horizontal")
        await call("arrange", { action: { kind: "set_rotation", degrees: 90 }, zoom: 1 });
      samples.push({ x, y, style, shape, width: scene.page.width });
    }
    const scale = 4;
    const pdfRaster = pixels(await toolbarPdf(call, url, tiled.doc, [
      { x: 37 + 52, y: 53 + 288 + 52, gray: 128 },
      { x: 37 + 56, y: 53 + 288 + 56, gray: 230 },
    ]), 72 * scale);
    const svgRaster = pixels(render("rsvg-convert", [
      "--format=pdf", "--dpi-x=72", "--dpi-y=72",
    ], await call("export_svg", {})), 72 * scale);
    assert.equal(pdfRaster.length, svgRaster.length);
    for (const { x, y, style, shape, width } of samples) {
      const at = (u, v) => (y * scale + v) * Math.ceil(width * scale) + x * scale + u;
      let dark = 0, light = 0, diff = 0, count = 0;
      for (let v = 20 * scale; v < 84 * scale; v++) {
        for (let u = 20 * scale; u < 84 * scale; u++) {
          const k = at(u, v);
          const pixel = pdfRaster[k];
          if (Math.abs(pixel - 128) < 5) dark++;
          if (Math.abs(pixel - 230) < 5) light++;
          diff += Math.abs(pixel - svgRaster[k]);
          count++;
        }
      }
      assert(dark > count * 0.01 && light > count * 0.05, style + " 前景或背景透明度异常 " + [dark, light]);
      assert(diff / count < 12, style + " 与 SVG 的平均灰阶偏差 " + diff / count);
      if (shape === "ellipse") assert.equal(pdfRaster[at(24, 24)], 255, "椭圆外不应有纹理");
    }
    // 渐变的透明端要露出下层，同色端点也能只改变透明度。旋转后沿纵轴取样。
    const gradient = await call("doc_new", { title: "旋转渐变" });
    await call("element_insert", {
      shape: "rectangle", x: 100, y: 100, width: 200, height: 100, exact: true, zoom: 1,
    });
    const faded = await call("element_style_set", {
      fill: { kind: "gradient", color: "#00000000", gradient: { to: "#000000ff", angle: 0 }, opacity: 0.5 },
      stroke: { color: "#000000ff", width: 12, line_gradient: { to: "#00000000", angle: 0 }, opacity: 0.75 },
      zoom: 1,
    });
    await call("arrange", { action: { kind: "set_rotation", degrees: 90 }, zoom: 1 });
    for (const pdf of [
      render("rsvg-convert", ["--format=pdf", "--dpi-x=72", "--dpi-y=72"], await call("export_svg", {})),
      await toolbarPdf(call, url, gradient.doc, [
        { x: 200, y: 70, gray: 242 },
        { x: 200, y: 150, gray: 191 },
        { x: 200, y: 230, gray: 140 },
        { x: 147, y: 150, gray: 159 },
      ]),
    ]) {
      const img = pixels(pdf);
      for (const y of [70, 150, 230]) {
        const t = (y - 50) / 200;
        const row = y * Math.ceil(faded.page.width);
        for (const [x, alpha] of [[200, t * 0.5], [147, (1 - t) * 0.75]]) {
          const expected = Math.round(255 * (1 - alpha));
          assert(Math.abs(img[row + x] - expected) <= 4,
            "渐变透明度 " + [x, y] + " 实际 " + img[row + x] + " 期望 " + expected);
        }
      }
    }
    // 旋转的内阴影只留在左内侧，外投影应柔化，透视阴影沿页面方向渐隐。
    const shadows = await call("doc_new", { title: "三种投影" });
    for (const [i, shadow_kind] of ["inner", "outer", "perspective"].entries()) {
      await call("element_insert", {
        shape: "rectangle", x: i === 2 ? 370 : 70 + 160 * i, y: 230, width: i === 2 ? 140 : 100, height: 100, exact: true, zoom: 1,
      });
      await call("element_style_set", {
        fill: { kind: "solid", color: "#ffffff" },
        stroke: { width: 0 },
        shadow: { kind: "set", shadow_kind, color: "#000000", opacity: 0.6,
          offset_x: i === 2 ? 0 : 20, offset_y: i === 2 ? 12 : 0, blur: i === 1 ? 10 : 0 },
        zoom: 1,
      });
      if (i === 2) await call("arrange", { action: { kind: "flip", horizontal: true }, zoom: 1 });
      if (i !== 1) await call("arrange", { action: { kind: "set_rotation", degrees: 90 }, zoom: 1 });
    }
    const picture = "data:image/png;base64," + readFileSync("src-tauri/icons/128x128.png", "base64");
    const inserted = await call("image_insert", { x: 280, y: 450, zoom: 1, data_url: picture });
    const href = inserted.items.find(item => item.kind === "image").href;
    await call("element_style_set", {
      shadow: { kind: "set", shadow_kind: "perspective", color: "#000000", opacity: 0.6,
        offset_x: 0, offset_y: 12, blur: 0 },
      zoom: 1,
    });
    const points = [
      { x: 78, y: 280, gray: 102 }, { x: 120, y: 280, gray: 255 },
      { x: 180, y: 280, gray: 255 }, { x: 340, y: 280, gray: 106 },
      { x: 440, y: 356, gray: 128 }, { x: 440, y: 380, gray: 230 },
      { x: 280, y: 504, gray: 128 }, { x: 280, y: 528, gray: 230 },
    ];
    const svg = (await call("export_svg", {})).toString();
    assert(svg.includes(href));
    for (const pdf of [
      await toolbarPdf(call, url, shadows.doc, points),
      render("rsvg-convert", ["--format=pdf", "--dpi-x=72", "--dpi-y=72"], Buffer.from(svg.replace(href, picture))),
    ]) {
      const shadowPixels = pixels(pdf);
      const atShadow = (x, y) => shadowPixels[y * Math.ceil(shadows.page.width) + x];
      for (const { x, y, gray } of points)
        assert(Math.abs(atShadow(x, y) - gray) <= 8, "阴影灰阶 " + [x, y, atShadow(x, y), gray]);
      const edge = [344, 347, 350, 353, 356].map(x => atShadow(x, 280));
      assert(edge.every((v, i) => !i || v > edge[i - 1] + 8), "外投影柔边 " + edge);
    }
    console.log(ids.size + " 个模板、PDF 中文、图文混排、三种背景、撤销重做、水印、渐变透明度、渐变细节线与 16 种图案纹理、三种阴影通过");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
