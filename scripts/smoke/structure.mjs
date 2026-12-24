import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-structure-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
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
  await p
    .getByRole("button", { name: new RegExp("^" + sub + "( NEW)?$") })
    .first()
    .click();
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
        const right = btn("向右滚动视图工具");
        const left = btn("向左滚动视图工具");
        if (width < 1000) {
          await right.click();
          const checks = p.locator(".view-checks");
          const visible = (node) =>
            node.evaluate((el) => {
              const b = el.getBoundingClientRect();
              return [b.left + 1, b.right - 1].every((x) =>
                el.contains(document.elementFromPoint(x, b.y + b.height / 2)),
              );
            });
          assert(await visible(checks), "翻页后显示组应完整可见");
          await left.click();
          assert(await visible(btn("从首页开始")));
          const last = p.getByRole("checkbox", { name: "极速连接模式", exact: true });
          await p.getByRole("checkbox", { name: "动作按钮", exact: true }).focus();
          // macOS WebKit 通过 Option + Tab 遍历全部控件，普通 Tab 只访问表单输入。
          const fullTab = process.platform === "darwin" && browser.browserType().name() === "webkit";
          await p.keyboard.press(fullTab ? "Alt+Tab" : "Tab");
          assert(await last.evaluate((el) => document.activeElement === el));
          assert(await visible(last), "键盘焦点不能被流向开关遮住");
          await btn("从首页开始").focus();
          assert(await visible(btn("从首页开始")));
        } else {
          await right.waitFor({ state: "hidden" });
        }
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
      // 实测屏幕上的外径（含描边）和引线宽度，缩小后亮点不能盖住整段短线。
      for (const [percent, diameter] of [[25, 3.25], [50, 3.75], [100, 5], [200, 5]]) {
        await btn("缩放预设").click();
        await p.getByRole("option", { name: percent + "%", exact: true }).click();
        await p.waitForFunction(
          (value) => Math.abs(document.querySelector('[data-flow-head]')?.getScreenCTM()?.a - value) < 0.00005,
          (percent / 100) * (96 / 72),
        );
        const dims = await head.evaluate((el) => {
          const scale = el.getScreenCTM().a;
          const trail = el.parentNode.querySelector(".flow-direction");
          return [
            (2 * el.r.baseVal.value + parseFloat(getComputedStyle(el).strokeWidth)) * scale,
            parseFloat(getComputedStyle(trail).strokeWidth) * scale,
            parseFloat(getComputedStyle(el.parentNode.parentNode.querySelector(".flow-static")).strokeWidth) * scale,
          ];
        });
        assert(Math.abs(dims[0] - diameter) < 0.05, String(dims));
        assert(dims[1] > 0 && Math.abs(dims[1] - Math.min(dims[2], diameter / 4)) < 0.05, String(dims));
        assert.equal(await p.locator(".flow-static:visible").count(), 0);
      }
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
      const mid = await center(grip("range"));
      const shifted = await drag("range", [mid[0] + 17, mid[1]]);
      const dates = shifted.selection.timeline.rows;
      assert.notEqual(dates[1].date, "2026-02-01");
      assert.equal(Date.parse(dates[2].date) - Date.parse(dates[1].date), 28 * 86400000);
      assert.deepEqual((await undo()).items, range.items);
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
      const arrow = await start("常用图示", "时间线", "箭头时间线");
      const firstStep = arrow.items.find((i) => i.raw_text === "项目启动");
      await figure(firstStep.id).click();
      await btn("反转时间轴").hover();
      await p.locator("[data-canvas=operation-preview]").waitFor({ state: "attached" });
      const reversed = await fire("arrange", () => btn("反转时间轴").click());
      assert(
        reversed.items.find((i) => i.id === firstStep.id).x >
          reversed.items.find((i) => i.raw_text === "持续运营").x,
      );
      assert.deepEqual((await undo()).items, arrow.items);
      const fish = await start("常用图示", "鱼骨图", "交期延误鱼骨图");
      await figure(fish.items.find((i) => i.raw_text === "交期延误").id).click();
      const extended = await fire("arrange", () => btn("上方添加类别").click());
      assert(extended.items.length > fish.items.length);
      assert.deepEqual((await undo()).items, fish.items);
      const table = await start("常用图示", "清单与表格", "项目成员信息表");
      const cell = table.items.find((i) => i.table_cell);
      await figure(cell.id).click();
      const gripAt = await center(p.locator("[data-table-move]"));
      await p.mouse.move(...gripAt);
      await fire("selection_set", () => p.mouse.down());
      await fire("gesture_begin", () => p.mouse.move(gripAt[0] + 38, gripAt[1] + 25, { steps: 7 }));
      await fire("gesture_end", () => p.mouse.up());
      const movedCells = (await scene()).items.filter((i) => i.table_cell);
      const offset = movedCells[0].x - cell.x;
      assert(offset > 0);
      assert(
        movedCells.every(
          (i) => Math.abs(i.x - table.items.find((j) => j.id === i.id).x - offset) < 0.01,
        ),
      );
      assert.deepEqual((await undo()).items, table.items);
      const creative = await start("流程图", "创意流程图", "创意筛选流程");
      const line = creative.items.find((i) => i.kind === "connector" && !i.raw_text);
      const atLine = await figure(line.id)
        .locator("path")
        .first()
        .evaluate((path) => {
          const pt = path
            .getPointAtLength(path.getTotalLength() / 2)
            .matrixTransform(path.getScreenCTM());
          return [pt.x, pt.y];
        });
      await p.mouse.move(...atLine);
      const gap = p.locator("[data-insert-gap=splice]");
      await gap.hover();
      await p
        .locator("[data-canvas=workspace-hover] [data-canvas=operation-preview]")
        .waitFor({ state: "attached" });
      assert.deepEqual((await scene()).items, creative.items);
      const inserted = await fire("arrange", () => gap.click());
      assert.equal(inserted.items.length, creative.items.length + 2);
      assert.deepEqual((await undo()).items, creative.items);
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
      const lastEvent=pinDoc.items.find(e=>e.timeline_field?.role==="event" && e.timeline_field.index===e.timeline_field.count-1);
      await figure(lastEvent.id).click();
      const appended=await fire("arrange",()=>btn("追加事件").click());
      assert.equal(appended.selection.timeline.rows.length,lastEvent.timeline_field.count+1);
      assert.equal(appended.selection.timeline.rows.at(-1).event,"新事件");
      const trimmed=await fire("arrange",()=>btn("删除事件").click());
      assert.equal(trimmed.selection.timeline.rows.length,lastEvent.timeline_field.count);
      assert.equal(trimmed.items.length,pinDoc.items.length);
      await undo();
      assert.deepEqual((await undo()).items,pinDoc.items);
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
  await withBridge(":memory:", async (call, url) => {
    await useSvgFixture(call);
    const cmd = (command, args) => call(command, { ...args, zoom: 1 });
    await cmd("doc_new", { title: "容器整理" });
    await cmd("page", { action: { kind: "resize", width: 780, height: 470 } });
    const add = (shape, x, y, width = 120, height = 84) =>
      cmd("element_insert", { shape, x, y, width, height, exact: true });
    const frame = (await add("container", 44, 107, 692, 274)).selection.ids[0];
    for (const [x, y, width, content] of [[64, 117, 500, "生产环境"], [50, 406, 700, "外部说明"]]) {
      const text = await cmd("text_insert", { x, y, width, height: 21 });
      await cmd("text_commit", { id: text.selection.ids[0], content });
    }
    await add("api_gateway", 70, 218);
    await add("load_balancer", 230, 218);
    await add("cloud_vm", 398, 168);
    await add("cloud_vm", 398, 280);
    await add("managed_database", 588, 218);
    for (const [x, y, a, b] of [
      [190, 260, 230, 260], [350, 260, 398, 210], [350, 260, 398, 322],
      [518, 210, 588, 260], [518, 322, 588, 260],
    ]) {
      await cmd("connector_insert", { start: { x, y }, end: { x: a, y: b }, connector: "orthogonal" });
    }
    const before = await cmd("selection_set", { ids: [] });
    await p.goto(url);
    await p.getByRole("tab", { name: "容器整理", exact: true }).click();
    const paper = p.locator("[data-canvas=page]");
    // 实际大小下右侧容器边缘可能在面板后，先让整页可见。
    await btn("整页").click();
    // 在已有五个节点、五条连接线的密集容器内，正常尺寸的圆角矩形放不下。
    const librarySearch = p.getByRole("searchbox", { name: "搜索符号" });
    await librarySearch.fill("圆角矩形");
    const tile = btn("圆角矩形");
    await tile.scrollIntoViewIfNeeded();
    const drop = await paper.evaluate((svg) => {
      const pt = new DOMPoint(248, 321).matrixTransform(svg.getScreenCTM());
      return [pt.x, pt.y];
    });
    const overlay = p.locator("[data-canvas=library-drop]");
    for (const cancel of [true, false]) {
      await p.mouse.move(...await center(tile));
      await p.mouse.down();
      await p.mouse.move(...drop, { steps: 14 });
      await p.mouse.move(...drop);
      await overlay.locator("rect[stroke-dasharray]").first().waitFor({ state: "attached" });
      const outline = overlay.locator("path").first();
      await p.waitForFunction(() => {
        const path = document.querySelector("[data-canvas=library-drop] path");
        return path && Math.abs(path.getBBox().width - 96) < 0.01;
      });
      // SVG 屏幕包围盒还包含非缩放描边。读取轮廓自身和引擎给的文档坐标。
      const preview = await outline.evaluate((path) => {
        const { width, height } = path.getBBox();
        const { e: x, f: y } = path.transform.baseVal.getItem(0).matrix;
        return { x, y, width, height };
      });
      assert.deepEqual((await cmd("scene_get", {})).items, before.items);
      if (cancel) {
        await p.keyboard.press("Escape");
        await p.mouse.up();
        await overlay.waitFor({ state: "detached" });
        assert.deepEqual((await cmd("scene_get", {})).history, before.history);
        continue;
      }
      const inserted = await fire("element_insert", () => p.mouse.up());
      const added = inserted.items.find((i) => i.id === inserted.selection.ids[0]);
      assert.equal(added.shape, "rounded_rectangle");
      assert.equal(added.width, 96);
      assert.equal(added.height, 60);
      assert(added.y >= 308 && added.y + added.height <= 381);
      assert(Math.abs(added.x + added.width / 2 - 248) < 3);
      for (const axis of ["x", "y", "width", "height"]) {
        assert(Math.abs(preview[axis] - added[axis]) < 0.02, JSON.stringify([preview, added]));
      }
      await overlay.waitFor({ state: "detached" });
      const framePoint = await paper.evaluate((svg) => {
        const pt = new DOMPoint(690, 120).matrixTransform(svg.getScreenCTM());
        return [pt.x, pt.y];
      });
      await p.mouse.click(...framePoint, { button: "right" });
      await p.getByRole("menuitem", { name: "整理容器 (6)" }).waitFor();
      await p.keyboard.press("Escape");
      assert.deepEqual((await undo()).items, before.items);
    }
    await librarySearch.fill("");
    console.log("密集容器拖入、正文提示、取消、预览与落点一致、六成员及一步撤销通过");
    for (const name of ["网格", "纵向树形", "横向树形", "分层", "圆形"]) {
      await btn("整页").click();
      const at = await paper.evaluate((svg) => {
        const pos = new DOMPoint(690, 120).matrixTransform(svg.getScreenCTM());
        return [pos.x, pos.y];
      });
      // 撤销后选中所有发生变化的对象，再次选择外框来整理。
      await p.keyboard.press("Escape");
      await p.locator("[data-selection] [data-handle]").first().waitFor({ state: "hidden" });
      await p.mouse.click(...at, { button: "right" });
      const menu = p.getByRole("menuitem", { name: "整理容器 (5)" });
      await menu.focus();
      await menu.press("ArrowRight");
      const result = await fire("arrange", () => p.getByRole("menuitem", { name, exact: true }).click());
      const outer = result.items.find((item) => item.id === frame);
      const title = result.items.find((item) => item.raw_text === "生产环境");
      const note = result.items.find((item) => item.raw_text === "外部说明");
      assert.deepEqual(note, before.items.find((item) => item.id === note.id));
      assert(outer.y + outer.height < note.y || outer.y > note.y + note.height, name);
      assert(title.y >= outer.y && title.y + title.height <= outer.y + outer.height * 0.15, name);
      assert.notDeepEqual(result.items, before.items);
      const lines = result.items.filter((item) => item.kind === "connector");
      assert.equal(lines.length, 5);
      for (const line of lines) {
        assert(line.x >= outer.x && line.x + line.width <= outer.x + outer.width, name);
        assert(line.y >= outer.y && line.y + line.height <= outer.y + outer.height, name);
      }
      assert.deepEqual((await undo()).items, before.items);
    }
    assert.deepEqual(errors, []);
    console.log("五种容器布局、标题与外部说明、折返引线、一步撤销通过");
  });
  console.log("Structure UI passed");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
