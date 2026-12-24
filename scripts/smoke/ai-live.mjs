// 仅显式指定本机推理服务时运行。测试用图、图片标签和数据库均独立生成。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import JSZip from "jszip";
import { withBridge } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";

const {
  EM_AI_URL: url,
  EM_AI_TEXT: model,
  EM_AI_VISION: vision_model,
  EM_AI_IMAGE: image_model,
} = process.env;
assert(
  url && model && vision_model && image_model,
  "请指定 EM_AI_URL、EM_AI_TEXT、EM_AI_VISION 和 EM_AI_IMAGE",
);
const config = {
  url,
  model,
  vision_model,
  image_url: process.env.EM_AI_IMAGE_URL || url,
  image_model,
  edit_model: "",
  timeout: 180,
};
const dir = mkdtempSync(join(tmpdir(), "em-ai-live-"));
const db = join(dir, "test.db");
let saved;
let source;
async function checkEdges(call, scene) {
  const archive = await call("project", { kind: "export", id: scene.doc.id });
  const zip = await JSZip.loadAsync(archive.data, { base64: true });
  const file = JSON.parse(await zip.file("document.json").async("string"));
  const labels = new Map(scene.items.map((i) => [i.id, i.raw_text]));
  const edges = file.pages[0].elements
    .filter((e) => e.connector)
    .map((e) => [labels.get(e.start.element_id), labels.get(e.end.element_id)]);
  assert.deepEqual(
    edges.sort(),
    [
      ["收件", "审核"],
      ["审核", "归档"],
    ].sort(),
  );
}
try {
  await withBridge(
    db,
    async (call, origin) => {
      const run = (cmd, req = {}) => call(cmd, { ...req, zoom: 1 });
      const setup = await call("local_ai", { kind: "configure", config });
      assert.equal(setup.kind, "preferences", setup.reason);
      const { doc } = await run("doc_new", { title: "Model evaluation" });
      const browser = await launchSmokeBrowser();
      try {
        const page = await browser.newPage({
          locale: "zh-CN",
          viewport: { width: 1454, height: 902 },
        });
        page.setDefaultTimeout(12000);
        const errors = [];
        page.on("pageerror", (e) => errors.push(e.message));
        const panel = page.locator("[data-local-ai]");
        const button = (name, root = page) => root.getByRole("button", { name, exact: true });
        const tab = (name) =>
          page
            .getByRole("tablist", { name: "功能区选项卡" })
            .getByRole("tab", { name, exact: true })
            .click();
        const scene = () => run("scene_get");
        await page.goto(origin);
        await page.locator('[data-doc-id="' + doc.id + '"]').click();
        await tab("AI");
        const apply = button("应用到当前页", panel);
        const submit = async (task, prompt) => {
          const before = await scene();
          if (prompt) await panel.locator("textarea").fill(prompt);
          const started = performance.now();
          await button("发送", panel).click();
          await apply.or(panel.getByRole("alert")).first().waitFor({ timeout: 190000 });
          assert(await apply.isVisible(), await panel.innerText());
          console.log(task, Math.round(performance.now() - started), "ms");
          const preview = await scene();
          assert.deepEqual(preview.items, before.items);
          assert.deepEqual(preview.history, before.history);
          return before;
        };
        const confirm = async (before) => {
          const request = page.waitForResponse(
            (r) =>
              r.url().endsWith("/local_ai") && r.request().postDataJSON()?.req?.kind === "apply",
          );
          await apply.click();
          const res = await (await request).json();
          assert.equal(res.kind, "applied", res.reason);
          await apply.waitFor({ state: "hidden" });
          assert.equal(res.scene.history.undo.length, before.history.undo.length + 1);
          for (const [cmd, label, expected] of [
            ["undo", "撤销", before],
            ["redo", "重做", res.scene],
          ]) {
            const response = page.waitForResponse((r) => r.url().endsWith("/" + cmd));
            await button(label).first().click();
            assert.deepEqual((await (await response).json()).items, expected.items);
          }
          return res.scene;
        };
        await button("图示制作").click();
        const initial = await submit(
          model,
          "画一个从上到下的流程图，按顺序连接三个矩形节点，标签依次是「收件」「审核」「归档」。",
        );
        await panel.getByRole("img", { name: "生成预览" }).waitFor();
        const flow = await confirm(initial);
        assert.equal(flow.items.length, 5);
        assert.deepEqual(
          flow.items
            .filter((i) => i.kind === "shape")
            .sort((a, b) => a.y - b.y)
            .map((i) => i.raw_text),
          ["收件", "审核", "归档"],
        );
        await checkEdges(call, flow);
        await button("图片文字提取").click();
        const png = Buffer.from(
          await page.evaluate(() => {
            const canvas = document.createElement("canvas");
            canvas.width = 600;
            canvas.height = 160;
            const ctx = canvas.getContext("2d");
            ctx.fillStyle = "white";
            ctx.fillRect(0, 0, 600, 160);
            ctx.fillStyle = "black";
            ctx.font = "68px Arial";
            ctx.fillText("ORDER 2048", 44, 104);
            return canvas.toDataURL().split(",")[1];
          }),
          "base64",
        );
        const chooser = page.waitForEvent("filechooser");
        await button("选择待识别图片").click();
        await (await chooser).setFiles({ name: "label.png", mimeType: "image/png", buffer: png });
        await panel.getByRole("img", { name: "待识别图片" }).waitFor();
        const beforeOcr = await submit(vision_model);
        const review = panel.getByRole("textbox", { name: "校订识别文字" });
        assert.equal(await review.inputValue(), "ORDER 2048");
        await review.fill("ORDER 2049");
        const ocr = await confirm(beforeOcr);
        assert.equal(ocr.items.at(-1).raw_text, "ORDER 2049");
        await tab("插入");
        await button("图片更多选项").click();
        await page.getByRole("menuitem", { name: "AI 图片生成" }).click();
        await panel.getByLabel("图片尺寸").selectOption("1024x1024");
        const beforeImage = await submit(
          image_model,
          "A single red apple with a small green leaf, centered on a plain white background, flat vector icon, no text",
        );
        const image = panel.getByRole("img", { name: "生成预览" });
        await image.evaluate((el) => el.decode());
        source = await image.getAttribute("src");
        const picture = await confirm(beforeImage);
        assert.equal(picture.items.at(-1).kind, "image");
        const asset = await call("asset_get", { id: picture.items.at(-1).href.slice(6) });
        assert.equal(asset.width, 1024);
        assert.equal(asset.height, 1024);
        assert(asset.data_url === source);
        if (process.env.EM_SHOTS) {
          writeFileSync(
            join(process.env.EM_SHOTS, "ai-live.png"),
            Buffer.from(source.split(",")[1], "base64"),
          );
        }
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
      const inserted = await run("scene_get");
      const id = inserted.items.find((i) => i.raw_text === "审核").id;
      const renamed = await run("text_commit", { id, content: "复核" });
      assert(renamed.items.some((i) => i.raw_text === "复核"));
      assert.deepEqual((await run("undo")).items, inserted.items);
      await run("selection_set", { ids: [inserted.items.at(-1).id] });
      saved = await run("arrange", { action: { kind: "set_rotation", degrees: 90 } });
      assert.equal(saved.items.at(-1).rotation, 90);
    },
    undefined,
    620000,
  );
  await withBridge(db, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    assert.deepEqual(scene.items, saved.items);
    await checkEdges(call, scene);
    assert((await call("asset_get", { id: scene.items.at(-1).href.slice(6) })).data_url === source);
    console.log("三节点两条有向边、识别与校订、图片预览、修改、逐步撤销重做及重启回读通过");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
