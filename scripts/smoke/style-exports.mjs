import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import JSZip from "jszip";

const render = (name, args, input) =>
  execFileSync(name, args, { input, maxBuffer: 16 * 1024 * 1024 });
async function decode(ext, bytes) {
  if (ext === "pdf") return render("pdftoppm", ["-singlefile", "-png", "-r", "144", "-"], bytes);
  if (ext === "html") {
    const svg = decodeURIComponent(
      bytes.toString().match(/data:image\/svg\+xml;charset=utf-8,([^"]+)/)[1],
    );
    // 网页内嵌 SVG 仍使用画布坐标，无单位长度按两倍像素采样。
    assert(!svg.includes("asset:"));
    return render("rsvg-convert", ["--zoom=2"], Buffer.from(svg));
  }
  if (ext === "svg") {
    assert(!bytes.includes("asset:"));
    // 独立文件的 pt 在 144 dpi 下已是两倍，不能再叠加 zoom。
    assert.match(bytes.toString(), /<svg\b[^>]*width="[\d.]+pt"[^>]*height="[\d.]+pt"/);
    return render("rsvg-convert", ["--dpi-x=144", "--dpi-y=144"], bytes);
  }
  if (["docx", "xlsx", "pptx", "vsdx"].includes(ext)) {
    const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
    const media = zip.file(/\/media\/.*\.png$/i);
    assert.equal(media.length, 1, ext);
    return media[0].async("nodebuffer");
  }
  if (ext === "emf") {
    assert.equal(bytes.readUInt32LE(40), 0x464d4520);
    const start = bytes.readUInt32LE(4);
    assert.equal(bytes.readUInt32LE(start), 81);
    const info = start + bytes.readUInt32LE(start + 48);
    const at = start + bytes.readUInt32LE(start + 56);
    const height = bytes.readInt32LE(info + 8),
      width = bytes.readInt32LE(info + 4);
    const pixels = bytes.subarray(at, at + 4 * width * height);
    assert.equal(pixels.length, 4 * width * height);
    return { pixels: pixels.toString("base64"), width, height };
  }
  return bytes;
}

// 同一组文档坐标取样，纸外留白和幻灯片的等比居中都不计入结果。
async function measure(p, source, page, screen) {
  return p.evaluate(
    async ({ image, page, screen }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 800;
      canvas.height = 620;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      ctx.fillStyle = "#fff";
      ctx.fillRect(0, 0, 800, 620);
      let img;
      if (typeof image === "string") {
        img = new Image();
        img.src = "data:image/" + (image.startsWith("/9j/") ? "jpeg" : "png") + ";base64," + image;
        await img.decode();
      } else {
        const { width, height } = image;
        img = document.createElement("canvas");
        img.width = width;
        img.height = height;
        const c = img.getContext("2d"),
          data = c.createImageData(width, height),
          raw = atob(image.pixels);
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const i = 4 * (y * width + x),
              j = 4 * ((height - 1 - y) * width + x);
            data.data[i] = raw.charCodeAt(j + 2);
            data.data[i + 1] = raw.charCodeAt(j + 1);
            data.data[i + 2] = raw.charCodeAt(j);
            data.data[i + 3] = 255;
          }
        c.putImageData(data, 0, 0);
      }
      const scale = screen?.scale ?? Math.min(img.width / page.width, img.height / page.height);
      const x = screen?.x ?? (img.width - page.width * scale) / 2,
        y = screen?.y ?? (img.height - page.height * scale) / 2;
      ctx.drawImage(
        img,
        x + 100 * scale,
        y + 275 * scale,
        400 * scale,
        310 * scale,
        0,
        0,
        800,
        620,
      );
      const at = (x, y, w, h) => ctx.getImageData((x - 100) * 2, (y - 275) * 2, w * 2, h * 2).data;
      function color(x, y) {
        const a = at(x - 2, y - 2, 4, 4);
        return [0, 1, 2].map((c) =>
          Math.round(a.reduce((n, v, i) => (i % 4 === c ? n + v : n), 0) / 64),
        );
      }
      function ink(x, y, w, h, threshold = 195) {
        const a = at(x, y, w, h);
        let l = w,
          r = -1,
          t = h,
          b = -1,
          n = 0;
        for (let i = 0; i < a.length; i += 4)
          if (a[i] < threshold && a[i + 1] < threshold) {
            const col = ((i / 4) % (2 * w)) / 2,
              row = Math.floor(i / 4 / (2 * w)) / 2;
            l = Math.min(l, col);
            r = Math.max(r, col);
            t = Math.min(t, row);
            b = Math.max(b, row);
            n++;
          }
        return [x + l, y + t, x + r, y + b, n];
      }
      return {
        size: [img.width, img.height],
        colors: [
          [135, 325],
          [203, 325],
          [290, 325],
          [157, 360],
          [345, 300],
          [265, 306],
          [391, 407],
        ].map(([x, y]) => color(x, y)),
        label: ink(128, 399, 78, 14, 140),
        start: ink(106, 481, 55, 58),
        end: ink(452, 487, 43, 46),
        circle: ink(438, 538, 61, 46),
        line: ink(245, 500, 105, 20),
      };
    },
    {
      image: Buffer.isBuffer(source) ? source.toString("base64") : source,
      page: { width: page.width, height: page.height },
      screen,
    },
  );
}

// 以已知的轮廓和 50% 阴影对白纸的合成结果为基准，防止所有格式一起退化。
function verify(ext, sample, base) {
  const colors = [
    [177, 110, 83],
    [186, 165, 87],
    [74, 129, 106],
    [127, 127, 127],
    [255, 255, 255],
    [74, 129, 106],
    [86, 79, 233],
  ];
  for (const [i, rgb] of sample.colors.entries()) {
    for (const [j, channel] of rgb.entries()) {
      assert(Math.abs(channel - colors[i][j]) <= 8, ext + " 色样 " + i + " " + rgb);
      if (base)
        assert(Math.abs(channel - base.colors[i][j]) <= 9, ext + " 与画布色差 " + i + " " + rgb);
    }
  }
  const boxes = {
    label: [157, 403, 181, 410],
    start: [118.5, 505, 160.5, 515],
    end: [452, 506.5, 481, 513],
    circle: [438, 548, 481.5, 571.5],
    line: [245, 508.5, 349.5, 511],
  };
  for (const [name, box] of Object.entries(boxes)) {
    const actual = sample[name];
    assert(actual[4] > 40, ext + " 缺失 " + name);
    const tolerance = name === "label" ? 3 : 1.5;
    for (const [i, edge] of box.entries()) {
      assert(Math.abs(actual[i] - edge) <= tolerance, ext + " " + name + " " + actual);
      if (base)
        assert(
          Math.abs(actual[i] - base[name][i]) <= tolerance,
          ext + " 与画布边界不符 " + name + " " + actual,
        );
    }
  }
}
export async function checkStyleExports(browser, call, url, t, scene, native, lang) {
  const p = await browser.newPage({
    locale: lang === "zh" ? "zh-CN" : lang,
    deviceScaleFactor: 2,
    viewport: { width: native ? 1100 : 1454, height: 902 },
    acceptDownloads: true,
  });
  p.setDefaultTimeout(10000);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  try {
    await p.goto(url);
    await p.locator('[data-doc-id="' + scene.doc.id + '"]').click();
    await p
      .locator(
        native
          ? 'canvas[data-native-canvas="gpu"][data-current="true"]'
          : "[data-canvas=content] [data-element-id]",
      )
      .first()
      .waitFor();
    await p.getByRole("button", { name: t.status.fitWhole, exact: true }).click();
    await p.waitForFunction(
      () => document.querySelector("[data-canvas=page]").getScreenCTM().a < 1.1,
    );
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    await p.mouse.move(0, 0);
    await p.evaluate(() => document.fonts.ready.then(() => true));
    // 启动壳开始淡出时已允许点击，此时取色还会混入白色遮罩。
    await p.locator("#startup").waitFor({ state: "detached" });
    const screen = await p.locator("[data-canvas=page]").evaluate((n) => {
      const m = n.getScreenCTM();
      const d = devicePixelRatio;
      return { x: m.e * d, y: m.f * d, scale: m.a * d };
    });
    const before = await call("scene_get", { zoom: 1 });
    const base = await measure(p, await p.screenshot(), scene.page, screen);
    verify("screen", base);
    const button = (name, parent = p) => parent.getByRole("button", { name, exact: true });
    for (const ext of ["png", "jpg", "pdf", "svg", "html", "docx", "xlsx", "vsdx", "pptx", "emf"]) {
      const image = ["png", "jpg"].includes(ext);
      const name = image
        ? t.qat.fileMenu.exportImage
        : ext === "pdf"
          ? t.qat.fileMenu.exportPdf
          : t.export[ext === "emf" ? "svg" : ext];
      await button(t.qat.export).click();
      const pending = p.waitForEvent("download");
      await p.getByRole("menuitem", { name, exact: true }).click();
      if (ext !== "pdf") {
        const dialog = p.getByRole("dialog");
        if (ext === "jpg" || ext === "emf")
          await dialog.getByRole("radio", { name: ext.toUpperCase(), exact: true }).click();
        await button(t.export.confirm, dialog).click();
        await dialog.waitFor({ state: "hidden" });
      }
      const download = await pending;
      assert(download.suggestedFilename().endsWith("." + ext));
      const data = readFileSync(await download.path());
      const rendered = await measure(p, await decode(ext, data), scene.page);
      assert.deepEqual(
        rendered.size,
        ext === "pptx" ? [1600, 900] : [scene.page.width * 2, scene.page.height * 2],
        ext,
      );
      verify(ext, rendered, base);
    }
    const after = await call("scene_get", { zoom: 1 });
    for (const key of ["page", "items", "selection", "history"])
      assert.deepEqual(after[key], before[key]);
    assert.deepEqual(errors, []);
  } finally {
    await p.close();
  }
}
