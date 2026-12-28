// 页面级的样式规则：按属性的原始值在渲染时叠加样式，不改图形；落库后跨重启还在；
// 界面上经「形状数据」面板的「样式规则」写入。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const dir = mkdtempSync(join(tmpdir(), "em-style-rules-"));
const db = join(dir, "test.db");
const browser = await launchSmokeBrowser();
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
p.setDefaultTimeout(4500);
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const button = (name, root = p) => root.getByRole("button", { name, exact: true }).first();
const dialog = p.getByRole("dialog");
const panel = p.locator("[data-shape-data]");

const property = (name, kind, value) => ({
  name, kind, value, prompt: "", choices: kind === "list" ? ["doing", "done"] : [],
  format: "decimal", decimals: 0, grouping: false, unit: "",
});
// 命中后整套换色
const done = {
  field: "state", op: "equals", value: "done",
  style: { fill: "#2e7d32", line: "#1b5e20", text: "#ffffff", bold: true },
};
// load 按白到红的色带
const ramp = {
  field: "load", op: "scale", value: "", style: {},
  scale: { min: 0, max: 100, colors: ["#ffffff", "#d32f2f"], target: "fill" },
};
const ids = {};

try {
  await withBridge(db, async (call, url) => {
    await call("doc_new", { title: "样式规则" });
    for (const [key, x, state, load] of [["doing", 100, "doing", "25"], ["done", 400, "done", "75"]]) {
      const scene = await call("element_insert", {
        shape: "rectangle", x, y: 200, width: 160, height: 80, zoom: 1, exact: true,
      });
      // 取这次新插入的那个（场景里已有前一个）
      ids[key] = scene.items.find(
        (item) => item.kind === "shape" && !Object.values(ids).includes(item.id),
      ).id;
      await call("shape_data_set", {
        id: ids[key], zoom: 1,
        fields: [property("state", "list", state), property("load", "number", load)],
      });
      await call("text_commit", { id: ids[key], content: state, zoom: 1 });
    }
    const item = (scene, key) => scene.items.find((entry) => entry.id === ids[key]);
    const baseFill = item(await call("scene_get", { zoom: 1 }), "done").fill;

    // 两条规则：done 那条整套换色（它的填充由排在前面的规则定，色带不抢）；
    // doing 那条只命中色带：load = 25 是白到红的四分之一处
    const scene = await call("page", { action: { kind: "set_style_rules", rules: [done, ramp] }, zoom: 1 });
    assert.deepEqual(scene.page.style_rules, [done, ramp]);
    assert.equal(item(scene, "done").fill, "#2e7d32");
    assert.equal(item(scene, "done").stroke, "#1b5e20");
    assert.equal(item(scene, "done").text[0].style.color, "#ffffff");
    assert.equal(item(scene, "done").text[0].style.bold, true);
    assert.equal(item(scene, "doing").fill, "#f4cbcb");

    // 不合法的规则整份不收
    await assert.rejects(
      call("page", {
        action: { kind: "set_style_rules", rules: [{ ...done, style: { fill: "green" } }] },
        zoom: 1,
      }),
      /invalid_input/,
    );
    assert.deepEqual((await call("scene_get", { zoom: 1 })).page.style_rules, [done, ramp]);

    // 放映预览与 SVG 导出走同一条渲染链
    const [preview] = await call("pages_render", {});
    assert.equal(preview.items.find((entry) => entry.id === ids.done).fill, "#2e7d32");
    const svg = (await call("export_svg", {})).toString("utf8");
    assert.ok(svg.includes("#2e7d32") && svg.includes("#f4cbcb"), "SVG 里是规则色");

    // 撤销：规则没了、画回原样；重做：回来
    const undone = await call("undo", { zoom: 1 });
    assert.equal(undone.page.style_rules, undefined);
    assert.equal(item(undone, "done").fill, baseFill);
    const redone = await call("redo", { zoom: 1 });
    assert.equal(item(redone, "done").fill, "#2e7d32");

    // 画布：规则色画在元素上
    await useSvgFixture(call);
    await p.goto(url);
    await p.getByRole("tab", { name: "样式规则", exact: true }).click();
    const node = (key) => p.locator(`[data-canvas=page] g[data-element-id="${ids[key]}"]`);
    await node("done").locator('path[fill="#2e7d32"]').waitFor();
    await node("done").locator('text[fill="#ffffff"][font-weight="bold"]').waitFor();
    await node("doing").locator('path[fill="#f4cbcb"]').waitFor();

    // 界面：「形状数据」→「样式规则」：清单里有两条；新增一条并应用
    await p.getByRole("tab", { name: "高级", exact: true }).click();
    await button("形状数据").click();
    await button("样式规则", panel).click();
    const rules = dialog.locator("[data-style-rules] > li");
    assert.equal(await rules.count(), 2);
    assert.match(await rules.nth(0).innerText(), /state 等于 done → 填充、线条、文字、加粗/);
    assert.match(await rules.nth(1).innerText(), /load 色带 → 填充/);
    await button("新增规则", dialog).click();
    assert.match(await rules.nth(2).innerText(), /state 等于/, "属性名默认取页面上的第一个属性");
    await dialog.getByLabel("值", { exact: true }).fill("doing");
    await dialog.getByRole("checkbox", { name: "填充" }).check();
    // 规则按次序生效、首个命中者定一个方面：新规则排在色带后面时，doing 的填充仍归色带。
    // 用「上移」把它挪到最前面，再来应用
    await button("上移", dialog).click();
    await button("上移", dialog).click();
    assert.match(await rules.nth(0).innerText(), /state 等于 doing → 填充/);
    const applied = p.waitForResponse((r) => r.url().endsWith("/ipc/page"));
    await button("应用", dialog).click();
    const appliedRules = (await (await applied).json()).page.style_rules;
    assert.equal(appliedRules.length, 3);
    assert.equal(appliedRules[0].value, "doing", "新规则排在最前");
    await dialog.waitFor({ state: "hidden" });
    // doing 那条现在命中排在前面的新规则：填充是默认色；done 那条不受影响
    await node("doing").locator('path[fill="#d8f4ee" i]').waitFor();
    await node("done").locator('path[fill="#2e7d32"]').waitFor();
    assert.deepEqual(errors, []);
  });
  // 跨重启：规则随页面落库，恢复后照常生效
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore");
    assert.equal(restored.page.style_rules.length, 3);
    const doneItem = restored.items.find((entry) => entry.id === ids.done);
    assert.equal(doneItem.fill, "#2e7d32");
    assert.equal(doneItem.stroke, "#1b5e20");
  });
  console.log("样式规则：渲染叠加、非法拒收、撤销重做、导出、界面写入与跨重启恢复通过");
} catch (e) {
  await p.screenshot({ path: join(dir, "style-rules-error.png") }).catch(() => undefined);
  console.error(errors);
  throw e;
} finally {
  await browser.close();
  rmSync(dir, { recursive: true, force: true });
}
