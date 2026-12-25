// 先构建发布版和前端。只操作本次创建的临时库，浏览器与 Rust 读取同一批工程。
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "complex-docs-"));
const db = join(root, "samples.db");
const samples = [];
const browser = await launchSmokeBrowser();
try {
  await withBridge(
    db,
    async (call) => {
      const run = (name, req = {}) => call(name, { zoom: 1, ...req });
      await useSvgFixture(call);
      for (const title of ["crossings", "paragraphs", "images"]) {
        const { doc } = await run("doc_new", { title });
        if (title === "crossings") {
          for (let i = 0; i < 24; i++) {
            const t = 64 + i * 18;
            for (const [start, end] of [
              [
                { x: 30, y: t },
                { x: 540, y: t },
              ],
              [
                { x: t, y: 30 },
                { x: t, y: 540 },
              ],
            ])
              await run("connector_insert", { start, end, connector: "orthogonal" });
          }
          const scene = await run("page", { action: { kind: "set_line_jump", style: "arc" } });
          assert.equal(scene.items.length, 48);
          assert(scene.items.some((i) => /[ACQ]/.test(i.path)));
        } else if (title === "paragraphs") {
          for (let i = 0; i < 24; i++)
            await run("text_insert", {
              x: 25 + 180 * (i % 4),
              y: 24 + 115 * Math.floor(i / 4),
              width: 165,
              height: 100,
              content: "核对采购清单，复查交付日期并更新验收状态。".repeat(6),
            });
        } else {
          for (let i = 0; i < 8; i++) {
            if (i) await run("page", { action: { kind: "add" } });
            for (let j = 0; j < 8; j++) {
              const icon = j % 2 ? "32x32.png" : "128x128.png";
              await run("image_insert", {
                x: 100 + (j % 4) * 140,
                y: 100 + Math.floor(j / 4) * 160,
                data_url:
                  "data:image/png;base64," + readFileSync("src-tauri/icons/" + icon, "base64"),
              });
            }
          }
        }
        const scene = await run("scene_get");
        samples.push({ title, id: doc.id, first: scene.items[0].id });
        const archive = await call("project", { kind: "export", id: doc.id });
        writeFileSync(join(root, title + ".emage"), Buffer.from(archive.data, "base64"));
      }
      await run("doc_new", { title: "blank" });
    },
    undefined,
    150000,
  );
  await withBridge(db, async (call, url) => {
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
    p.setDefaultTimeout(10000);
    await p.goto(url);
    await p.locator("[data-doc-strip] [data-doc-id]").first().waitFor();
    const measurements = new Map(samples.map(({ title }) => [title, []]));
    // 每轮按同一顺序切换三个文档，第一轮单列，避免首次加载编辑器影响稳态中位数。
    for (const sample of Array.from({ length: 6 }, () => samples).flat()) {
      const metrics = await p.evaluate(async ({ id, first, title }) => {
        const ready = `[data-canvas=content] [data-element-id="${first}"]`;
        const start = performance.now();
        const commit = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(Error("no first item " + title)), 9000);
          const observer = new MutationObserver(() => {
            if (!document.querySelector(ready)) return;
            observer.disconnect();
            clearTimeout(timer);
            resolve(performance.now());
          });
          observer.observe(document.body, { childList: true, subtree: true });
          document.querySelector(`[data-doc-id="${id}"]`).click();
        });
        const frame = () => new Promise((done) => requestAnimationFrame(done));
        if (title === "images") {
          const deadline = performance.now() + 6000;
          while (
            document.querySelectorAll('[data-canvas=content] image[href^="data:"]').length < 8
          ) {
            if (performance.now() > deadline) throw Error("image load");
            await frame();
          }
        }
        await frame();
        await frame();
        const end = performance.now();
        const reply = performance
          .getEntriesByType("resource")
          .filter((r) => r.name.endsWith("/ipc/doc_open") && r.startTime >= start)
          .at(-1);
        if (!reply) throw Error("doc_open timing");
        return {
          title,
          requestMs: reply.responseEnd - reply.startTime,
          responseToDomMs: commit - reply.responseEnd,
          domToFramesMs: end - commit,
        };
      }, sample);
      const rows = measurements.get(sample.title);
      rows.push(metrics);
      if (rows.length === 6) {
        const median = (key) =>
          rows
            .slice(1)
            .map((row) => row[key])
            .sort((a, b) => a - b)[2];
        const steady = Object.fromEntries(
          ["requestMs", "responseToDomMs", "domToFramesMs"].map((key) => [key, median(key)]),
        );
        console.log(
          JSON.stringify({ first: rows[0], steady }, (_, v) =>
            typeof v === "number" ? +v.toFixed(2) : v,
          ),
        );
      }
      const scene = await call("scene_get", { zoom: 1 });
      assert.equal(scene.doc.id, sample.id);
      assert.equal(scene.history.undo.length, 0);
    }
    await p.close();
  });
  execFileSync(
    "cargo",
    [
      "test",
      "--lib",
      "--release",
      "--locked",
      "complex_document_timings",
      "--",
      "--ignored",
      "--nocapture",
    ],
    {
      env: { ...process.env, EM_COMPLEX_FIXTURES: root },
      stdio: "inherit",
    },
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
