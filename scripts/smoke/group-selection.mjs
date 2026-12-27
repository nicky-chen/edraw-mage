import assert from "node:assert/strict";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const mod = process.platform === "darwin" ? "Meta" : "Control";
const browser =
  process.env.EM_BROWSER === "webkit"
    ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
    : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  for (const native of [false, true]) {
    await withBridge(":memory:", async (call, url) => {
      if (!native) await useSvgFixture(call);
      const title = "组内编辑验收";
      const doc = await call("doc_new", { title });
      const x = Math.round(doc.page.width / 2);
      const y = Math.round(doc.page.height / 2);
      const ids = [];
      for (const offset of [-210, -90, 90, 210]) {
        const scene = await call("element_insert", {
          shape: "rectangle",
          x: x + offset - 40,
          y: y - 28,
          width: 80,
          height: 56,
          zoom: 1,
          exact: true,
        });
        ids.push(scene.selection.ids[0]);
      }
      const [a, b, c, d] = ids;
      for (const pair of [
        [a, b],
        [c, d],
      ]) {
        await call("selection_set", { ids: pair, zoom: 1 });
        await call("arrange", { action: { kind: "group" }, zoom: 1 });
      }
      const table = await call("table_insert", {
        rows: 2,
        cols: 2,
        header: false,
        x: x - 80,
        y: y - 186,
        width: 160,
        height: 112,
        zoom: 1,
      });
      await call("text_commit", { id: table.items[7].id, content: "B2 内容", zoom: 1 });
      const before = await call("selection_set", { ids: [], zoom: 1 });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1560, height: 960 } });
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.setDefaultTimeout(7000);
      // 只用测试页内的剪贴板，不接触用户的系统剪贴板。
      await p.addInitScript(() =>
        Object.defineProperty(navigator, "clipboard", { value: undefined }),
      );
      await p.goto(url);
      await p.getByRole("tab", { name: title, exact: true }).click();
      const paper = p.locator("[data-canvas=page]");
      await paper.waitFor();
      if (native)
        await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      const point = (item, dy = 0) =>
        paper.evaluate(
          (el, xy) => {
            const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
            return [pt.x, pt.y];
          },
          [item.x + 40, item.y + 28 + dy],
        );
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
      const key = (cmd, keys) => act(cmd, () => p.keyboard.press(keys));
      const select = async (item, expected, cmd = "selection_pick", shift = false) => {
        if (shift) await p.keyboard.down("Shift");
        const s = await act(cmd, async () => p.mouse.click(...(await point(item))));
        if (shift) await p.keyboard.up("Shift");
        assert.deepEqual(s.selection?.ids ?? [], expected);
      };
      const drag = async (item, cancel = false) => {
        await p.mouse.move(...(await point(item)));
        await p.mouse.down();
        await act("gesture_begin", async () =>
          p.mouse.move(...(await point(item, 54)), { steps: 8 }),
        );
        if (!cancel) return act("gesture_end", () => p.mouse.up());
        const s = await key("gesture_cancel", "Escape");
        await p.mouse.up();
        return s;
      };
      const positions = (s) => s.items.map((i) => [i.x, i.y]);
      const first = before.items[0];
      await select(first, [a, b]);
      await select(first, [], "selection_pick", true);
      await select(first, [a, b]);
      const whole = await drag(first);
      assert.deepEqual(whole.selection.ids, [a, b]);
      assert(whole.items[0].y > first.y);
      assert.equal(whole.items[0].y, whole.items[1].y);
      assert.deepEqual(positions(whole).slice(2), positions(before).slice(2));
      await select(whole.items[0], [a], "selection_set");
      const step = await key("arrange", "ArrowRight");
      assert.equal(step.items[0].x, first.x + 1);
      assert.deepEqual(positions(step).slice(1), positions(whole).slice(1));
      const back = await key("undo", mod + "+z");
      assert.deepEqual(back.selection.ids, [a]);
      assert.deepEqual(positions(back), positions(whole));
      const redone = await key("redo", mod + "+Shift+z");
      assert.deepEqual(redone.selection.ids, [a]);
      assert.deepEqual(positions(redone), positions(step));
      const cancel = await drag(step.items[0], true);
      assert.deepEqual(positions(cancel), positions(step));
      assert.deepEqual(cancel.selection.ids, [a]);
      assert.deepEqual(cancel.history, step.history);
      const one = await drag(step.items[0]);
      assert(one.items[0].y > step.items[0].y);
      assert.deepEqual(positions(one).slice(1), positions(step).slice(1));
      await p.getByRole("tab", { name: "视图", exact: true }).click();
      await p.getByRole("button", { name: "更多视图选项" }).click();
      await p.getByRole("menuitemcheckbox", { name: "嵌套选择" }).click();
      await p.getByRole("tab", { name: "开始", exact: true }).click();
      await select(one.items[2], [a, c], "selection_pick", true);
      await select(one.items[2], [c], "selection_set");
      const cell = one.items[4];
      await select(cell, [cell.id]);
      const grid = await key("arrange", "ArrowRight");
      assert.deepEqual(grid.selection.ids, [cell.id]);
      assert.equal(grid.selection.resizable, false);
      assert.equal(grid.selection.rotatable, false);
      assert.deepEqual(
        positions(grid).slice(4),
        positions(one)
          .slice(4)
          .map(([x, y]) => [x + 1, y]),
      );
      const moved = await drag(grid.items[4]);
      const delta = moved.items[4].y - grid.items[4].y;
      assert(delta > 0);
      assert.deepEqual(
        positions(moved).slice(4),
        positions(grid)
          .slice(4)
          .map(([x, y]) => [x, y + delta]),
      );
      assert.deepEqual(positions(moved).slice(0, 4), positions(one).slice(0, 4));
      const undone = await key("undo", mod + "+z");
      assert.deepEqual(positions(undone), positions(grid));
      // 对单格启用文字增高，实际输入多行。相邻格一起增高，下面的行仍可继续编辑。
      const a1 = grid.items[4];
      assert.deepEqual(undone.selection.ids, [a1.id], "撤销整表移动仍只选中原单元格");
      await p.getByRole("button", { name: "文本更多选项" }).click();
      const fitted = await act("text_style_set", () =>
        p.getByText("根据文字调整文本框大小", { exact: true }).click(),
      );
      assert.equal(fitted.items[4].auto_fit, "resize_shape");
      await p.mouse.dblclick(...(await point(a1)));
      const editor = p.getByRole("textbox", { name: "文字编辑" });
      await editor.fill("第一行\n第二行\n第三行\n第四行\n第五行\n第六行");
      const typed = await key("text_commit", "Escape");
      const [left, right, below] = typed.items.slice(4);
      assert(left.height > a1.height);
      assert.equal(right.height, left.height);
      assert(Math.abs(left.y - a1.y) < 1e-6);
      assert(Math.abs(below.y - left.y - left.height) < 1e-6);
      await p.getByRole("button", { name: "编辑表格", exact: true }).click();
      const afterTyping = await act("arrange", () =>
        p.getByRole("button", { name: "下方插入行", exact: true }).click(),
      );
      assert.equal(afterTyping.items.length, 10);
      await p.keyboard.press("Escape");
      assert.deepEqual((await key("undo", mod + "+z")).items, typed.items);
      assert.deepEqual((await key("undo", mod + "+z")).items, fitted.items);
      const beforeGrouping = await key("undo", mod + "+z");
      assert.deepEqual(beforeGrouping.items, grid.items);
      // 选择右下格验证整表排列。
      const b2 = grid.items[7];
      await select(b2, [b2.id]);
      const button = (name) => p.getByRole("button", { name, exact: true });
      assert(await button("组合").isDisabled());
      let invalid = 0;
      const watch = (r) => { if (r.url().endsWith("/ipc/arrange")) invalid++; };
      p.on("request", watch);
      for (const shortcut of ["+g", "+Shift+g"]) {
        await p.keyboard.press(mod + shortcut);
        const guarded = await call("scene_get", { zoom: 1 });
        assert.deepEqual(guarded.items, grid.items);
        assert.deepEqual(guarded.history, beforeGrouping.history);
      }
      p.off("request", watch);
      assert.equal(invalid, 0);
      await button("大小").click();
      await p.getByRole("combobox", { name: "单位", exact: true }).selectOption("pt");
      const field = (name) => p.getByRole("textbox", { name, exact: true });
      assert.equal(await field("宽度").inputValue(), "160");
      assert.equal(await field("高度").inputValue(), "112");
      const change = async (name, value) => {
        await field(name).fill(value);
        return act("arrange", () => field(name).press("Enter"));
      };
      // 过小的整表宽度应停在最窄列为 1pt 的位置，不能整次丢掉修改。
      const narrow = await change("宽度", "1");
      assert.deepEqual(narrow.selection.table_metrics.slice(1), [2, 112]);
      assert.equal(await field("宽度").inputValue(), "2");
      assert(narrow.items.slice(4).every((i) => i.width === 1 && i.height === 56));
      assert.equal(Number(await field("X").inputValue()), grid.items[4].x + 80);
      await p.keyboard.press("Escape");
      assert.deepEqual((await key("undo", mod + "+z")).items, grid.items);
      assert.deepEqual((await key("redo", mod + "+Shift+z")).items, narrow.items);
      assert.deepEqual((await key("undo", mod + "+z")).items, grid.items);
      await button("大小").click();
      await p.getByRole("combobox", { name: "单位", exact: true }).selectOption("pt");
      const wider = await change("宽度", "200");
      assert.deepEqual(wider.selection.table_metrics.slice(1), [200, 112]);
      assert.equal(Number(await field("X").inputValue()), grid.items[4].x + 80);
      assert.equal(Number(await field("Y").inputValue()), grid.items[4].y + 56);
      assert(wider.items.slice(4).every((i) => i.width === 100 && i.height === 56));
      const angled = await change("角度", "37");
      assert(angled.items.slice(4).every((i) => i.rotation === 37));
      assert.equal(await field("宽度").inputValue(), "200");
      await p.keyboard.press("Escape");
      await button("编辑表格").click();
      const extra = await act("arrange", () => button("下方插入行").click());
      assert.equal(extra.items.length, 10);
      await p.keyboard.press("Escape");
      for (const expected of [angled, wider, grid]) {
        const previous = await key("undo", mod + "+z");
        assert.deepEqual(previous.items, expected.items);
      }
      // 撤销尺寸修改应回到原选格，无须再次点击。
      assert.deepEqual((await call("scene_get", { zoom: 1 })).selection.ids, [b2.id]);
      const cleared = await key("element_delete", "Delete");
      assert.equal(cleared.items.length, 8);
      assert.equal(cleared.items[7].raw_text, "");
      assert.deepEqual(cleared.selection.ids, [b2.id]);
      const restored = await key("undo", mod + "+z");
      assert.deepEqual(restored.items, grid.items);
      for (const shortcut of ["c", "x", "d"]) {
        const result = await key("clipboard", mod + "+" + shortcut);
        const pasted = shortcut === "d" ? result : await key("clipboard", mod + "+v");
        assert.equal(pasted.items.length, 9);
        const pastedCell = pasted.items[8];
        assert.equal(pastedCell.raw_text, "B2 内容");
        assert.equal(pastedCell.table_cell.row, 0);
        assert.equal(pastedCell.table_cell.col, 0);
        assert.notEqual(pastedCell.group_id, b2.group_id);
        assert.equal(pasted.items[7].raw_text, shortcut === "x" ? "" : "B2 内容");
        await p.getByRole("button", { name: "编辑表格", exact: true }).click();
        const expanded = await act("arrange", () =>
          p.getByRole("button", { name: "下方插入行", exact: true }).click(),
        );
        assert.equal(expanded.items.length, 10);
        await p.keyboard.press("Escape");
        await key("undo", mod + "+z");
        const previous = await key("undo", mod + "+z");
        if (shortcut === "x") {
          assert.deepEqual((await key("undo", mod + "+z")).items, grid.items);
        } else {
          assert.deepEqual(previous.items, grid.items);
          if (shortcut === "c") await select(b2, [b2.id]);
        }
      }
      assert.deepEqual(errors, []);
      await p.close();
      console.log(
        process.env.EM_BROWSER,
        native ? "GPU" : "SVG",
        "组内选择、整组与单体拖动、微调、撤销重做、取消、跨组收窄、表格文字增高、变换、整体移动与局部剪贴通过",
      );
    });
  }
} finally {
  await browser.close();
}
