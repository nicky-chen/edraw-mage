import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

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
      await page("resize", { width: 400, height: 600 });
      await page("background", { color: "#2266bb" });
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
      const before = await run("scene_get");
      // 进入打印媒体后再测量，屏幕媒体下打印树本应完全隐藏。
      await p.getByRole("button", { name: t.qat.export, exact: true }).click();
      await p.emulateMedia({ media: "print" });
      await p.getByRole("menuitem", { name: t.qat.fileMenu.print, exact: true }).click();
      await p.waitForFunction(() => window.jobs.length > 0);
      const jobs = await p.evaluate(() => window.jobs);
      console.log(lang, JSON.stringify(jobs));
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].length, 2);
      assert(jobs[0].every((pg) => Math.abs(pg.ratio - 1) < 0.001));
      assert(jobs[0][0].image);
      assert.equal(jobs[0][0].watermark, "PROOF");
      await p.locator("[data-print-root]").waitFor({ state: "detached" });
      const after = await run("scene_get");
      for (const field of ["page", "pages", "items", "selection", "history"])
        assert.deepEqual(after[field], before[field]);
      if (process.env.EM_BROWSER !== "webkit") {
        await p.evaluate(() => document.body.appendChild(window.printCopy));
        const pdf = await p.pdf({ preferCSSPageSize: true, printBackground: true });
        checkPaper(pdf);
      }
      await p.close();
    });
  }
} finally {
  await browser.close();
}
