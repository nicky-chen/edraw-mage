import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

// 用 Poppler 独立复核浏览器打印输出。纸张边界经 CSS 像素取整，允许 1pt 偏差。
function checkPaper(pdf) {
  const render = (tool, args) =>
    execFileSync(tool, [...args, "-"], { input: pdf, maxBuffer: 4000000 });
  const info = render("pdfinfo", ["-f", "1", "-l", "2"]).toString();
  assert.match(info, /Pages:\s+2\b/);
  const sizes = Array.from(info.matchAll(/Page\s+\d+ size:\s+([\d.]+) x ([\d.]+) pts/g));
  assert.equal(sizes.length, 2);
  for (const [i, [, w, h]] of sizes.entries()) {
    assert(Math.abs(Number(w) - (i ? 400 : 600)) < 1);
    assert(Math.abs(Number(h) - (i ? 600 : 400)) < 1);
    const ppm = render("pdftoppm", ["-singlefile", "-f", String(i + 1), "-r", "72"]);
    const [header, width] = ppm.toString("ascii", 0, 40).match(/^P6\s+(\d+)\s+\d+\s+255\s/);
    function color(x, y) {
      const offset = header.length + 3 * (y * Number(width) + x);
      return Array.from(ppm.subarray(offset, offset + 3));
    }
    if (i) {
      assert.deepEqual(color(380, 580), [34, 102, 187]);
    } else {
      const ink = (x, y, dx, dy) => {
        let count = 0;
        for (let a = x; a < x + dx; a++)
          for (let b = y; b < y + dy; b++) if (Math.min(...color(a, b)) < 245) count++;
        return count;
      };
      assert(ink(52, 102, 96, 96) > 500, "图标");
      assert(ink(210, 170, 180, 60) > 100, "水印");
    }
  }
}

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      await useSvgFixture(call);
      const initial = await run("doc_new", { title: "Print" });
      const page = (kind, props) => run("page", { action: { kind, ...props } });
      await page("resize", { width: 600, height: 400 });
      await page("set_watermark", {
        watermark: {
          text: "PROOF",
          color: "#000000",
          opacity: 30,
          font_size: 48,
          rotation: 0,
          layout: "center",
        },
      });
      const data_url =
        "data:image/png;base64," + readFileSync("src-tauri/icons/128x128.png", "base64");
      await run("image_insert", { x: 100, y: 150, data_url });
      await page("add");
      await page("resize", { width: 450, height: 450 });
      await page("add");
      await page("resize", { width: 400, height: 600 });
      await page("background", { color: "#2266bb" });
      await run("element_insert", {
        shape: "ellipse",
        x: 240,
        y: 150,
        width: 60,
        height: 60,
        exact: true,
      });
      await run("layer_set", { printable: false });
      await run("layer_add", { name: "Ink" });
      const rect = await run("element_insert", {
        shape: "rectangle",
        x: 100,
        y: 120,
        width: 90,
        height: 60,
        exact: true,
      });
      const shape = rect.selection.ids[0];
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: lang === "zh" ? 1454 : 1100, height: 902 },
      });
      p.setDefaultTimeout(9000);
      // 拦截系统打印，记录调用瞬间的打印树。保留副本供浏览器自身排版 PDF，绝不发送到打印机。
      await p.addInitScript(() => {
        window.jobs = [];
        window.print = () => {
          const root = document.querySelector("[data-print-root]");
          window.printCopy = root.cloneNode(true);
          window.jobs.push(
            Array.from(root.querySelectorAll("[data-print-page]"), (node) => {
              const svg = node.querySelector("svg");
              return {
                box: svg.getAttribute("viewBox"),
                ids: Array.from(
                  node.querySelectorAll("[data-element-id]"),
                  (el) => el.dataset.elementId,
                ),
                ratio: svg.getBoundingClientRect().width / node.getBoundingClientRect().width,
                watermark: node.querySelector("[data-decoration=watermark]")?.textContent,
                image: !!node.querySelector('image[href^="data:image/"]'),
              };
            }),
          );
          window.dispatchEvent(new Event("afterprint"));
        };
      });
      await p.route("**/ipc/asset_get", async (route) => {
        const response = await route.fetch();
        await new Promise((done) => setTimeout(done, 250));
        await route.fulfill({ response });
      });
      await p.goto(url);
      await p.locator('[data-doc-id="' + initial.doc.id + '"]').click();
      await p.locator("[data-canvas=page]").waitFor();
      await p.locator('[data-canvas=content] [data-element-id="' + shape + '"]').waitFor();
      const before = await run("scene_get");
      assert.deepEqual(before.selection.ids, [shape]);
      const dialog = p.getByRole("dialog", { name: t.qat.fileMenu.print, exact: true });
      const submit = dialog.getByRole("button", { name: t.qat.fileMenu.print, exact: true });
      const scope = (name) => dialog.getByRole("radio", { name, exact: true });
      const preview = dialog
        .getByRole("img", { name: t.export.printPreview })
        .locator("svg")
        .first();
      const open = async () => {
        await p.keyboard.press("Control+p");
        await preview.waitFor();
      };
      const print = async (count) => {
        await p.emulateMedia({ media: "print" });
        await submit.click();
        await p.waitForFunction((n) => window.jobs.length === n, count);
        await dialog.waitFor({ state: "detached" });
        await p.emulateMedia({ media: "screen" });
      };
      await p.getByRole("button", { name: t.qat.export, exact: true }).click();
      await p.getByRole("menuitem", { name: t.qat.fileMenu.print, exact: true }).click();
      await preview.waitFor();
      assert(await scope(t.export.scopeAll).isChecked());
      assert.equal(await preview.getAttribute("viewBox"), "0 0 600 400");
      await dialog.getByRole("button", { name: t.editor.slideshow.next }).click();
      assert.equal(await preview.getAttribute("viewBox"), "0 0 450 450");
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await p.evaluate(() => window.jobs.length), 0);
      await open();
      await print(1);
      await open();
      await scope(t.export.scopeCurrent).check();
      await print(2);
      await open();
      await scope(t.export.scopeSelection).check();
      await preview.waitFor();
      const cropped = await preview.getAttribute("viewBox");
      const [x, y, w, h] = cropped.split(" ").map(Number);
      assert(
        x > 90 && x < 100 && y > 110 && y < 120 && w > 90 && w < 110 && h > 60 && h < 80,
        cropped,
      );
      await print(3);
      await open();
      await scope(t.export.scopePages).check();
      const boxes = dialog.getByRole("checkbox");
      await boxes.nth(2).uncheck();
      assert(await submit.isDisabled());
      await boxes.nth(2).check();
      await boxes.nth(0).check();
      await print(4);
      const jobs = await p.evaluate(() => window.jobs);
      assert.deepEqual(
        jobs[0].map((pg) => pg.box),
        ["0 0 600 400", "0 0 450 450", "0 0 400 600"],
      );
      assert.deepEqual(
        jobs[1].map((pg) => pg.box),
        ["0 0 400 600"],
      );
      assert.deepEqual(
        jobs[2].map((pg) => pg.box),
        [cropped],
      );
      assert.deepEqual(jobs[2][0].ids, [shape]);
      assert.deepEqual(jobs[0][2].ids, [shape]);
      assert.deepEqual(jobs[1][0].ids, [shape]);
      assert.deepEqual(jobs[3][1].ids, [shape]);
      assert.equal(before.items.length, 2);
      assert.deepEqual(
        jobs[3].map((pg) => pg.box),
        ["0 0 600 400", "0 0 400 600"],
      );
      console.log(
        lang,
        "all/current/selection/pages",
        jobs.map((job) => job.length),
        cropped,
      );
      assert(jobs[0].every((pg) => Math.abs(pg.ratio - 1) < 0.001));
      assert(jobs[0][0].image);
      assert.equal(jobs[0][0].watermark, "PROOF");
      await p.locator("[data-print-root]").waitFor({ state: "detached" });
      const after = await run("scene_get");
      for (const field of ["page", "pages", "items", "selection", "history"])
        assert.deepEqual(after[field], before[field]);
      if (process.env.EM_BROWSER !== "webkit") {
        await p.evaluate(() => document.body.appendChild(window.printCopy));
        await p.emulateMedia({ media: "print" });        const pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
        checkPaper(pdf);
        await p.evaluate(() => window.printCopy.remove());
      }
      await p.emulateMedia({ media: "screen" });
      const layer = p.locator("[data-layer-popup]");
      const toggle = layer.getByRole("button", { name: t.ribbon.layers, exact: true });
      const ink = layer.getByRole("button", { name: t.layer.printLayer.replace("{{name}}", "Ink") });
      await toggle.click();
      assert.equal(await ink.getAttribute("aria-pressed"), "true");
      const setting = p.waitForResponse(r => r.url().endsWith("/ipc/layer_set"));
      await ink.click();
      const result = await (await setting).json();
      assert.equal(result.page.layers[1].printable, false);
      assert.deepEqual(result.items, before.items);
      await p.keyboard.press("Escape");
      await layer.getByRole("dialog").waitFor({state:"hidden"});
      await open();
      assert(await scope(t.export.scopeSelection).isDisabled());
      await scope(t.export.scopeCurrent).check();
      await print(5);
      assert.deepEqual(await p.evaluate(() => window.jobs[4][0].ids), []);
      await p.close();
    });
  }
} finally {
  await browser.close();
}
