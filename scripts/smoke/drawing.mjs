// 第 6 批「手绘与演示」：笔迹平滑（设置开 / 关对比）、手绘识别（画圈变椭圆）、
// 橡皮擦（预览与划过删除）、油漆桶（点面填多边形、面外静默）、演示激光笔（L 键 + 工具条按钮、1.2s 淡出、不动文档）。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-drawing-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const doc = await call("doc_new", { title: "手绘与演示" });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const canvas = p.locator('[data-canvas="page"]');
    await canvas.waitFor();
    const scene = () => call("scene_get", { zoom });
    /** app_settings_set 的入参字段是 `settings`（联调桥的 call 固定包成 `{req}`，这里直接发）。 */
    const setSettings = async (settings) => {
      const res = await fetch(url + "/ipc/app_settings_set", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ settings }),
      });
      if (!res.ok) throw Error("app_settings_set " + (await res.text()));
      return res.json();
    };
    const button = (name, root = p) => root.getByRole("button", { name, exact: true });
    const xy = async (x, y) =>
      canvas.evaluate(
        (node, [px, py]) => {
          const point = new DOMPoint(px, py).matrixTransform(node.getScreenCTM());
          return [point.x, point.y];
        },
        [x, y],
      );
    const waitScene = async (predicate, what) => {
      for (let i = 0; i < 60; i++) {
        const now = await scene();
        if (predicate(now)) return now;
        await sleep(100);
      }
      assert.fail(what + "：" + JSON.stringify(await scene()));
    };
    const tab = async (name) => p.getByRole("tab", { name, exact: true }).click();
    const toolMenu = async (name) => {
      await button(name + "更多选项").click();
      const menu = p.getByRole("menu", { name, exact: true });
      await menu.waitFor();
      return menu;
    };
    /** 用鼠标沿文档坐标折线画一笔（按下 → 逐点移动 → 抬起）。 */
    const drawPath = async (points) => {
      const first = await xy(...points[0]);
      await p.mouse.move(first[0], first[1]);
      await p.mouse.down();
      let last = first;
      for (const point of points.slice(1)) {
        const at = await xy(...point);
        if (Math.hypot(at[0] - last[0], at[1] - last[1]) < 1) continue;
        await p.mouse.move(at[0], at[1], { steps: 2 });
        last = at;
      }
      await p.mouse.up();
    };
    /** 自由曲线渲染路径的纵向跨度（最大 y − 最小 y）：平滑会把它压小。 */
    const pathSpread = (item) => {
      const numbers = (item.path.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
      const ys = numbers.filter((_, index) => index % 2 === 1);
      return Math.max(...ys) - Math.min(...ys);
    };
    const zigzag = [];
    for (let i = 0; i <= 10; i++) {
      zigzag.push([200 + i * 40, 380 + (i % 2 === 0 ? -22 : 22)]);
    }
    const pencil = async () => {
      await tab("符号");
      await button("铅笔工具").click();
    };

    // ---- 设置：手绘笔迹平滑默认开 ----
    const settings = await call("app_settings_get");
    assert.equal(settings.freehand_smoothing, true, "手绘笔迹平滑默认开");

    // ---- 笔迹平滑：同一道锯齿，开着比关着抖幅小 ----
    await pencil();
    await drawPath(zigzag);
    const smoothStroke = await waitScene(
      (s) => s.items.length === 1 && s.items[0].kind === "connector",
      "画完一条自由曲线",
    );
    assert.equal(smoothStroke.items[0].connector_kind, "freehand");
    const smoothSpread = pathSpread(smoothStroke.items[0]);
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 0, "撤销自由曲线");
    await setSettings({ ...settings, freehand_smoothing: false });
    await pencil();
    await drawPath(zigzag);
    const roughStroke = await waitScene(
      (s) => s.items.length === 1 && s.items[0].kind === "connector",
      "关掉平滑再画一条自由曲线",
    );
    const roughSpread = pathSpread(roughStroke.items[0]);
    assert.ok(
      smoothSpread < roughSpread - 4,
      `平滑后的纵向跨度应明显更小：${smoothSpread} vs ${roughSpread}`,
    );
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 0, "撤销第二条自由曲线");
    await setSettings({ ...settings, freehand_smoothing: true });

    // ---- 手绘识别：铅笔开「手绘识别」画一圈 → 落成椭圆图形（一步撤销） ----
    await tab("开始");
    let menu = await toolMenu("形状");
    const sketch = menu.getByRole("menuitemcheckbox", { name: "手绘识别" });
    await sketch.click();
    await pencil();
    const circle = Array.from({ length: 29 }, (_, index) => {
      const angle = (Math.PI * 2 * (index % 28)) / 28;
      return [420 + 100 * Math.cos(angle), 300 + 100 * Math.sin(angle)];
    });
    await drawPath(circle);
    const recognized = await waitScene(
      (s) => s.items.length === 1 && s.items[0].kind === "shape" && s.items[0].shape === "ellipse",
      "画圈被识别成椭圆",
    );
    assert.equal(recognized.history.undo[0].kind, "insert", "识别落图形是一步插入");
    assert.equal(recognized.history.undo[0].count, 1);
    assert.ok(
      Math.abs(recognized.items[0].width - 200) < 30 &&
        Math.abs(recognized.items[0].height - 200) < 30,
      `椭圆尺寸接近画出来的圈：${recognized.items[0].width}×${recognized.items[0].height}`,
    );
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 0, "撤销识别出来的椭圆");
    // 关掉手绘识别，之后画的是普通铅笔线（橡皮擦 / 油漆桶前的页面保持干净）
    await tab("开始");
    menu = await toolMenu("形状");
    await menu.getByRole("menuitemcheckbox", { name: "手绘识别" }).click();

    // ---- 橡皮擦：划过矩形 A（右边框 B 不碰）→ 预览命中 A，松开删掉 A，一步撤销 ----
    // 用形状工具（矩形）拖出两个矩形（界面与引擎都认得它们；直接调 element_insert 界面不会刷新）
    await tab("开始");
    await (await toolMenu("形状")).getByRole("menuitem", { name: "矩形工具" }).click();
    await drawPath([
      [220, 100],
      [360, 190],
    ]);
    const rectA = (
      await waitScene((s) => s.items.length === 1 && s.items[0].kind === "shape", "画出的矩形 A")
    ).selection.ids[0];
    await (await toolMenu("形状")).getByRole("menuitem", { name: "矩形工具" }).click();
    await drawPath([
      [460, 100],
      [600, 190],
    ]);
    const rectB = (
      await waitScene(
        (s) => s.items.length === 2 && s.items.some((item) => item.id !== rectA),
        "画出的矩形 B",
      )
    ).selection.ids[0];
    await tab("开始");
    menu = await toolMenu("选择");
    await menu.getByRole("menuitem", { name: "橡皮擦" }).click();
    const eraserStart = await xy(190, 145);
    const eraserEnd = await xy(400, 145);
    await p.mouse.move(eraserStart[0], eraserStart[1]);
    await p.mouse.down();
    await p.mouse.move(eraserEnd[0], eraserEnd[1], { steps: 10 });
    await p
      .locator('[data-eraser-preview] [data-erase-hit="' + rectA + '"]')
      .waitFor({ state: "attached" });
    assert.equal(
      await p.locator('[data-erase-hit="' + rectB + '"]').count(),
      0,
      "没划到的矩形 B 不标红",
    );
    await p.mouse.up();
    const erased = await waitScene(
      (s) => s.items.length === 1 && s.items[0].id === rectB,
      "橡皮擦删掉了划过的矩形 A",
    );
    assert.equal(erased.history.undo[0].kind, "delete");
    assert.equal(erased.history.undo[0].count, 1);
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene(
      (s) => s.items.length === 2 && s.items.some((item) => item.id === rectA),
      "撤销橡皮擦把 A 要回来",
    );
    // 点一下与划过是同一条规则：有填充的矩形点中间就删；空心的矩形中间是空的，要碰到边才删
    const centerB = await xy(530, 145);
    await p.mouse.click(centerB[0], centerB[1]);
    await waitScene(
      (s) => s.items.length === 1 && s.items[0].id === rectA,
      "点一下有填充的 B 中间就删掉",
    );
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 2, "撤销单击擦除");
    await call("selection_set", { ids: [rectA], zoom: 1 });
    await call("element_style_set", {
      zoom: 1,
      fill: { kind: "none" },
      stroke: null,
      begin_arrow: null,
      end_arrow: null,
      connector_kind: null,
      shadow: null,
    });
    await call("selection_set", { ids: [], zoom: 1 });
    const centerA = await xy(290, 145);
    await p.mouse.click(centerA[0], centerA[1]);
    await sleep(400);
    assert.equal((await scene()).items.length, 2, "空心矩形点中间不删");
    const edgeA = await xy(222, 145);
    await p.mouse.click(edgeA[0], edgeA[1]);
    await waitScene(
      (s) => s.items.length === 1 && s.items[0].id === rectB,
      "空心矩形碰到边才删",
    );
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 2, "撤销擦除空心矩形");

    // ---- 油漆桶：点在矩形 A 里落一块同形多边形（当前填充色、无描边），面外静默 ----
    await tab("开始");
    menu = await toolMenu("选择");
    await menu.getByRole("menuitem", { name: "油漆桶" }).click();
    const inside = await xy(290, 145);
    await p.mouse.click(inside[0], inside[1]);
    const filled = await waitScene((s) => s.items.length === 3, "矩形里面倒出一块多边形");
    const polygon = filled.items.find((item) => item.id !== rectA && item.id !== rectB);
    assert.equal(polygon.kind, "shape");
    assert.equal(polygon.shape, null, "多边形走自带轮廓（没有内置形状名）");
    assert.ok(polygon.path && polygon.path.includes("Z"), "多边形有一条闭合的点集路径");
    assert.ok(polygon.fill, "多边形带填充色");
    assert.equal(polygon.stroke_width, 0, "多边形无描边");
    assert.ok(Math.abs(polygon.width - 140) < 0.1 && Math.abs(polygon.height - 90) < 0.1);
    assert.equal(filled.history.undo[0].kind, "insert", "倒油漆是一步插入");
    const depth = filled.history.undo.length;
    const outside = await xy(650, 500);
    await p.mouse.click(outside[0], outside[1]);
    await sleep(400);
    const afterMiss = await scene();
    assert.equal(afterMiss.items.length, 3, "面外点击什么都不落");
    assert.equal(afterMiss.history.undo.length, depth, "面外点击不入历史");
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 2, "撤销倒油漆");
    // 套叠：大矩形里套一个小矩形，点两者之间倒出来的是那圈环形（外环 + 孔），不是整个外框
    const outer = (
      await call("element_insert", {
        shape: "rectangle",
        x: 200,
        y: 300,
        width: 300,
        height: 200,
        exact: true,
        zoom: 1,
      })
    ).selection.ids[0];
    const inner = (
      await call("element_insert", {
        shape: "rectangle",
        x: 320,
        y: 360,
        width: 80,
        height: 80,
        exact: true,
        zoom: 1,
      })
    ).selection.ids[0];
    await call("selection_set", { ids: [], zoom: 1 });
    const ringAt = await xy(230, 330);
    await p.mouse.click(ringAt[0], ringAt[1]);
    // 点之前：A、B、外框、内框四个；倒出来多一个多边形
    const ring = await waitScene((s) => s.items.length === 5, "环形里倒出多边形");
    const ringShape = ring.items.find(
      (item) => ![rectA, rectB, outer, inner].includes(item.id),
    );
    assert.ok(
      ringShape.path && (ringShape.path.match(/M/g) || []).length === 2,
      "环形是外环 + 孔两个子路径：" + ringShape.path,
    );
    assert.ok(Math.abs(ringShape.width - 300) < 0.1 && Math.abs(ringShape.height - 200) < 0.1);
    // 孔就是内框：外框局部坐标里 (120, 60) 起、80 × 80
    assert.match(ringShape.path, /M200(\.\d+)? 60 L120 60 L120 140 L200(\.\d+)? 140 Z/);
    await p.getByRole("button", { name: "撤销", exact: true }).first().click();
    await waitScene((s) => s.items.length === 4, "撤销倒环形");

    // ---- 演示激光笔：L 键 / 工具条按钮开关，拖动出红色轨迹，1.2 秒后淡完，不动文档 ----
    const beforeShow = await scene();
    await tab("视图");
    await button("从首页开始").click();
    const show = p.locator("[data-slideshow]");
    await show.waitFor();
    assert.equal(await show.getAttribute("data-laser"), "off");
    await p.keyboard.press("l");
    await p.waitForFunction(
      () => document.querySelector("[data-slideshow]")?.getAttribute("data-laser") === "on",
    );
    const laserToggle = p.locator("[data-slideshow-laser-toggle]");
    assert.equal(await laserToggle.getAttribute("aria-pressed"), "true");
    await p.mouse.move(400, 320);
    await p.mouse.down();
    await p.mouse.move(760, 460, { steps: 14 });
    const laserPath = p.locator("[data-slideshow-laser] path").first();
    await laserPath.waitFor();
    const stroke = await laserPath.evaluate((el) => getComputedStyle(el).stroke);
    assert.notEqual(stroke, "none", "激光轨迹有描边");
    await p.mouse.up();
    // 没有翻页（点一下不翻页）
    assert.equal(await p.locator("[data-slideshow-counter]").textContent(), "1 / 1");
    // 文档没动
    const duringShow = await scene();
    assert.deepEqual(duringShow.items, beforeShow.items, "激光笔不动文档");
    assert.deepEqual(duringShow.history, beforeShow.history);
    // 1.2 秒后轨迹淡完
    await p.waitForFunction(
      () => document.querySelectorAll("[data-slideshow-laser] path").length === 0,
      null,
      { timeout: 4000 },
    );
    // 工具条按钮也能关
    await laserToggle.click();
    await p.waitForFunction(
      () => document.querySelector("[data-slideshow]")?.getAttribute("data-laser") === "off",
    );
    await p.keyboard.press("Escape");
    await show.waitFor({ state: "detached" });
    assert.deepEqual(errors, [], "没有页面错误");
    console.log(
      "drawing 通过：笔迹平滑、手绘识别（画圈变椭圆）、橡皮擦预览与删除、油漆桶填面、演示激光笔",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
