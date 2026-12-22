import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-structure-"));
const db = join(root, "test.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1536, height: 950 } });
p.setDefaultTimeout(4500);
const errors = [];
p.on("pageerror", (e) => errors.push(e.message));
const btn = (name) => p.getByRole("button", { name, exact: true }).first();
const figure = (id) => p.locator('g[data-element-id="' + id + '"]').first();
const grip = (kind) => p.locator('[data-structure="' + kind + '"]');
const center = async (locator) => {
  const b = await locator.boundingBox();
  assert(b);
  return [b.x + b.width / 2, b.y + b.height / 2];
};
const fire = async (cmd, perform) => {
  const [r] = await Promise.all([
    p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
    perform(),
  ]);
  assert(r.ok(), await r.text());
  return r.json();
};
const start = async (category, sub, template) => {
  console.log(template);
  await p.getByRole("tab", { name: "首页", exact: true }).click();
  await btn(category).click();
  await btn(sub).click();
  const doc = await fire("doc_new_from_template", () =>
    p.getByRole("button", { name: template, exact: true }).last().click(),
  );
  await p.locator("[data-canvas=page]").waitFor();
  return doc;
};
async function drag(kind, at, cancel = false) {
  const from = await center(grip(kind));
  await p.mouse.move(...from);
  await p.mouse.down();
  await fire("structure_preview", () => p.mouse.move(...at, { steps: 6 }));
  if (cancel) {
    await p.keyboard.press("Escape");
    await p.mouse.up();
    return;
  }
  return fire("arrange", () => p.mouse.up());
}
const undo = () => fire("undo", () => btn("撤销").click());
let saved;
try {
  await withBridge(
    db,
    async (call, url) => {
      await useSvgFixture(call);
      await p.goto(url);
      const scene = () => call("scene_get", { zoom: 1 });
      const alarm = await start("流程图", "事件流程图", "设备告警事件流程");
      const level = alarm.items.find((i) => i.diagram_part?.role === "alarm_level");
      await figure(level.id).click();
      await p
        .getByRole("combobox", { name: "追踪路径" })
        .selectOption({ label: "→ 严重告警 · 是 · 电话通知值班工程师" });
      const pulses = p.locator(".flow-direction");
      await pulses.first().waitFor({ state: "attached" });
      assert(
        await pulses.first().evaluate(async (line) => {
          const first = getComputedStyle(line).strokeDashoffset;
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          return line.getTotalLength() > 0 && getComputedStyle(line).strokeDashoffset !== first;
        }),
      );
      const head = p.locator("[data-flow-head]").first();
      const movingHead = async (count) => {
        if (count) {
          await p.waitForFunction(
            (n) => document.querySelectorAll("[data-flow-head]").length === n,
            count,
          );
        }
        await head.waitFor({ state: "visible" });
        // 对比同一个亮点不同帧的位置，防止仅有线宽或颜色变化也通过检查。
        assert(
          await head.evaluate(async (el) => {
            const a = el.getBoundingClientRect();
            for (let n = 0; n < 60; n++) {
              await new Promise((resolve) => requestAnimationFrame(resolve));
              const b = el.getBoundingClientRect();
              if (!el.isConnected || !b.width) return false;
              if (Math.hypot(b.x - a.x, b.y - a.y) > 3) return true;
            }
            return false;
          }),
        );
      };
      await movingHead();
      const selected = await pulses.count();
      assert(selected > 1);
      await btn("播放流向").click();
      assert.equal(await pulses.count(), selected);
      await btn("退出追踪").click();
      await fire("structure_preview", () => btn("生成双出口").hover());
      assert.equal((await scene()).items.length, alarm.items.length);
      const fork = await fire("arrange", () => btn("生成双出口").click());
      assert.equal(fork.items.length, alarm.items.length + 4);
      assert.deepEqual((await undo()).items, alarm.items);
      await p.getByRole("tab", { name: "视图", exact: true }).click();
      for (const width of [595, 960, 1454]) {
        await p.setViewportSize({ width, height: 950 });
        for (const node of [btn("更多视图选项"), p.getByRole("checkbox", { name: "流向动效" })]) {
          const [x, y] = await center(node);
          assert(x < width && x > 0 && y > 0);
          assert(
            await node.evaluate((el) => {
              const b = el.getBoundingClientRect();
              return el.contains(document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2));
            }),
          );
        }
      }
      const toggle = p.getByRole("checkbox", { name: "流向动效" });
      await toggle.click();
      await p.keyboard.press("Escape");
      await movingHead(alarm.items.filter((i) => i.kind === "connector").length);
      await p.emulateMedia({ reducedMotion: "reduce" });
      await p.getByText("系统已减弱动效", { exact: true }).waitFor();
      assert.equal(await head.isVisible(), false);
      await p.emulateMedia({ reducedMotion: "no-preference" });
      await movingHead();
      assert.equal(await pulses.count(), alarm.items.filter((i) => i.kind === "connector").length);
      const [lineX, lineY] = await pulses.evaluateAll((lines) => {
        const line = lines.sort((a, b) => b.getTotalLength() - a.getTotalLength())[0];
        const pt = line
          .getPointAtLength(line.getTotalLength() * 0.35)
          .matrixTransform(line.getScreenCTM());
        return [pt.x, pt.y];
      });
      await fire("selection_pick", () => p.mouse.click(lineX, lineY));
      await movingHead(1);
      assert.equal(await pulses.count(), 1);
      await fire("selection_pick", () => figure(level.id).click());
      await movingHead(3);
      assert.equal(await pulses.count(), 3);
      await p.getByRole("combobox", { name: "追踪路径" }).selectOption({ index: 1 });
      await toggle.click();
      await head.waitFor({ state: "detached" });
      assert.equal(await p.getByRole("combobox", { name: "追踪路径" }).inputValue(), "");
      const tree = await start("思维导图", "树形思维导图", "产品功能树");
      const login = tree.items.find((i) => i.raw_text === "注册登录");
      const next = tree.items.find((i) => i.raw_text === "协同办公");
      await figure(login.id).click();
      const at = await center(figure(next.id));
      await drag("parent", at, true);
      assert.deepEqual((await scene()).items, tree.items);
      const moved = await drag("parent", at);
      assert(
        moved.selection.structure.paths.some((path) => path.incoming && path.name === "协同办公"),
      );
      assert.deepEqual((await undo()).items, tree.items);
      const range = await start("常用图示", "时间线", "日期区间时间线");
      const date = range.items.find(
        (i) => i.timeline_field?.role === "date" && i.timeline_field.index === 1,
      );
      await figure(date.id).click();
      const end = await center(grip("end"));
      const changed = await drag("end", [end[0] + 24, end[1]]);
      assert.notEqual(changed.selection.timeline.rows[2].date, "2026-03-01");
      await undo();
      await figure(date.id).click();
      const added = await fire("arrange", () => grip("event").click());
      assert.equal(added.selection.timeline.rows.length, 6);
      assert.equal(added.selection.timeline.rows[2].event, "新事件");
      assert.deepEqual((await undo()).items, range.items);
      const pinDoc = await start("常用图示", "时间线", "水平标注时间线");
      const first = (doc, role) =>
        doc.items.find((e) => e.timeline_field?.role === role && e.timeline_field.index === 0);
      await figure(first(pinDoc, "event").id).click();
      await grip("callout").focus();
      await fire("structure_preview", () => p.keyboard.press("Shift+ArrowDown"));
      await p.keyboard.press("Escape");
      assert.deepEqual((await scene()).items, pinDoc.items);
      const pin = await center(grip("callout"));
      const anchor = await center(figure(first(pinDoc, "marker").id));
      const flipped = await drag("callout", [pin[0], anchor[1] + (anchor[1] - pin[1]) * 1.4]);
      const side = (doc) => first(doc, "pin").y - first(doc, "marker").y;
      assert(side(flipped) * side(pinDoc) < 0);
      assert.deepEqual((await undo()).items, pinDoc.items);
      const ap = await start("网络图", "无线网络图", "无线网络覆盖图");
      const device = ap.items.find((i) => i.raw_text === "AP-1");
      await figure(device.id).click();
      const point = await center(grip("radius"));
      const grown = await drag("radius", [point[0] + 22, point[1]]);
      const coverage = (doc) =>
        doc.items.find(
          (i) =>
            i.diagram_part?.role === "coverage" &&
            i.diagram_part.series === device.diagram_part.series,
        );
      assert(coverage(grown).width > coverage(ap).width);
      assert.deepEqual((await undo()).items, ap.items);
      const deploy = await start("架构图", "部署架构图", "部署架构图");
      const server = deploy.items.find((i) => i.raw_text === "Web 1");
      const destination = deploy.items.find((i) => i.raw_text === "可用区 B");
      await figure(server.id).click();
      const landing = await center(figure(destination.id));
      const placed = await drag("place", landing);
      assert.equal(placed.selection.structure.owner, "可用区 B");
      assert.deepEqual((await undo()).items, deploy.items);
      const chart = await start("图表", "折线图", "网站访问量趋势图");
      const image = figure(chart.items.find((i) => i.kind === "image").id).locator("image");
      await image.hover();
      const data = p.locator("[data-canvas=chart-points] path").first();
      await data.waitFor({ state: "attached" });
      const pt = await center(data);
      await p.mouse.move(...pt);
      await p.getByRole("tooltip").filter({ hasText: / · / }).first().waitFor();
      await p.mouse.move(10, 10);
      const search = p.locator("aside").getByRole("searchbox").first();
      await search.fill("ER");
      const er = await fire("arrange", () => btn("ER 实体").click());
      assert.equal(er.items.filter((i) => i.diagram_part?.role === "entity").length, 2);
      assert.equal(er.selection.ids.length, 4);
      await p.getByLabel("字段名与类型").fill("FK code : int");
      const field = await fire("arrange", () => btn("添加字段").click());
      assert(field.items.some((i) => i.raw_text === "FK code : int"));
      saved = field.doc.id;
      assert.deepEqual(errors, []);
    },
    undefined,
    100000,
  );
  await withBridge(db, async (call) => {
    const restored = await call("doc_open", { id: saved, zoom: 1 });
    assert(restored.scene.items.some((i) => i.raw_text === "FK code : int"));
  });
  console.log("Structure UI passed");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
