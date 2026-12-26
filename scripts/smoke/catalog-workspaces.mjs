import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const zh = JSON.parse(readFileSync("src/i18n/locales/zh.json", "utf8"));
const inventory = [];
const issues = [];
// 在同一选区连续改变窗口，逐个命中可见的工具。保留禁用项，不执行修改命令。
async function inspectTools(p, stage, template) {
  for (const width of [1454, 960, 595]) {
    await p.setViewportSize({ width, height: 902 });
    await p.mouse.move(1, 1);
    await p.evaluate(() => new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(() => resolve(true)))));
    const tools = await stage.getByRole("toolbar").evaluateAll((bars) =>
      bars.flatMap((bar) => {
        const name = bar.getAttribute("aria-label");
        const rows = [];
        for (const el of bar.querySelectorAll("button,input,select,textarea")) {
          const rect = el.getBoundingClientRect();
          if (!rect.width || !rect.height || getComputedStyle(el).visibility === "hidden") continue;
          const label = el.getAttribute("aria-label") || el.title || el.innerText?.trim() ||
            el.labels?.[0]?.innerText || el.type;
          const disabled = el.matches(':disabled,[aria-disabled=true]');
          const visible = () => {
            const r = el.getBoundingClientRect();
            return el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
          };
          if (!disabled && !visible()) el.scrollIntoView({block:"nearest", inline:"nearest"});
          rows.push({name, label, disabled, hit: visible()});
        }
        return rows;
      }),
    );
    inventory.push({template,width,tools});
    for(const row of tools)
      if(!row.disabled && !row.hit) issues.push([template,width,row.name,row.label]);
  }
  await p.setViewportSize({width:1454,height:902});
}

// 每张模板实际选一个代表对象，检查上下文工具和只读预演。
async function checkSample(p, scene, call) {
  const { category, subcategory, template } = scene.doc.workspace;
  const examples = {
    weekly: "项目经理汇总",
    release: "验证通过？",
    order: "库存充足？",
    leave: "部门经理审批",
    support: "问题分类与分级",
    purchase: "填写采购申请",
    invoice: "开具发票",
    signup: "验证码正确？",
    alarm: "告警分级",
    vending: "顾客",
    assemble: "A1 来料检验",
    audit_finance: "内部控制测试",
    mind_brace: "基础架构",
    net_security: "防火墙",
    net_datacenter: "出口路由器",
    net_wireless: "AP-1",
    arch_system: "网站前端",
    arch_deploy: "Web 1",
    arch_cloud: "负载均衡",
    arch_microservice: "订单服务",
    common_funnel: "注册 4800",
    common_kanban: "整理客户反馈",
    common_fishbone: "交期延误",
    common_list: "○",
    common_pyramid: "尊重需求",
  };
  const chart = category === "chart" && subcategory !== "gantt";
  const table = ["common_table", "common_compare"].includes(template);
  const node = scene.items.find((i) =>
    chart
      ? i.kind === "image"
      : subcategory === "gantt"
        ? i.task
        : subcategory === "timeline"
          ? i.timeline_field?.role === "date" && i.timeline_field.index === 1
          : template === "org_matrix"
            ? i.diagram_part?.role === "matrix_member"
            : table
              ? i.table_cell
              : examples[template]
                ? i.raw_text === examples[template]
                : i.kind === "shape" && i.raw_text && !i.locked,
  );
  const stage = p.locator("[data-editor-stage]");
  const toolbar = stage.getByRole("toolbar").first();
  const preview = stage.locator("[data-canvas=operation-preview]");
  const btn = (name) => stage.getByRole("button", { name, exact: true }).first();
  if (template === "common_concept") {
    await stage.locator("[data-canvas=relation-words] rect").first().click();
    await stage.locator("textarea, [contenteditable=true]").first().waitFor();
    await p.keyboard.press("Escape");
  } else {
    assert(node, template);
    const el = p.locator('g[data-element-id="' + node.id + '"]').first();
    if (chart) {
      // 图表数据点有自己的悬停热区。实点图中央，同时覆盖命中数据点和空白两种情况。
      const b = await el.boundingBox();
      assert(b);
      await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/selection_pick")),
        p.mouse.click(b.x + b.width / 2, b.y + b.height / 2),
      ]);
    } else await el.click();
    if (
      ["weekly", "release", "signup", "arch_microservice", "net_security", "org_matrix"].includes(
        template,
      )
    ) {
      await stage
        .locator("[data-canvas=selection-cues] path")
        .first()
        .waitFor({ state: "attached" });
    }
    let probe;
    if (chart) {
      await toolbar.getByRole("button").nth(1).hover();
      const compare = stage.locator("[data-chart-compare]");
      await compare.waitFor();
      assert.equal(await compare.locator("img").count(), 2);
      const range = compare.getByRole("slider");
      await range.hover({ steps: 16 });
      const previous = await compare.locator("[aria-live]").textContent();
      await range.press("ArrowRight");
      assert.notEqual(await compare.locator("[aria-live]").textContent(), previous);
      await p.keyboard.press("Escape");
      await compare.waitFor({ state: "detached" });
      const variant = toolbar.getByRole("button").nth(1);
      assert(await variant.evaluate((el) => el === document.activeElement));
      await variant.press("ArrowDown");
      await range.waitFor();
      assert(await range.evaluate((el) => el === document.activeElement));
      await p.keyboard.press("Escape");
      await compare.waitFor({ state: "detached" });
    } else if (subcategory === "timeline") {
      await btn("编辑时间线").click();
      const dialog = p.getByRole("dialog", { name: "编辑时间线" });
      const previewPane = dialog.getByRole("region", { name: "时间线预览" });
      const date = dialog.getByLabel("日期 2", { exact: true });
      assert(await date.evaluate((input) => document.activeElement === input), template);
      const dates = previewPane.locator('[data-timeline-field="date"]');
      await dates.first().waitFor();
      assert.equal(await dates.count(), node.timeline_field.count, template);
      const draft = dialog.getByLabel("事件 2", { exact: true });
      await draft.fill("预览");
      await previewPane.locator("svg").getByText("预览", { exact: true }).waitFor();
      await dialog.getByRole("button", { name: "取消" }).click();
      await dialog.waitFor({ state: "hidden" });
      probe = stage.locator("[data-structure=event]");
    } else if (table) {
      await toolbar.waitFor();
      await el.click();
      probe = btn("右侧插入列");
    } else if (template === "common_fishbone") probe = btn("上方添加类别");
    else if (category === "org" || category === "mindmap")
      probe = btn(category === "org" ? "添加下属" : "子主题");
    else if (["flowchart", "architecture", "network"].includes(category))
      probe = toolbar.locator("button[title]").first();
    else if (template === "common_kanban")
      await stage
        .getByRole("toolbar", { name: "看板" })
        .getByText(/状态.*待办/)
        .waitFor();
    else await toolbar.waitFor();
    if (probe) {
      await probe.hover();
      await preview.waitFor({ state: "attached" });
      await p.mouse.move(8, 8);
      await preview.waitFor({ state: "detached" });
    }
    const current = await call("scene_get", { zoom: 1 });
    assert(current.selection?.ids.includes(node.id), template);
  }
  if (process.env.EM_TEMPLATE_TOOLS) await inspectTools(p, stage, template);
  const after = await call("scene_get", { zoom: 1 });
  assert.deepEqual(after.history, scene.history);
  assert.deepEqual(after.items, scene.items);
}

const browser = await launchSmokeBrowser();
try {
  const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
  p.setDefaultTimeout(4500);
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  await withBridge(
    ":memory:",
    async (call, url) => {
      const { categories } = await call("template_catalog", { zoom: 1 });
      await useSvgFixture(call);
      await p.goto(url);
      const tips = new Map();
      let count = 0,
        total = 0;
      for (const category of categories.filter((c) => c.id !== "featured")) {
        for (const sub of category.subcategories.filter((s) => s.id !== "all")) {
          const chart = category.id === "chart" && sub.id !== "gantt";
          count++;
          for (const template of sub.templates) {
            await p
              .getByRole("button", { name: zh.start.category[category.id], exact: true })
              .first()
              .click();
            await p
              .getByRole("button", { name: new RegExp("^" + zh.start.sub[sub.id] + "( NEW)?$") })
              .first()
              .click();
            const response = p.waitForResponse((r) => r.url().endsWith("/doc_new_from_template"));
            await p
              .getByRole("button", { name: zh.template[template.id], exact: true })
              .last()
              .click();
            const scene = await (await response).json();
            assert.deepEqual(scene.doc.workspace, {
              category: category.id,
              subcategory: sub.id,
              template: template.id,
            });
            const guide = p.locator("[data-editor-panel=guide]");
            await guide.waitFor();
            assert.equal(
              await guide.locator("h3").textContent(),
              chart ? "常用图表" : zh.start.sub[sub.id],
            );
            assert(scene.items.length > 0);
            if (chart) {
              assert.equal(scene.items.filter((i) => i.kind === "image").length, 1);
              await p.locator("[data-element-id] image").waitFor();
              await guide
                .getByRole("button", { name: zh.start.sub[sub.id], exact: true })
                .waitFor();
            } else {
              const palette = p.locator('[data-library="workspace"] [draggable=true]');
              await palette.first().waitFor();
              assert.equal(await palette.count(), 8, sub.id);
              await guide.locator("li button").first().click();
              const text = await guide.locator("li p").first().textContent();
              assert(text.length > 12 && !text.includes("guide."), sub.id);
              assert(
                !tips.has(text) || tips.get(text) === sub.id,
                sub.id + " shares instructions with " + tips.get(text),
              );
              tips.set(text, sub.id);
              assert((await guide.locator("li div button").count()) > 0, sub.id);
              await guide.getByRole("searchbox").fill(text.slice(0, 6));
              assert.equal(
                await guide.locator("li button").first().textContent(),
                zh.start.sub[sub.id],
              );
              await guide.getByRole("searchbox").fill("");
            }
            try {
              await checkSample(p, scene, call);
            } catch (e) {
              const message = template.id + " " + String(e).slice(0, 740);
              console.error(message);
              errors.push(message);
              await p.keyboard.press("Escape");
            }
            total++;
            await p.getByRole("tab", { name: "首页", exact: true }).click();
          }
        }
        console.log(category.id, total);
      }
      if (process.env.EM_TEMPLATE_TOOLS) {
        writeFileSync(process.env.EM_TEMPLATE_TOOLS, JSON.stringify({inventory,issues}));
        assert.equal(inventory.length, total * 3);
        assert.deepEqual(issues, []);
      }
      assert.deepEqual(errors, []);
      assert.equal(tips.size, 36);
      console.log("catalog OK", count, "subcategories", total, "templates");
    },
    undefined,
    240000,
  );
} finally {
  await browser.close();
}
