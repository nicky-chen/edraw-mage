// 文字占位符：场景、放映预览、SVG 导出三条链路都按显示文本展开，raw_text 保持原文。
import assert from "node:assert/strict";
import { withBridge } from "./bridge.mjs";

const lines = (item) => item.text.map((line) => line.content).join("\n");

await withBridge(":memory:", async (call) => {
  await call("doc_new", { title: "占位符冒烟" });
  // 盒子放宽，文字不折行（折行点的空格会被排版丢掉，这里不测排版）
  const scene = await call("element_insert", {
    shape: "rectangle", x: 100, y: 100, width: 480, height: 60, zoom: 1, exact: true,
  });
  const id = scene.items.find((item) => item.kind === "shape").id;
  // 给图形一个数值属性；文字里混用属性、页面量与文档量
  await call("shape_data_set", {
    id,
    zoom: 1,
    fields: [{
      name: "数量", kind: "number", value: "1234567.5", prompt: "", choices: [],
      format: "decimal", decimals: 1, grouping: true, unit: "件",
    }],
  });
  const source = "%数量% / 第 %page% 页 / %title% / %today%";
  const committed = await call("text_commit", { id, content: source, zoom: 1 });
  const item = committed.items.find((entry) => entry.id === id);
  assert.equal(item.raw_text, source, "原文保留");
  assert.equal(item.text.length, 1, `盒子够宽，文字不折行：${lines(item)}`);
  const shown = lines(item);
  assert.ok(shown.startsWith("1,234,567.5 件 / 第 1 页 / 占位符冒烟 / "), `属性、页码与标题展开：${shown}`);
  assert.match(shown, /\d{4}-\d{2}-\d{2}$/, `日期展开：${shown}`);

  // 文本框同样展开；%% 是字面的百分号
  const noted = await call("text_insert", {
    x: 100, y: 300, width: 240, height: 30, zoom: 1, wrap: false, content: "完成 100%%",
  });
  const note = noted.items.find((entry) => entry.kind === "text");
  assert.equal(note.raw_text, "完成 100%%");
  assert.equal(lines(note), "完成 100%");

  // 连接线标注的 %length% 只有真实布线才算得出来：起点 (180, 220) 到终点 (500, 220) 的直线长 320
  const linked = await call("connector_insert", {
    start: { x: 180, y: 220 }, end: { x: 500, y: 220 }, connector: "straight", zoom: 1,
  });
  const link = linked.items.find((entry) => entry.kind === "connector");
  const labelled = await call("text_commit", { id: link.id, content: "长 %length%", zoom: 1 });
  const label = labelled.items.find((entry) => entry.id === link.id);
  assert.equal(label.raw_text, "长 %length%");
  assert.equal(lines(label), "长 320.0");

  // 放映预览走 pages_render：只读地渲染任意一页，占位符照样展开
  const [preview] = await call("pages_render", {});
  const previewItem = preview.items.find((entry) => entry.id === id);
  assert.equal(lines(previewItem), shown, "放映预览与编辑画布的显示一致");
  assert.equal(previewItem.raw_text, source, "预览的原文也在");

  // SVG 导出走同一条渲染链
  const svg = (await call("export_svg", {})).toString("utf8");
  assert.ok(svg.includes("占位符冒烟"), "SVG 里是展开后的标题");
  assert.ok(!svg.includes("%title%"), "SVG 里不残留占位符");
  assert.ok(svg.includes("长 320.0"), "SVG 里连接线标注的长度已展开");
  console.log("placeholders expand in scene, slideshow preview and SVG; raw text kept");
});
