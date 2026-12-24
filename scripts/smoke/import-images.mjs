import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const browser = process.env.EM_BROWSER === "webkit"
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const dir = mkdtempSync(join(tmpdir(), "em-image-import-"));

async function checkPixels(p, scene) {
  const paper = await p.locator("[data-canvas=page]").boundingBox();
  const centers = scene.items.filter((i) => i.kind === "image").map((i) => [
    Math.round(paper.x + (i.x + i.width / 2) * paper.width / scene.page.width),
    Math.round(paper.y + (i.y + i.height / 2) * paper.height / scene.page.height),
  ]);
  const expected = [[23, 102, 202], [23, 102, 202], [238, 102, 51]];
  let actual;
  for (let attempt = 0; attempt < 10; attempt++) {
    const png = (await p.screenshot()).toString("base64");
    actual = await p.evaluate(async ({ png, centers }) => {
      const img = new Image();
      img.src = "data:image/png;base64," + png;
      await img.decode();
      const c = document.createElement("canvas");
      c.width = img.width;
      c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.drawImage(img, 0, 0);
      return centers.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3)));
    }, { png, centers });
    if (actual.every((rgb, i) => rgb.every((n, j) => Math.abs(n - expected[i][j]) <= 3))) return;
  }
  assert.deepEqual(actual, expected);
}

try {
  for (const mode of ["svg", "gpu"]) {
    const db = join(dir, mode + ".db");
    await withBridge(db, async (call, url) => {
      if (mode === "svg") await useSvgFixture(call);
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
      p.setDefaultTimeout(8000);
      const errors = [];
      p.on("pageerror", (error) => errors.push(error.message));
      p.on("request", (req) => {
        if (/^https?:/.test(req.url()) && !req.url().startsWith(url + "/")) errors.push(req.url());
      });
      await p.goto(url);
      const chooser = p.waitForEvent("filechooser");
      await p.getByRole("button", { name: "导入", exact: true }).first().click();
      await (await chooser).setFiles("src-tauri/src/engine/drawio/fixtures/images.drawio");
      await p.locator("[data-canvas=page]").waitFor();
      if (mode === "gpu") await p.locator('canvas[data-current="true"]').waitFor();
      const scene = await call("scene_get", { zoom: 1 });
      assert.deepEqual(scene.items.map((i) => i.kind), ["image", "text", "image", "image", "connector"]);
      const [a, caption, b, c, line] = scene.items;
      assert(a.group_id && a.group_id === caption.group_id);
      assert.equal(a.href, b.href);
      assert.equal(caption.raw_text, "蓝色");
      assert.deepEqual(line.ends, [{ x: 135, y: 90 }, { x: 270, y: 90 }]);
      await checkPixels(p, scene);
      assert.deepEqual(errors, []);
      await p.close();
      const orange = await call("asset_get", { id: c.href.slice(6) });
      const replaced = await call("image_replace", { id: a.id, data_url: orange.data_url, zoom: 1 });
      assert.notEqual(replaced.items[0].href, a.href);
      assert.equal(replaced.items[2].href, b.href);
      assert.equal((await call("undo", { zoom: 1 })).items[0].href, a.href);
      const archive = await call("project", { kind: "export", id: scene.doc.id });
      const copy = await call("project", { kind: "import", data: archive.data });
      assert.equal(copy.scene.items[0].href, a.href);
      assert.deepEqual(copy.warnings, []);
    });
    await withBridge(db, async (call) => {
      const scene = await call("doc_restore", { zoom: 1 });
      const page2 = await call("page", { action: { kind: "switch", index: 1 }, zoom: 1 });
      assert.equal(page2.items[0].href, scene.items[0].href);
      assert.match((await call("asset_get", { id: page2.items[0].href.slice(6) })).data_url, /^data:image\/png/);
      console.log(process.env.EM_BROWSER, mode, "图片像素、标签、连线、换图撤销、工程重导、跨页与重启通过");
    });
  }
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
