import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";
const root = mkdtempSync(join(tmpdir(), "workspace-test-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1536, height: 940 } });
const errors = [];
p.on("pageerror", (err) => errors.push(err.message));
p.setDefaultTimeout(4800);
const shot = async (name) => {
  if (process.env.EM_SHOTS)
    await p.screenshot({ path: join(process.env.EM_SHOTS, "workspace-" + name + ".png") });
};
const btn = (name, parent = p) => parent.getByRole("button", { name, exact: true }).first();
const tab = (name) => p.getByRole("tab", { name, exact: true }).first();
const guide = p.locator('[data-editor-panel="guide"]');
const lib = p.locator('aside[aria-label="符号"]');
const group = lib.locator('[data-library="workspace"]');
const fire = async (endpoint, action) => {
  const [response] = await Promise.all([p.waitForResponse((r) => r.url().endsWith("/" + endpoint)), action()]);
  assert(response.ok(), await response.text());
  return response.json();
};
const start = async (cat, sub, name) => {
  if (await guide.isVisible()) await tab("首页").click();
  await btn(cat).click();
  await btn(sub).click();
  const result = await fire(name === "新建空白绘图" ? "doc_new" : "doc_new_from_template", () =>
    p.getByRole("button", { name, exact: true }).last().click(),
  );
  await guide.waitFor();
  await lib.waitFor();
  return result;
};
const figure = (id) => p.locator('[data-element-id="' + id + '"]');
let chartId, ganttId, mindId, orgId, exportedPhoto;
try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await p.goto(url);
    const scene = () => call("scene_get", { zoom: 1 });
    const chart = await start("图表", "折线图", "网站访问量趋势图");
    chartId = chart.doc.id;
    assert.equal(chart.history.undo.length, 0);
    assert.equal(chart.items.length, 2);
    const src = chart.items.find((el) => el.kind === "image");
    const image = figure(src.id).locator("image");
    await image.waitFor();
    await shot("line");
    assert.equal(await group.count(), 0);
    assert.deepEqual(await guide.locator("li button").allTextContents(), [
      "常用图表",
      "折线图",
      "雷达图",
      "气泡图",
    ]);
    const search = guide.getByRole("searchbox");
    await search.fill("雷达");
    assert.equal(await guide.locator("li button").count(), 1);
    await search.fill("");
    await tab("视频教程").click();
    for (const label of ["常用图表", "思维导图", "流程图"]) {
      await btn(label, guide).click();
      await p.waitForFunction(() => document.querySelector("video")?.currentTime > 0);
    }
    await tab("操作指南").click();
    await btn("首页", guide).click();
    await btn("常用图表", guide).click();
    await btn("雷达图", guide).click();
    await btn("插入雷达图", guide).click();
    const form = p.getByRole("dialog");
    await form.locator("img").first().waitFor();
    assert.equal(await form.getByLabel("图表类型").inputValue(), "radar");
    await p.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    await btn("雷达图", guide).click();
    await figure(src.id).dblclick();
    await form.waitFor();
    const data = form.locator("textarea");
    assert.match(await data.inputValue(), /^120 160/);
    await data.fill("210 200 90 160 210 320 200 230 140 300 320 370");
    await btn("坐标轴", form).click();
    await form.getByLabel("X 轴标题").fill("月份");
    await form.getByLabel("网格线").uncheck();
    await p.keyboard.press("Escape");
    await btn("系列设置", form).click();
    await form.getByLabel("数据排序").selectOption("descending");
    await form.getByLabel("节点样式").selectOption("diamond");
    await shot("series");
    await p.keyboard.press("Escape");
    await form.getByLabel("图表类型").selectOption("bubble");
    await form.locator("img").first().waitFor();
    await shot("edit");
    await fire("image_replace", () => btn("更新图表", form).click());
    await form.waitFor({ state: "detached" });
    assert.notEqual((await scene()).items.find((e) => e.kind === "image").href, src.href);
    await btn("编辑数据").waitFor();
    await btn("编辑数据").click();
    await btn("坐标轴", form).click();
    assert.equal(await form.getByLabel("X 轴标题").inputValue(), "月份");
    assert.equal(await form.getByLabel("网格线").isChecked(), false);
    await btn("系列设置", form).click();
    assert.equal(await form.getByLabel("节点样式").inputValue(), "diamond");
    assert.equal(await form.getByLabel("数据排序").inputValue(), "descending");
    await p.keyboard.press("Escape");
    await p.keyboard.press("Escape");
    await form.waitFor({ state: "detached" });
    await fire("undo", () => p.keyboard.press("Control+z"));
    assert.equal((await scene()).items.find((e) => e.kind === "image").href, src.href);
    for (const [cat, sub, name] of [
      ["流程图", "基本流程图", "订单处理流程"],
      ["流程图", "泳道图", "采购申请泳道图"],
      ["组织结构图", "公司组织结构图", "公司组织结构图"],
      ["思维导图", "经典思维导图", "年度计划思维导图"],
      ["网络图", "网络安全图", "网络安全区域图"],
      ["架构图", "云架构图", "云上架构图"],
      ["常用图示", "清单与表格", "本周待办清单"],
      ["常用图示", "漏斗图", "销售转化漏斗"],
      ["常用图示", "鱼骨图", "交期延误鱼骨图"],
      ["常用图示", "时间线", "水平图标时间线"],
      ["常用图示", "时间线", "水平图片时间线"],
      ["常用图示", "金字塔图", "需求层次金字塔"],
      ["常用图示", "看板", "任务看板"],
      ["图表", "甘特图", "项目进度甘特图"],
      ["思维导图", "气泡图", "新建空白绘图"],
    ]) {
      const doc = await start(cat, sub, name);
      const { category, subcategory } = doc.doc.workspace;
      console.log(category, subcategory);
      assert.equal(await guide.locator("h3").textContent(), sub);
      await group.waitFor();
      assert.equal(await group.locator("[draggable=true]").count(), 8);
      await shot(subcategory);
      if (subcategory === "basic") {
        await btn("收起操作指南", guide).click();
        await guide.waitFor({ state: "detached" });
        const node = doc.items.find((e) => e.raw_text === "在线支付");
        await figure(node.id).click();
        await tab("视图").click();
        const flow = async (label) => {
          await btn("更多视图选项").click();
          await p.getByRole("menuitemcheckbox", { name: label, exact: true }).click();
        };
        await flow("流向动效");
        const related = p.locator('[data-canvas="related-paths"]');
        await related.waitFor();
        const count = await related.locator(".flow-direction").count();
        assert(count > 0);
        await flow("沿路径扩展到全部上下游");
        assert((await related.locator(".flow-direction").count()) > count);
        await p.emulateMedia({ reducedMotion: "reduce" });
        // 水平、垂直路径的边界框可能没有面积，检查笔画和实际路径长度。
        await p.waitForFunction(
          () => getComputedStyle(document.querySelector(".flow-direction")).display === "none",
        );
        assert(
          await related
            .locator("path[stroke-opacity]")
            .first()
            .evaluate((path) => {
              const style = getComputedStyle(path);
              return (
                style.display !== "none" &&
                style.visibility === "visible" &&
                style.stroke !== "none" &&
                Number(style.strokeOpacity) > 0 &&
                path.getTotalLength() > 0
              );
            }),
        );
        await p.emulateMedia({ reducedMotion: "no-preference" });
        await flow("突出关联路径");
        await related.waitFor({ state: "detached" });
        await tab("开始").click();
        await figure(node.id).click();
        await fire("selection_all", () => p.keyboard.press("Control+a"));
        await p.locator("[data-selection-tools]").getByRole("button", { name: "选择", exact: true }).click();
        const remove = p.getByRole("menuitem", { name: "从选区移除" });
        await remove.hover();
        await p.getByRole("menuitem", { name: /^连线/ }).waitFor();
        await remove.click();
        await p.getByRole("menuitem", { name: /^连线/ }).waitFor();
        const filtered = await fire("selection_by_kind", () =>
          p.getByRole("menuitem", { name: /^连线/ }).click(),
        );
        assert.deepEqual(
          filtered.selection.ids.sort(),
          doc.items
            .filter((i) => i.kind !== "connector")
            .map((i) => i.id)
            .sort(),
        );
        assert.equal(filtered.history.undo.length, 0);
        assert.deepEqual(filtered.items, doc.items);
        await btn("操作指南").click();
        await guide.waitFor();
      }
      if (subcategory === "list") {
        await figure(
          doc.items.find((e) => e.diagram_part?.role === "check" && e.raw_text === "○").id,
        ).click();
        const updated = await fire("arrange", () => btn("✓ 已完成").click());
        assert(updated.items.some((e) => e.raw_text === "已完成 4 项"));
        const restored = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(restored.items, doc.items);
      }
      if (subcategory === "funnel") {
        await figure(doc.items.find((e) => e.raw_text === "注册 4800").id).click();
        await btn("预览为新数据图").click();
        await form.waitFor();
        assert.equal(await form.locator("textarea").inputValue(), "12000 4800 1440 864");
        await p.keyboard.press("Escape");
        await form.waitFor({ state: "detached" });
        assert.deepEqual((await scene()).items, doc.items);
      }
      if (subcategory === "fishbone") {
        await figure(doc.items.find((e) => e.raw_text === "设备").id).click();
        await p.locator('[data-canvas="cause-preview"]').waitFor();
        const updated = await fire("arrange", () => btn("添加原因").click());
        assert.equal(updated.items.length, doc.items.length + 2);
        assert(updated.items.some((e) => e.raw_text === "新原因"));
        const restored = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(restored.items, doc.items);
      }
      if (subcategory === "timeline") {
        const role = doc.doc.workspace.template === "timeline_h_icon" ? "icon" : "photo";
        const item = doc.items.find(
          (e) => e.timeline_field?.role === role && e.timeline_field.index === 1,
        );
        if (role === "icon") {
          const zoom = p.getByRole("slider", { name: "缩放", exact: true });
          const initial = await zoom.inputValue();
          const previousSize = p.viewportSize();
          await zoom.fill("27");
          await p.setViewportSize({ width: 594, height: 740 });
          const icon = p.locator('g[data-element-id="' + item.id + '"]:not([data-insert-gap])');
          await icon.hover();
          await p.locator('[data-canvas="linked-items"]').waitFor();
          assert(
            await icon.evaluate((el) => {
              const b = el.getBoundingClientRect();
              return (
                b.width < 12 &&
                el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2))
              );
            }),
          );
          await icon.click();
          await btn("更换图标").waitFor();
          assert.equal((await p.getByRole("banner").boundingBox()).y, 0);
          await p.setViewportSize(previousSize);
          await zoom.fill(initial);
        } else await figure(item.id).click();
        await p.locator('[data-canvas="linked-items"]').waitFor();
        if (role === "icon") {
          await btn("更换图标").click();
          const rectangle = p.getByRole("menuitemcheckbox", { name: "矩形", exact: true });
          await rectangle.hover();
          const ghost = p.locator('[data-canvas="icon-preview"]');
          await ghost.locator("path").first().waitFor();
          assert.equal(await p.locator("[data-handle=rotate]").count(), 0);
          assert.deepEqual((await scene()).items, doc.items);
          if (process.env.EM_SHOTS)
            await p.screenshot({ path: join(process.env.EM_SHOTS, "timeline-icon-preview.png") });
          await p.keyboard.press("Escape");
          await ghost.waitFor({ state: "detached" });
          await rectangle.waitFor({ state: "detached" });
          await p.locator("[data-handle=rotate]").waitFor();
          assert.deepEqual((await scene()).history, doc.history);
          await btn("更换图标").click();
          await rectangle.focus();
          await ghost.locator("path").first().waitFor();
          const changed = await fire("arrange", () =>
            p.getByRole("menuitemcheckbox", { name: "矩形", exact: true }).click(),
          );
          assert.equal(changed.items.find((e) => e.id === item.id).shape, "rectangle");
        } else {
          await btn("照片").click();
          const [chooser] = await Promise.all([
            p.waitForEvent("filechooser"),
            p.getByRole("menuitem", { name: "添加照片" }).click(),
          ]);
          const changed = await fire("arrange", () =>
            chooser.setFiles({
              name: "timeline.svg",
              mimeType: "image/svg+xml",
              buffer: Buffer.from(
                '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"><rect width="80" height="40" fill="teal"/></svg>',
              ),
            }),
          );
          const slot = changed.items.find((e) => e.id === item.id).photo_rect;
          assert(Math.abs(slot[2] / slot[3] - 2) < 0.001);
          await btn("照片").click();
          await p.getByRole("menuitem", { name: "裁切照片" }).click();
          const crop = p.getByRole("dialog", { name: "裁切照片" });
          await crop.getByRole("slider").first().fill("150");
          const cropped = await fire("arrange", () => btn("应用裁切", crop).click());
          const photo = (scene) => scene.items.find((e) => e.id === item.id);
          assert.notEqual(photo(cropped).href, photo(changed).href);
          const restored = await fire("undo", () => btn("撤销").click());
          assert.equal(photo(restored).href, photo(changed).href);
        }
        await btn("编辑时间线").click();
        const timeline = p.getByRole("dialog", { name: "编辑时间线" });
        await btn("下移事件 2", timeline).click();
        const reordered = await fire("arrange", () => btn("确定", timeline).click());
        const next = reordered.items.find(
          (e) => e.timeline_field?.role === role && e.timeline_field.index === 2,
        );
        if (role === "photo") assert(next.photo_rect);
        else assert.equal(next.shape, "rectangle");
        await fire("undo", () => p.keyboard.press("Control+z"));
        const restored = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(restored.items, doc.items);
      }
      if (subcategory === "pyramid") {
        const middle = doc.items.find((e) => e.raw_text === "尊重需求");
        await figure(middle.id).click();
        const tools = p.getByRole("toolbar", { name: sub });
        const expanded = await fire("arrange", () => btn("下方插层", tools).click());
        assert.deepEqual(expanded.selection.tier, [2, 4]);
        assert.equal(expanded.items.length, doc.items.length + 1);
        const moved = await fire("arrange", () => btn("上移一层", tools).click());
        assert.deepEqual(moved.selection.tier, [1, 4]);
        await fire("undo", () => p.keyboard.press("Control+z"));
        const restored = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(restored.items, doc.items);
      }
      if (subcategory === "kanban") {
        const task = doc.items.find((e) => e.raw_text === "整理客户反馈");
        const other = doc.items.find((e) => e.raw_text === "首页改版开发");
        const from = await figure(task.id).boundingBox();
        const to = await figure(other.id).boundingBox();
        const drag = async () => {
          await p.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
          await p.mouse.down();
          await p.mouse.move(to.x + to.width / 2, to.y + to.height, { steps: 10 });
          await p
            .locator('[data-canvas="board-target"]')
            .filter({ hasText: "本列 4 项" })
            .waitFor();
        };
        await drag();
        await p.keyboard.press("Escape");
        await p.mouse.up();
        await p.locator('[data-canvas="board-target"]').waitFor({ state: "detached" });
        assert.deepEqual((await scene()).items, doc.items);
        await drag();
        await p.mouse.up();
        await btn("编辑优先级").waitFor();
        const moved = await scene();
        assert.equal(moved.history.undo.length, 1);
        assert(Math.abs(moved.items.find((e) => e.id === task.id).x - other.x) < 0.01);
        const restored = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(restored.items, doc.items);
      }
      if (subcategory === "swimlane") {
        const lanes = doc.items.filter((e) => e.shape === "container");
        const row = lanes[0];
        const more = async () => {
          const trigger = btn("更多操作", p.getByRole("toolbar", { name: sub }));
          if ((await trigger.getAttribute("aria-expanded")) !== "true") await trigger.click();
        };
        await figure(row.id).click({ position: { x: 15, y: 10 } });
        await btn("固定标题视图").waitFor();
        await btn("固定标题视图").click();
        const pinned = p.locator('[data-pinned-lane="' + row.id + '"]');
        const paper = p.locator('[data-canvas="page"]');
        const scroll = async (delta) => {
          const box = await paper.boundingBox();
          await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
          await p.mouse.wheel(0, delta);
        };
        await scroll(148);
        await pinned.waitFor();
        assert.equal((await pinned.textContent()).trim(), row.raw_text);
        const pos = await pinned.boundingBox();
        const tools = await btn("取消固定标题").boundingBox();
        assert(tools.y > pos.y + pos.height, "工具栏应让开固定标题");
        const beforeScroll = await paper.boundingBox();
        await scroll(12);
        await p.waitForFunction(
          (before) =>
            document.querySelector('[data-canvas="page"]').getBoundingClientRect().y < before - 8,
          beforeScroll.y,
        );
        assert(
          Number(await p.locator('[data-scrollbar="vertical"]').getAttribute("aria-valuenow")) > 50,
        );
        await shot("pinned-lanes");
        assert(Math.abs((await pinned.boundingBox()).y - pos.y) < 1);
        await btn("取消固定标题").click();
        await pinned.waitFor({ state: "detached" });
        await scroll(-160);
        assert.equal((await scene()).history.undo.length, doc.history.undo.length);
        await more();
        const locked = await fire("arrange", () => btn("锁定标题").click());
        assert(locked.items.find((i) => i.id === row.id).protection.text);
        await fire("arrange", () => btn("解锁标题").click());
        const turned = await fire("arrange", () => btn("竖向泳道").click());
        assert.equal(turned.items.filter((i) => i.vertical_lane).length, lanes.length);
        const laneSize = async (label, field, value, all) => {
          await more();
          const input = p.getByRole("toolbar", { name: sub }).getByLabel(label, { exact: true });
          const before = await scene();
          await input.fill(String(value));
          const next = await fire("arrange", () => input.press("Enter"));
          const widths = (s) => s.items.filter((i) => i.shape === "container").map((i) => i[field]);
          assert.deepEqual(widths(next), widths(before).map((v, i) => all || !i ? value : v));
          await input.blur();
          const back = await fire("undo", () => p.keyboard.press("Control+z"));
          assert.deepEqual(back.items, before.items);
          if (back.selection?.ids.length !== 1 || back.selection.ids[0] !== row.id) {
            await figure(row.id).click({position: {x: 15, y: 10}});
          }
        };
        const vertical = turned.items.find((i) => i.id === row.id);
        await laneSize("列宽", "width", Math.ceil(vertical.width + 24), false);
        await laneSize("泳道高度", "height", Math.ceil(vertical.height + 24), true);
        const extra = await fire("arrange", () => btn("右侧添加泳道").click());
        assert.equal(extra.items.length, doc.items.length + 1);
        await more();
        const merged = await fire("arrange", () => btn("合并到相邻泳道").click());
        assert.equal(merged.items.length, doc.items.length);
        for (let n = 0; n < 3; n++) await fire("undo", () => p.keyboard.press("Control+z"));
        await figure(row.id).click({ position: { x: 15, y: 10 } });
        await more();
        await laneSize("泳道宽度", "width", Math.ceil(row.width + 24), true);
        await more();
        await btn("复制泳道").waitFor();
        await btn("分割线").click();
        await p.getByText(/点击泳道内部/).waitFor();
        await p.keyboard.press("Escape");
        await more();
        await btn("分割线").click();
        const divided = await fire("arrange", () =>
          figure(row.id).click({ position: { x: 112, y: 8 } }),
        );
        const divider = divided.items.find((i) => i.lane_divider);
        assert.equal(divider.dash, "dash");
        assert.deepEqual(divided.selection.ids, [divider.id]);
        await btn("分割线样式").click();
        await shot("lane-divider");
        const styled = await fire("element_style_set", () =>
          p.getByRole("menuitemcheckbox", { name: "点线", exact: true }).click(),
        );
        assert.equal(styled.items.find((i) => i.id === divider.id).dash, "dot");
        const deleted = await fire("element_delete", () => btn("删除分割线").click());
        assert.deepEqual(deleted.items, doc.items);
        await figure(row.id).click({ position: { x: 15, y: 10 } });

        await more();
        const copy = await fire("arrange", () => btn("复制泳道").click());
        const selected = copy.items.find((e) => e.id === copy.selection.ids[0]);
        assert.equal(selected.shape, "container");
        assert.equal(selected.x, row.x);
        assert(Math.abs(selected.y - row.y - row.height) < 0.01);
        assert.equal(copy.items.length, doc.items.length + 5);
        assert(
          Math.abs(copy.items.find((e) => e.id === lanes[1].id).y - lanes[1].y - row.height) < 0.01,
        );
        await shot("lane-copy");
        const undo = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(undo.items, doc.items);
        await figure(row.id).click({ position: { x: 15, y: 10 } });
        await more();
        const height = p.getByLabel("行高", { exact: true }).first();
        await height.fill("168");
        const resized = await fire("arrange", () => height.press("Enter"));
        assert.equal(resized.items.find((e) => e.id === row.id).height, 168);
        await height.blur();
        const added = await fire("arrange", () => btn("下方添加泳道").click());
        assert.equal(added.items.length, doc.items.length + 1);
        assert.equal(added.items.find((e) => e.id === added.selection.ids[0]).height, 168);
      }
      if (subcategory === "gantt") {
        ganttId = doc.doc.id;
        const bar = doc.items.find((e) => e.task);
        assert.equal(doc.items.filter((e) => e.task).length, 7);
        const task = (s) => s.items.find((e) => e.id === bar.id).task;
        await figure(bar.id).click();
        const toolbar = p.getByRole("toolbar", { name: "甘特图" });
        const name = toolbar.getByLabel("任务名称");
        await name.fill("计划调研");
        const named = await fire("arrange", () => name.press("Enter"));
        assert.equal(task(named).name, "计划调研");
        assert(named.items.some((e) => e.raw_text === "计划调研"));
        const progress = toolbar.getByLabel("进度", { exact: true });
        await progress.fill("42");
        const updated = await fire("arrange", () => progress.press("Enter"));
        assert.equal(task(updated).progress, 42);
        assert.notEqual(updated.items.find((e) => e.id === bar.id).marker_path, bar.marker_path);
        await fire("arrange", () => toolbar.getByLabel("优先级").selectOption("2"));
        await fire("arrange", () => btn("里程碑", toolbar).click());
        await btn("任务日期", toolbar).click();
        const axis = toolbar.getByRole("combobox",{name:"扩展时间轴"});
        const extended = await fire("arrange",()=>axis.selectOption("12"));
        assert.equal(task(extended).months,12);
        assert.equal(task(extended).start,bar.task.start);
        assert.equal(task(extended).end,bar.task.end);
        assert.equal(extended.items.length,doc.items.length+6);
        assert(extended.items.filter(e=>e.task).every(e=>e.task.months===12));
        await shot("gantt-extended");
        await p.keyboard.press("Escape");
        const resetAxis=await fire("undo",()=>p.keyboard.press("Control+z"));
        assert.equal(task(resetAxis).months,6);
        await figure(bar.id).click();
        await btn("任务日期",toolbar).click();
        const duration = toolbar.getByLabel("工期", { exact: true });
        await duration.fill("12");
        const resized = await fire("arrange", () => duration.press("Enter"));
        assert.equal(task(resized).duration, 12);
        assert(resized.items.find((e) => e.id === bar.id).width < bar.width);
        await shot("gantt-task");
        await p.keyboard.press("Escape");
        await duration.waitFor({ state: "detached" });
        const undo = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.equal(task(undo).duration, bar.task.duration);
        assert.equal(task(undo).priority, 2);
        assert(task(undo).milestone);
        await figure(bar.id).click();
        await btn("任务日期", toolbar).click();
        const height = toolbar.getByLabel("行高", { exact: true });
        await height.fill("42");
        const taller = await fire("arrange", () => height.press("Enter"));
        assert.equal(task(taller).row_height, 42);
        const copy = await fire("arrange", () => btn("复制到末行", toolbar).click());
        assert.equal(copy.items.filter((e) => e.task).length, 8);
        const copied = copy.items.find((e) => e.id === copy.selection.ids[0]);
        assert.equal(copied.task.name, "计划调研");
        assert(copied.y > Math.max(...taller.items.filter((e) => e.task).map((e) => e.y)));
        const copiedName = toolbar.getByLabel("任务名称");
        await copiedName.fill("复核计划");
        const changed = await fire("arrange", () => copiedName.press("Enter"));
        assert.equal(task(changed).name, "计划调研");
        assert.equal(changed.items.find((e) => e.id === copied.id).task.name, "复核计划");
        await btn("任务计划", toolbar).click();
        const dialog = p.getByRole("dialog").filter({ hasText: "任务计划" });
        const check = (name) => dialog.getByRole("checkbox", { name, exact: true });
        assert(await check("复核计划").isDisabled());
        await dialog.getByRole("combobox", { name: "上级任务" }).selectOption(bar.id);
        await check("计划调研").check();
        await check("排除周末").check();
        await check("进度").uncheck();
        await dialog.getByLabel("休息日", { exact: true }).fill(bar.task.end);
        await btn("添加休息日", dialog).click();
        await check("将当前任务及后续任务顺延至可用工作日").check();
        const planned = await fire("arrange", () => btn("确定", dialog).click());
        const follow = (s) => s.items.find((e) => e.id === copied.id).task;
        assert(follow(planned).start > task(planned).end);
        assert.deepEqual(follow(planned).timing.plan.predecessors, [bar.id]);
        assert.equal(follow(planned).timing.conflict, false);
        const reverted = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(follow(reverted), follow(changed));
        await fire("redo", () => p.keyboard.press("Control+Shift+z"));
        await figure(copied.id).click();
        await btn("任务计划", toolbar).click();
        assert(await check("计划调研").isChecked());
        assert(!(await check("进度").isChecked()));
        assert.equal(await dialog.getByRole("combobox", { name: "上级任务" }).inputValue(), bar.id);
        assert.equal(follow(planned).timing.outline, "1.1");
        await shot("gantt-plan");
        const download = p.waitForEvent("download");
        await btn("导出排期", dialog).click();
        const schedule = JSON.parse(readFileSync(await (await download).path(), "utf8"));
        assert.equal(schedule.tasks.length, 8);
        assert.equal(schedule.tasks[7].plan.parent, schedule.tasks[0].id);
        const upload = (data) =>
          dialog.locator("input[type=file]").setInputFiles({
            name: "schedule.json",
            mimeType: "application/json",
            buffer: Buffer.from(JSON.stringify(data)),
          });
        await upload({ version: 0 });
        await dialog.getByRole("alert").waitFor();
        assert(await btn("确定", dialog).isDisabled());
        schedule.tasks[7].name = "导入复核";
        schedule.tasks[7].progress = 86;
        await upload(schedule);
        await btn("取消导入", dialog).click();
        assert.equal(follow(await scene()).name, "复核计划");
        await upload(schedule);
        await btn("取消导入", dialog).waitFor();
        await shot("gantt-file");
        const imported = await fire("arrange", () => btn("确定", dialog).click());
        assert.equal(follow(imported).name, "导入复核");
        assert.equal(follow(imported).progress, 86);
        assert.equal(follow(imported).timing.outline, "1.1");
        const restored = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(follow(restored), follow(planned));
        await figure(copied.id).click();
        await btn("任务计划", toolbar).click();
        await check("计划调研").uncheck();
        await check("按子任务汇总所有上级任务的起止日期").check();
        assert(await check("将当前任务及后续任务顺延至可用工作日").isDisabled());
        const summary = await fire("arrange", () => btn("确定", dialog).click());
        assert.equal(task(summary).start, follow(planned).start);
        assert.equal(task(summary).end, follow(planned).end);
        assert.equal(task(summary).progress, 42);
        assert.equal(summary.history.undo.length, restored.history.undo.length + 1);
        const manual = await fire("undo", () => p.keyboard.press("Control+z"));
        assert.deepEqual(task(manual), task(planned));
        assert.deepEqual(follow(manual), follow(planned));
      }
      if (subcategory === "security") {
        assert.equal(
          await group.locator("[draggable=true]").first().getAttribute("aria-label"),
          "防火墙",
        );
        await group.locator("[draggable=true]").first().hover();
        const preview = p.getByRole("tooltip").filter({ hasText: "防火墙" });
        await preview.waitFor();
        assert.equal(await preview.locator("circle").count(), 4);
        await p.keyboard.press("Escape");
        await preview.waitFor({ state: "detached" });
        assert(doc.items.some((e) => e.shape === "server_rack"));
      }
      if (subcategory === "bubble") {
        assert.equal(doc.items.length, 0);
        await fire("element_insert", () => group.locator("[draggable=true]").first().click());
        assert.equal((await scene()).items[0].shape, "circle");
        const viewport = p.locator("[data-canvas-viewport]");
        await fire("element_insert", () =>
          group
            .locator("[draggable=true]")
            .nth(1)
            .dragTo(viewport, { targetPosition: { x: 200, y: 290 } }),
        );
        assert.equal((await scene()).items.at(-1).shape, "ellipse");
      }
      if (["org", "mindmap"].includes(category) && subcategory !== "bubble") {
        const source = doc.items.find((e) => e.kind === "shape");
        await figure(source.id).click();
        await btn(category === "org" ? "添加下属" : "子主题").waitFor();
        await shot(category + "-tools");
        if (category === "org") {
          const toolbar = p.getByRole("toolbar", { name: "公司组织结构图" });
          orgId = doc.doc.id;
          await btn("重排分支", toolbar).hover();
          await p.locator('[data-canvas="branch-preview"]').waitFor();
          await btn("重排分支", toolbar).click();
          const reflow = await fire("arrange", () =>
            p.getByRole("menuitem", { name: "向右排列", exact: true }).click(),
          );
          assert(reflow.items.some((e, i) => e.x !== doc.items[i].x));
          const restore = await fire("undo", () => p.keyboard.press("Control+z"));
          assert.deepEqual(restore.items, doc.items);
          await figure(source.id).click();
          await btn("选择", toolbar).click();
          await shot("org-select");
          const branch = await fire("selection_by_kind", () =>
            p.getByRole("menuitem", { name: "整个分支", exact: true }).click(),
          );
          assert.equal(branch.selection.ids.length, 15);
          assert.equal(branch.history.undo.length, 0);
          await p.keyboard.press("Escape");
          await figure(source.id).click();
          const assistant = await fire("connected_shape_insert", () =>
            btn("插入助理", toolbar).click(),
          );
          assert.equal(assistant.items.at(-1).dash, "dash");
          assert(assistant.items.at(-2).x > source.x);
          await p.keyboard.press("Escape");
          await fire("undo", () => p.keyboard.press("Control+z"));
          await figure(source.id).click();
          const card = p.getByLabel("卡片样式", { exact: true });
          await card.selectOption("org_card");
          await p.waitForFunction(
            () => document.querySelector('select[aria-label="卡片样式"]')?.value === "org_card",
          );
          assert.equal((await scene()).items.find((e) => e.id === source.id).shape, "org_card");
          const photoMenu = async (label) => {
            assert.equal(
              await toolbar.getByRole("button", { name: "照片", exact: true }).count(),
              1,
            );
            await btn("照片", toolbar).click();
            await p.getByRole("menuitem", { name: label, exact: true }).click();
          };
          const uploadPhoto = async (label, width) => {
            const [chooser] = await Promise.all([
              p.waitForEvent("filechooser", { timeout: 8500 }),
              photoMenu(label),
            ]);
            return fire("arrange", async () =>
              chooser.setFiles({
                name: "card.svg",
                mimeType: "image/svg+xml",
                buffer: Buffer.from(
                  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="40"><rect width="100%" height="100%" fill="#85c5e3"/><circle r="9" cx="20" cy="14" fill="#fbdbba"/><path d="M4 40Q20 7 36 40" fill="#25476c"/></svg>`,
                ),
              }),
            );
          };
          const cardOf = (s) => s.items.find((e) => e.id === source.id);
          const firstPhoto = cardOf(await uploadPhoto("添加照片", 80));
          assert(Math.abs(firstPhoto.photo_rect[2] / firstPhoto.photo_rect[3] - 2) < 1e-6);
          await figure(source.id).locator("image").waitFor();
          const photo = cardOf(await uploadPhoto("更换照片", 40));
          assert.notEqual(photo.href, firstPhoto.href);
          assert(Math.abs(photo.photo_rect[2] - photo.photo_rect[3]) < 1e-6);
          await shot("org-photo");
          if (process.env.EM_NATIVE === "1") {
            const pixels = await call("native_canvas", {
              doc_id: doc.doc.id,
              page_id: doc.page.id,
              ids: [source.id],
              scale: 2,
              left: 10 - source.x * 2,
              top: 10 - source.y * 2,
              width: 300,
              height: 160,
            });
            const [x, y, w, h] = photo.photo_rect;
            const offset =
              4 * (300 * Math.floor(10 + 2 * (y + h * 0.35)) + Math.floor(10 + 2 * (x + w / 2)));
            const rgba = [...pixels.subarray(offset, offset + 4)];
            assert(
              rgba[0] > 225 && rgba[1] > 195 && rgba[2] > 160 && rgba[3] === 255,
              JSON.stringify(rgba),
            );
          }
          const removed = await fire("arrange", () => photoMenu("移除照片"));
          assert(!cardOf(removed).photo_rect);
          const withPhoto = await fire("undo", () => p.keyboard.press("Control+z"));
          assert.equal(cardOf(withPhoto).href, photo.href);
          await figure(source.id).locator("image").waitFor();
          const hidden = await fire("arrange", () => card.selectOption("rectangle"));
          assert(!cardOf(hidden).photo_rect);
          const back = await fire("arrange", () => card.selectOption("org_portrait"));
          assert.equal(cardOf(back).href, photo.href);
          assert(cardOf(back).photo_rect[3] < source.height * 0.55);
          await fire("arrange", () => card.selectOption("org_card"));
          assert((await call("export_svg", {})).includes(photo.href));
          assert((await call("export_pdf")).includes("/Subtype/Image"));
          await btn("字段映射", toolbar).click();
          const fields = p.getByRole("dialog").filter({ hasText: "字段映射" });
          await fields
            .getByRole("textbox", { name: /粘贴含表头/ })
            .fill("部门\t负责人\t新标题\n开发组\t甲\t研发一组\n测试组\t乙\t质量组");
          await fields.getByRole("combobox", { name: "新标题" }).selectOption("title");
          await shot("org-fields");
          const mapped = await fire("arrange", () => btn("应用", fields).click());
          assert.equal(mapped.items.find((e) => e.raw_text === "质量组").properties[0].value, "乙");
          const reset = await fire("undo", () => p.keyboard.press("Control+z"));
          assert(reset.items.some((e) => e.raw_text === "测试组" && !e.properties));
          await fire("redo", () => p.keyboard.press("Control+Shift+z"));
          await p.keyboard.press("Escape");
          await btn("添加下属", toolbar).waitFor({ state: "detached" });
          const picked = await fire("selection_pick", () => figure(source.id).click());
          assert.deepEqual(picked.selection.ids, [source.id]);
          await btn("添加下属", toolbar).waitFor();
        }
        if (category === "mindmap") {
          const tools = p.getByRole("toolbar", { name: "经典思维导图" });
          await btn("编号", tools).click();
          await p.getByRole("menuitem", { name: "A, B, C", exact: true }).hover();
          const all = p.getByRole("menuitemcheckbox", { name: "编号所有层", exact: true });
          await all.waitFor();
          await shot("mind-numbers");
          const numbered = await fire("arrange", () => all.click());
          assert.equal(
            numbered.items.find((e) => e.id === source.id).numbering.format,
            "upper_alpha",
          );
          assert(numbered.items.some((e) => e.text.some((l) => l.content.startsWith("A.A."))));
          assert.deepEqual(
            numbered.items.map((e) => e.raw_text),
            doc.items.map((e) => e.raw_text),
          );
          await shot("mind-numbered");
          await btn("编号", tools).click();
          const cleared = await fire("arrange", () =>
            p.getByRole("menuitem", { name: "移除编号" }).click(),
          );
          assert.deepEqual(cleared.items, doc.items);
          mindId = doc.doc.id;
          const leaf = doc.items.find((e) => e.raw_text === "渠道合作");
          await figure(leaf.id).click();
          await btn("标记", tools).click();
          const marked = await fire("arrange", () =>
            p.getByRole("menuitemcheckbox", { name: /星标/ }).click(),
          );
          const flagged = marked.items.find((e) => e.id === leaf.id);
          assert.equal(flagged.raw_text, "渠道合作");
          assert.equal(flagged.topic_mark, "star");
          assert(flagged.text[0].content.startsWith("★ "));
          await btn("关系线", tools).click();
          const linked = await fire("arrange", () =>
            p.getByRole("menuitem", { name: /新版上线/ }).click(),
          );
          const relation = linked.items.find((e) => e.topic_relation);
          assert.equal(relation.connector_kind, "curved");
          assert.equal(relation.end_arrow, "open");
          assert.equal(relation.dash, "dash");
          assert.equal(linked.selection.ids[0], relation.id);
          const undone = await fire("undo", () => p.keyboard.press("Control+z"));
          assert.deepEqual(undone.items, marked.items);
          await fire("redo", () => p.keyboard.press("Control+Shift+z"));
          const picked = await fire("selection_pick", () => figure(source.id).click());
          assert.deepEqual(picked.selection.ids, [source.id]);
          await btn("子主题", tools).waitFor();
        }
        const added = await fire("connected_shape_insert", () => p.keyboard.press("Tab"));
        assert.equal(added.items.length, doc.items.length + (category === "mindmap" ? 3 : 2));
        assert.equal(added.items.at(-1).end_arrow, "none");
        assert.equal(
          added.items.at(-1).connector_kind,
          category === "org" ? "orthogonal" : "curved",
        );
        await p.keyboard.press("Escape");
      }
    }
    await tab("网站访问量趋势图").click();
    await guide.getByText("常用图表").first().waitFor();
    await p.setViewportSize({ width: 595, height: 740 });
    await guide.waitFor({ state: "detached" });
    await lib.waitFor();
    await shot("compact");
    await tab("首页").click();
    await btn("图表").click();
    await btn("折线图").click();
    await fire("doc_new_from_template", () => btn("网站访问量趋势图").click());
    await p.waitForFunction(() => {
      const page = document.querySelector("[data-canvas=page]")?.getBoundingClientRect();
      const view = document.querySelector("[data-canvas-viewport]")?.getBoundingClientRect();
      return page && view && page.width > 0 && page.left >= view.left && page.right <= view.right;
    });
    await shot("compact-fit");
    assert.deepEqual(errors, []);
  });
  await withBridge(db, async (call) => {
    const org = await call("doc_open", { id: orgId, zoom: 1 });
    assert.equal(org.scene.items.find((e) => e.raw_text === "研发一组").properties[0].value, "甲");
    const card = org.scene.items.find((e) => e.photo_rect);
    assert(card && card.raw_text === "股东大会");
    const original = await call("asset_get", { id: card.href.slice(6) });
    const file = await call("project", { kind: "export", id: orgId });
    const copy = await call("project", { kind: "import", data: file.data });
    const copied = copy.scene.items.find((e) => e.photo_rect);
    assert.equal(copied.href, card.href); // 同库导入按字节去重
    assert.notEqual(copied.id, card.id);
    exportedPhoto = { file, card, original };
    assert.equal(
      (await call("asset_get", { id: copied.href.slice(6) })).data_url,
      original.data_url,
    );
    await call("selection_pick", {
      x: copied.x + copied.width / 2,
      y: copied.y + copied.height / 2,
      zoom: 1,
      additive: false,
    });
    const dupe = await call("clipboard", { action: "duplicate", zoom: 1 });
    assert.equal(dupe.items.filter((e) => e.href === copied.href).length, 2);
    const mind = await call("doc_open", { id: mindId, zoom: 1 });
    assert(mind.scene.items.some((e) => e.topic_mark === "star" && e.raw_text === "渠道合作"));
    assert(mind.scene.items.some((e) => e.topic_relation));
    const gantt = await call("doc_open", { id: ganttId, zoom: 1 });
    const saved = gantt.scene.items.find((e) => e.task?.name === "计划调研");
    assert.equal(saved.task.progress, 42);
    assert(saved.task.milestone);
    const review = gantt.scene.items.find((e) => e.task?.name === "复核计划");
    assert.deepEqual(review.task.timing.plan, {
      predecessors: [saved.id],
      parent: saved.id,
      weekdays: true,
      holidays: [saved.task.end],
    });
    assert(review.task.start > saved.task.end);
    const { scene } = await call("doc_open", { id: chartId, zoom: 1 });
    assert.equal(scene.doc.workspace.subcategory, "line");
    const { data_url } = await call("asset_get", {
      id: scene.items.find((e) => e.kind === "image").href.slice(6),
    });
    assert(Buffer.from(data_url.split(",")[1], "base64").toString().includes("local-chart-v1"));
  });
  await withBridge(join(root, "independent.db"), async (call) => {
    const { file, card, original } = exportedPhoto;
    const imported = await call("project", { kind: "import", data: file.data });
    const copy = imported.scene.items.find((e) => e.photo_rect);
    assert.notEqual(copy.href, card.href);
    assert.equal((await call("asset_get", { id: copy.href.slice(6) })).data_url, original.data_url);
  });
  for (const lang of ["zh", "zh-TW", "en"]) {
    await withBridge(":memory:", async (call, url) => {
      await useSvgFixture(call);
      const labels = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
      const view = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: 1454, height: 902 },
      });
      view.setDefaultTimeout(5500);
      await view.goto(url);
      const openCategory = (name) =>
        view.getByRole("button", { name, exact: true }).first().click();
      await openCategory(labels.start.category.flowchart);
      await openCategory(labels.start.sub.swimlane);
      const response = view.waitForResponse((r) => r.url().endsWith("/doc_new_from_template"));
      await view.locator('button[data-template="purchase"]').last().click();
      const documentScene = await (await response).json();
      const id = documentScene.items.find((e) => e.shape === "container").id;
      const row = view.locator('[data-element-id="' + id + '"]').first();
      await row.click({ position: { x: 15, y: 10 } });
      const toolbar = view.getByRole("toolbar", { name: labels.start.sub.swimlane });
      const more = toolbar.getByRole("button", { name: labels.interaction.more, exact: true });
      await more.waitFor();
      for (const width of [1454, 960, 595]) {
        await view.setViewportSize({ width, height: width === 595 ? 740 : 902 });
        for (const expanded of [false, true]) {
          if ((await more.getAttribute("aria-expanded")) !== String(expanded)) await more.click();
          await view.evaluate(
            () =>
              new Promise((resolve) =>
                requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
              ),
          );
          const selected = await row.boundingBox();
          const area = await toolbar.boundingBox();
          assert(
            area.y + area.height <= selected.y || area.y >= selected.y + selected.height,
            lang + " " + width + " 工具栏覆盖了选中的泳道",
          );
          const ok = await toolbar.evaluate((el) => {
            const box = el.getBoundingClientRect();
            return (
              box.width > 0 &&
              box.left >= 0 &&
              box.right <= innerWidth &&
              box.bottom <= innerHeight &&
              el.scrollWidth <= el.clientWidth + 1 &&
              [...el.querySelectorAll("button,input")].every((button) => {
                const b = button.getBoundingClientRect();
                return (
                  b.left >= box.left - 1 && b.right <= box.right + 1 && b.bottom <= box.bottom + 1
                );
              })
            );
          });
          assert(ok, lang + " " + width + " " + expanded + " 泳道控件超出工具栏");
          if (expanded && process.env.EM_SHOTS)
            await view.screenshot({
              path: join(process.env.EM_SHOTS, "lanes-" + lang + "-" + width + ".png"),
            });
        }
      }
      await view.close();
      console.log(lang, "lane controls fit 595 / 960 / 1454");
    });
  }
  console.log("workspace smoke passed");
} catch (e) {
  await shot("fail");
  console.warn(errors);
  throw e;
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
