// 补查逐行入口。每次改动从同一图开始，按图元、排序、历史和请求逐项比较。
import assert from "node:assert/strict";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";
const browser = await launchSmokeBrowser();
const mod = process.platform === "darwin" ? "Meta" : "Control";
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { ...req, zoom: 1 });
      const doc = await run("doc_new", { title: "离线复查" });
      const x = doc.page.width / 2,
        y = doc.page.height / 2;
      for (const offset of [-120, -40, 110]) {
        const s = await run("element_insert", {
          x: x + offset - 27,
          y: y + offset - 17,
          width: 54,
          height: 34,
          shape: "rectangle",
          exact: true,
        });
        await run("text_commit", { id: s.selection.ids[0], content: "ABC" });
      }
      const initial = await run("selection_set", { ids: [] });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(8000);
      const panel = p.locator("[data-ribbon-tab=home]");
      const page = p.locator("[data-canvas=page]");
      const canvas = p.locator("[data-canvas-viewport]");
      const button = (name) => panel.getByRole("button", { name, exact: true }).first();
      const act = async (cmd, fn) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          fn(),
        ]);
        assert(r.ok(), await r.text());
        await p.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
            ),
        );
        return r.json();
      };
      const key = async (code) => {
        await canvas.focus();
        await p.keyboard.press(code);
      };
      const undo = async (before = initial) => {
        const s = await act("undo", () => key(mod + "+z"));
        assert.deepEqual(s.items, before.items);
        assert.equal(s.history.undo.length, before.history.undo.length);
      };
      const open = async (name) => {
        await button(name).click();
        const popup = p.locator(".ribbon-popup:visible").first();
        await popup.waitFor();
        return popup;
      };
      const choose = async (root, label) => {
        const popup = await open(root);
        await popup.getByRole("menuitem", { name: label, exact: true }).click();
      };
      const point = async (dx, dy) =>
        page.evaluate(
          (el, coords) => {
            const pt = new DOMPoint(...coords).matrixTransform(el.getScreenCTM());
            return [pt.x, pt.y];
          },
          [x + dx, y + dy],
        );
      const select = async (offset = -40) => {
        const pt = await point(offset, offset);
        const s = await act("selection_pick", () => p.mouse.click(...pt));
        assert.equal(s.selection.ids.length, 1);
      };
      const clear = () => act("selection_set", () => key("Escape"));
      const all = () => act("selection_all", () => choose("选择更多选项", "选中全部"));
      const mark = (n, label) => console.log(n, label, "OK");
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      await page.waitFor();
      await select();
      for (const [n, label, field, value] of [
        [3, "增大字号", "font_size", 1],
        [4, "减小字号", "font_size", -1],
        [6, "加粗", "bold", true],
        [7, "斜体", "italic", true],
        [8, "下划线", "underline", true],
        [9, "删除线", "strike", true],
        [10, "上标", "script", "superscript"],
        [11, "下标", "script", "subscript"],
      ]) {
        const s = await act("text_style_set", () => button(label).click());
        assert.equal(s.history.undo.length, initial.history.undo.length + 1);
        const v = s.items[1].text_style[field];
        if (field === "font_size")
          assert.equal(Math.sign(v - initial.items[1].text_style.font_size), value);
        else assert.equal(v, value);
        await undo();
        mark(n, label);
      }
      for (const [n, label, pos] of [
        [40, "置于顶层", 2],
        [41, "上移一层", 2],
        [42, "下移一层", 0],
        [43, "置于底层", 0],
      ]) {
        const before = await run("scene_get");
        if (
          before.selection?.ids?.length !== 1 ||
          before.selection?.ids[0] !== initial.items[1].id
        ) {
          if (before.selection) await clear();
          await select();
        }
        const s = await act("arrange", () => choose("位置", label));
        assert.equal(s.items[pos].id, initial.items[1].id);
        assert.equal(s.history.undo.length, initial.history.undo.length + 1);
        await undo();
        mark(n, label);
      }
      for (const [i, label] of [
        "左对齐",
        "水平居中",
        "右对齐",
        "上对齐",
        "垂直居中",
        "底部对齐",
        "垂直等间距",
        "水平等间距",
      ].entries()) {
        const before = await all();
        assert.equal(before.selection.ids.length, 3);
        const s = await act("arrange", () => choose("对齐", label));
        assert.equal(s.history.undo.length, initial.history.undo.length + 1);
        const field = i < 3 || i === 7 ? "x" : "y";
        const v = s.items.map((item) => item[field]);
        if (i < 6) assert.equal(new Set(v).size, 1);
        else assert.equal(v[1] - v[0], v[2] - v[1]);
        await undo();
        mark(45 + i, label);
      }
      await all();
      const g = await act("arrange", () => button("组合").click());
      assert(g.items[0].group_id && g.items.every((i) => i.group_id === g.items[0].group_id));
      mark(53, "组合主按钮");
      const split = await act("arrange", () => choose("取消组合：更多选项", "取消组合"));
      assert.deepEqual(split.items, initial.items);
      mark(55, "取消组合");
      await undo(g);
      await undo();
      await all();
      const again = await act("arrange", () => choose("组合：更多选项", "组合"));
      assert(again.items[0].group_id);
      await undo();
      mark(54, "组合下拉");
      await clear();
      const drag = async () => {
        await p.mouse.move(...(await point(-145, 55)));
        await p.mouse.down();
        await p.mouse.move(...(await point(-35, 102)), { steps: 10 });
        await p.mouse.up();
      };
      for (const [n, tool, label, kind] of [
        [25, "形状", null, "rectangle"],
        [26, "形状", "矩形工具", "rectangle"],
        [27, "形状", "椭圆工具", "ellipse"],
        [28, "形状", "线条工具", "straight"],
        [29, "形状", "贝塞尔曲线工具", "bezier"],
        [30, "连接线", null, "orthogonal"],
        [31, "连接线", "连接线", "orthogonal"],
        [32, "连接线", "曲线连接线", "curved"],
        [33, "连接线", "直线连接线", "straight"],
        [34, "连接线", "自由曲线连接线", "freehand"],
      ]) {
        if (label) await choose(tool + "更多选项", label);
        else await button(tool).click();
        const s = await act(n <= 27 ? "element_insert" : "gesture_end", drag);
        const item = s.items.at(-1);
        assert.equal(item.connector_kind ?? item.shape, kind);
        assert.equal(s.history.undo.length, initial.history.undo.length + 1);
        await undo();
        mark(n, label ?? tool);
      }
      await button("文本").click();
      await p.mouse.click(...(await point(-140, 100)));
      const edit = p.locator("[data-canvas-viewport] [contenteditable=true]");
      await edit.waitFor();
      await p.keyboard.insertText("Text");
      await act("text_commit", async () => p.mouse.click(...(await point(180, 70))));
      mark(24, "文字工具");
      await choose("连接线更多选项", "直线连接线");
      await act("gesture_end", drag);
      await button("选择").click();
      const every = await all();
      assert.equal(every.selection.ids.length, 5);
      mark(19, "选中全部");
      for (const [n, label, kind] of [
        [20, "选择所有连接线", "connector"],
        [21, "选择所有形状", "shape"],
        [22, "选择所有文本框", "text"],
      ]) {
        const selected = await act("selection_by_kind", () => choose("选择更多选项", label));
        const ids = every.items.filter((i) => i.kind === kind).map((i) => i.id);
        assert(ids.length);
        assert.deepEqual(selected.selection.ids, ids);
        assert.deepEqual((await run("scene_get")).history, every.history);
        mark(n, label);
      }
      await choose("连接线更多选项", "连接点工具");
      const port = await act("ports_edit", () =>
        point(-40, -40).then((pt) => p.mouse.click(...pt)),
      );
      assert.equal(port.custom_ports.length, 1);
      await undo(every);
      mark(35, "连接点工具");
      await button("选择").click();
      await select(110);
      mark(17, "选择");
      const tab = (name) => p.getByRole("tab", { name, exact: true }).click();
      const press = (name) => p.getByRole("button", { name, exact: true }).first().click();
      const original = await run("scene_get");
      await tab("插入");
      await press("空白页更多选项");
      const added = await act("page", () =>
        p.getByRole("menuitem", { name: "空白页", exact: true }).click(),
      );
      assert.equal(added.pages.length, 2);
      assert.equal(added.items.length, 0);
      await undo(original);
      mark(62, "插入空白页");
      await tab("设计");
      const expand = await act("page", () => press("自动扩展"));
      assert.notEqual(!!expand.page.auto_expand, !!original.page.auto_expand);
      await undo(original);
      mark(101, "自动扩展");
      const fit = await act("page", () => press("页面适应到绘图"));
      assert(fit.page.width < original.page.width && fit.page.height < original.page.height);
      await undo(original);
      mark(102, "适应内容");
      let portrait;
      for (const [n, label] of [
        [104, "纵向"],
        [105, "横向"],
      ]) {
        await press("方向");
        const state = await act("page", () => press(label));
        if (n === 104) portrait = state;
        assert.equal(state.page.width > state.page.height, n === 105);
        mark(n, label);
      }
      await undo(portrait);
      await undo(original);
      for (const label of ["英寸", "毫米"]) {
        await press("单位");
        await p.getByRole("menuitemradio", { name: label, exact: true }).click();
        await press("单位");
        assert.equal(
          await p
            .getByRole("menuitemradio", { name: label, exact: true })
            .getAttribute("aria-checked"),
          "true",
        );
        await p.keyboard.press("Escape");
      }
      mark(109, "单位");
      const beforeView = await run("scene_get");
      await tab("视图");
      await press("背景视图");
      await p.locator('[data-ribbon-tab="design"]').waitFor();
      await tab("视图");
      await press("普通视图");
      mark(114, "背景视图与设计页");
      mark(113, "普通视图");
      const toggles = [
        [115, "标尺", "ruler"],
        [116, "网格线", "grid"],
        [117, "分页符", "pageBreak"],
        [118, "动作按钮", "actionButton"],
        [119, "参考线", "guides"],
        [120, "极速连接模式", "quickLink"],
        [121, "页边距", "margins"],
      ];
      const read = async () =>
        JSON.parse(new Map(await call("view_preferences", { edits: [] })).get("editor.view"));
      for (const [n, label, field] of toggles) {
        const el = p
          .locator('[data-ribbon-tab="view"]')
          .getByRole("checkbox", { name: label, exact: true });
        const before = await el.isChecked();
        for (const expected of [!before, before]) {
          await el.click();
          assert.equal(await el.isChecked(), expected, label);
          for (let i = 0; i < 80 && (await read())[field] !== expected; i++)
            await p.waitForTimeout(25);
          assert.equal((await read())[field], expected, label);
          if (field === "ruler")
            assert.equal(await p.locator("[data-canvas=ruler-h]").isVisible(), expected);
        }
        mark(n, label);
      }
      // 横向 A4 在高窗口可能已经受宽度限制。用矮窗口让整页改由高度限制。
      await p.setViewportSize({ width: 1454, height: 700 });
      await p.waitForFunction(
        () => document.querySelector("[data-canvas-viewport]")?.clientHeight < 500,
      );
      const slider = p.getByRole("slider", { name: "缩放", exact: true });
      await press("页宽");
      const wide = Number(await slider.inputValue());
      await press("整页");
      const full = Number(await slider.inputValue());
      assert(wide > full && full > 0, JSON.stringify({ wide, full }));
      const final = await run("scene_get");
      for (const key of ["page", "items", "selection", "history"])
        assert.deepEqual(final[key], beforeView[key]);
      mark(123, "页宽");
      mark(125, "整页");
      assert.deepEqual(errors, []);
      await p.close();
    },
    undefined,
    120000,
  );
} finally {
  await browser.close();
}
