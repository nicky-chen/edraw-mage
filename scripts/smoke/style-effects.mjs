import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

// 从属性面板操作真实文件选择器，关闭进程再读回，避免只验证面板内部状态。
const root = mkdtempSync(join(tmpdir(), "em-style-effects-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const native = process.env.EM_GPU === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
let expected;
try {
  await withBridge(db, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "样式测试" });
    await run("element_insert", {
      shape: "rectangle",
      x: 240,
      y: 200,
      width: 180,
      height: 120,
      exact: true,
    });
    await run("selection_set", { ids: [] });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1280, height: 820 } });
    p.setDefaultTimeout(7000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const painted = p
      .locator(
        native
          ? 'canvas[data-native-canvas="gpu"][data-current="true"]'
          : "[data-canvas=content] [data-element-id]",
      )
      .first();
    await painted.waitFor();
    const act = async (cmd, f) => {
      const reply = p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd));
      await f();
      const res = await reply;
      assert(res.ok(), cmd);
      return res.json();
    };
    const change = async (f) => (await act("element_style_set", f)).items[0];
    const before = await act("selection_all", () => p.keyboard.press(mod + "+a"));
    const button = (name, scope = p) => scope.getByRole("button", { name, exact: true });
    const pane = p.locator('[data-editor-panel="style"]');
    const tab = (name) => pane.getByRole("tab", { name, exact: true }).click();
    const number = (name, value) =>
      change(async () => {
        const box = pane.getByRole("textbox", { name, exact: true });
        await box.fill(String(value));
        await box.press("Enter");
      });
    await button("填充：更多选项").click();
    await p.getByRole("menuitem", { name: "填充选项…", exact: true }).click();
    await button("图片或纹理填充", pane).click();
    assert.deepEqual((await run("scene_get")).history, before.history);
    const choose = (label) =>
      change(async () => {
        const chooser = p.waitForEvent("filechooser");
        await button(label, pane).click();
        await (await chooser).setFiles("src-tauri/icons/128x128.png");
      });
    const picture = await choose("选择图片…");
    assert.equal(picture.kind, "shape");
    assert.equal(picture.image_fill.fit, "stretch");
    assert.deepEqual(picture.image_fill_rect, [0, 0, 180, 120]);
    if (!native)
      await p.locator('pattern image[href^="data:image/"]').first().waitFor({ state: "attached" });
    const replaced = await choose("替换图片…");
    assert.notEqual(replaced.image_fill.asset_id, picture.image_fill.asset_id);
    const prior = await act("undo", () => p.keyboard.press(mod + "+z"));
    assert.deepEqual(prior.items[0], picture);
    const setFit = (fit) => change(() => button(fit, pane).click());
    assert.deepEqual((await setFit("居中")).image_fill_rect, [42, 12, 96, 96]);
    assert.equal((await setFit("平铺")).image_fill.fit, "tile");
    const transparent = await number("透明度", 25);
    assert.equal(transparent.fill_opacity, 0.75);
    assert.equal(transparent.image_fill.asset_id, picture.image_fill.asset_id);
    await tab("线条");
    const presets = pane.getByRole("group", { name: "预设圆角类型" });
    const rounded = await change(() => button("16 pt", presets).click());
    assert(rounded.path.includes("A16"));
    assert.equal((await number("圆角大小", 21.5)).corner_radius, 21.5);
    await tab("阴影");
    assert.equal(await pane.locator('[role="radio"][aria-checked="true"]').count(), 0);
    assert(await pane.getByRole("textbox", {name: "大小", exact: true}).isDisabled());
    const preset = await change(() => button("右下阴影", pane).click());
    const size = await number("大小", 145);
    assert.equal(size.shadow.size, 145);
    assert(size.shadow_transform.includes("scale(1.45)"));
    await painted.waitFor();
    const undo = await act("undo", () => p.keyboard.press(mod + "+z"));
    assert.deepEqual(undo.items[0].shadow, preset.shadow);
    const redo = await act("redo", () => p.keyboard.press(mod + "+Shift+z"));
    assert.deepEqual(redo.items[0], size);
    const svg = (await run("export_svg")).toString();
    assert(
      svg.includes("asset:" + picture.image_fill.asset_id) &&
        svg.includes("scale(1.45)") &&
        svg.includes("A21.5"),
    );
    const pdf = await run("export_pdf");
    assert(pdf.includes("/Subtype/Image") && pdf.includes("/PatternType 1"));
    for (const [name, kind] of [
      ["内阴影", "inner"],
      ["透视阴影", "perspective"],
    ]) {
      const switched = await change(() => pane.getByRole("radio", { name, exact: true }).click());
      assert.equal(switched.shadow.shadow_kind, kind);
      assert.equal(switched.shadow.size, 145);
      const reduced = await number("大小", 75);
      assert.equal(reduced.shadow.size, 75);
      assert.equal(reduced.shadow.blur, size.shadow.blur);
      assert.equal(reduced.shadow.offset_x, size.shadow.offset_x);
      const exported = (await run("export_svg")).toString();
      assert(exported.includes(kind === "inner" ? 'mask="url(#rim-' : "matrix(0.75 "));
      await painted.waitFor();
      await act("undo", () => p.keyboard.press(mod + "+z"));
      const back = await act("undo", () => p.keyboard.press(mod + "+z"));
      assert.deepEqual(back.items[0], size);
    }
    // 最终下载的 SVG 必须自带图片，不能依赖当前数据库的资源地址。
    const t = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8"));
    await button(t.qat.export).click();
    const pending = p.waitForEvent("download");
    await p.getByRole("menuitem", { name: t.export.svg, exact: true }).click();
    await button(t.export.confirm, p.getByRole("dialog")).click();
    const download = await pending;
    const file = readFileSync(await download.path(), "utf8");
    assert(!file.includes("asset:"));
    assert(file.includes("data:image/png;base64,"));
    assert(file.includes("A21.5") && file.includes("scale(1.45)"));
    assert.deepEqual(errors, []);
    expected = redo.items;
    await p.close();
  });
  await withBridge(db, async (call) => {
    const scene = await call("doc_restore", { zoom: 1 });
    assert.deepEqual(scene.items, expected);
    const pic = await call("asset_get", { id: expected[0].image_fill.asset_id });
    assert(pic.data_url.startsWith("data:image/png"));
    const archive = await call("project", { kind: "export", id: scene.doc.id });
    const { scene: copy } = await call("project", { kind: "import", data: archive.data });
    const restored = copy.items[0];
    assert.equal(restored.image_fill.fit, "tile");
    assert.equal(restored.corner_radius, 21.5);
    assert.equal(restored.shadow.size, 145);
    assert.equal(
      (await call("asset_get", { id: restored.image_fill.asset_id })).data_url,
      pic.data_url,
    );
    await call("element_insert", {
      shape: "diamond",
      x: 500,
      y: 240,
      width: 140,
      height: 100,
      exact: true,
      zoom: 1,
    });
    const different = {
      kind: "set",
      color: "#a42535",
      opacity: 0.55,
      offset_x: -3,
      offset_y: 11,
      blur: 3,
      size: 70,
    };
    await call("element_style_set", { shadow: different, zoom: 1 });
    const all = await call("selection_all", { zoom: 1 });
    const sized = await call("element_style_set", { shadow_size: 122, zoom: 1 });
    assert.equal(sized.items.length, 2);
    for (const [i, node] of sized.items.entries()) {
      assert.deepEqual(node.shadow, { ...all.items[i].shadow, size: 122 });
    }
    assert.deepEqual((await call("undo", { zoom: 1 })).items, all.items);
  });
  console.log(native ? "GPU" : "SVG", "图片裁切、摆放、透明度、圆角、阴影、撤销、导出及重开通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
