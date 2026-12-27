// 不等尺寸、非等距的矩形才能区分边、中线和间隙。通过真实菜单执行，核对坐标和视口。
import assert from "node:assert/strict";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
const native = process.env.EM_NATIVE === "1";
const mod = process.platform === "darwin" ? "Meta" : "Control";
const near = (a, b) => assert(Math.abs(a - b) < 1e-6, a + " ≠ " + b);
try {
  await withBridge(":memory:", async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
    const padding = { left: 17.3, right: 11, top: 9, bottom: 13.25 };
    const prefs = new Map(await call("view_preferences", { edits: [] }));
    const view = JSON.parse(prefs.get("editor.view") ?? "{}");
    await call("view_preferences", {
      edits: [["editor.view", JSON.stringify({ ...view, gridNumbers: padding })]],
    });
    const doc = await run("doc_new", { title: "对齐" });
    const cx = doc.page.width / 2,
      cy = doc.page.height / 2;
    for (const [dx, dy, width, height] of [
      [-183, -126, 68, 38],
      [-67, -51, 87, 54],
      [69, 61, 100, 44],
    ]) {
      await run("element_insert", {
        shape: "rectangle",
        x: cx + dx,
        y: cy + dy,
        width,
        height,
        exact: true,
      });
    }
    const original = await run("selection_set", { ids: [] });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const sheet = p.locator("[data-canvas=page]");
    const viewport = p.locator("[data-canvas-viewport]");
    await sheet.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const point = (x, y) =>
      sheet.evaluate(
        (el, xy) => {
          const pt = new DOMPoint(...xy).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        [x, y],
      );
    const act = async (cmd, fn) => {
      const [r] = await Promise.all([
        p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd) ||
          (cmd === "selection_pick" && r.url().endsWith("/ipc/scene_interaction") &&
            r.request().postDataJSON().req.action.kind === "pick")),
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
    const key = async (cmd, code) => {
      await viewport.focus();
      return act(cmd, () => p.keyboard.press(mod + "+" + code));
    };
    const choose = async (label, floating) => {
      const root = p.locator(floating ? "[data-selection-tools]" : '[data-ribbon-tab="home"]');
      await root.getByRole("button", { name: "对齐", exact: true }).click();
      const menu = p.getByRole("menu", { name: "对齐", exact: true });
      return act("arrange", () => menu.getByRole("menuitem", { name: label, exact: true }).click());
    };
    const undo = async (before) => {
      const restored = await key("undo", "z");
      assert.deepEqual(restored.items, original.items);
      assert.deepEqual(restored.selection.ids, before.selection.ids);
      assert.equal(restored.history.undo.length, before.history.undo.length);
    };
    const single = await act("selection_pick", async () =>
      p.mouse.click(...(await point(cx - 30, cy - 25))),
    );
    assert.deepEqual(single.selection.ids, [original.items[1].id]);
    await p.mouse.click(...(await point(cx - 30, cy - 25)), { button: "right" });
    await p.locator('[data-menu-id="align"]').hover();
    const fromMenu = await act("arrange", () => p.locator('[data-menu-id="align-right"]').click());
    const mm = 72 / 25.4;
    near(fromMenu.items[1].x + fromMenu.items[1].width, doc.page.width - padding.right * mm);
    await undo(single);
    // 检查真实输入落点。内容变化、选区和撤销分别断言，避免按钮仅能点击。
    const popup = async (name) => {
      await p.locator('[data-ribbon-tab="home"]').getByRole("button", { name, exact: true }).click();
      const menu = p.getByRole("menu", { name, exact: true });
      await menu.waitFor();
      return menu;
    };
    const item = (menu, name) => menu.getByRole("menuitem", { name, exact: true });
    const input = (menu, name) => menu.getByRole("textbox", { name, exact: true });
    const set = async (menu, name, value) => {
      const field = input(menu, name);
      await field.fill(String(value));
      return act("arrange", () => field.press("Enter"));
    };
    const sizePanel = async () => {
      const menu = await popup("大小");
      await menu.getByRole("combobox", { name: "单位", exact: true }).selectOption("pt");
      return menu;
    };
    const initial = original.items[1];
    const center = single.selection.geometry.center;
    // 主选顺序独立于图层，固定面板不能把上一次的草稿交给新选中的图形。
    const home = p.locator('[data-ribbon-tab="home"]');
    const replace = home.getByRole("button", { name: "替换形状", exact: true });
    const pickBox = async (i, add = false) => {
      const box = original.items[i];
      const xy = await point(box.x + box.width / 2, box.y + box.height / 2);
      if (add) await p.keyboard.down("Shift");
      try {
        await act("selection_pick", () => p.mouse.click(...xy));
        return run("scene_get");
      } finally {
        if (add) await p.keyboard.up("Shift");
      }
    };
    const clear = () => act("selection_set", async () => {
      await viewport.focus();
      await p.keyboard.press("Escape");
    });
    await home.getByRole("button", { name: "锁定：更多选项", exact: true }).click();
    const protect = p.getByRole("menuitemcheckbox", { name: "锁定样式", exact: true });
    const guarded = await act("arrange", () => protect.click());
    assert.equal(guarded.selection.can_replace_shape, false);
    assert(await replace.isDisabled());
    await p.keyboard.press("Escape");
    await undo(single);
    assert(await replace.isEnabled());
    // 主图形锁定单项时，另一对象才是该输入框的实际修改目标。
    for (const [label, name, axis, value] of [
      ["锁定水平位置", "X", "x", 365],
      ["锁定垂直位置", "Y", "y", 328],
      ["锁定宽度", "宽度", "width", 79],
      ["锁定旋转", "角度", "rotation", 35],
    ]) {
      await clear();
      await pickBox(1);
      await home.getByRole("button", { name: "锁定：更多选项", exact: true }).click();
      const toggle = p.getByRole("menuitemcheckbox", { name: label, exact: true });
      const locked = await act("arrange", () => toggle.click());
      await p.keyboard.press("Escape");
      const pair = await pickBox(2, true);
      assert.equal(pair.selection.arrange_reference, initial.id);
      const menu = await sizePanel();
      const other = original.items[2];
      const offset = axis === "x" ? other.width / 2 : axis === "y" ? other.height / 2 : 0;
      near(Number(await input(menu, name).inputValue()), other[axis] + offset);
      const result = await set(menu, name, value);
      assert.deepEqual(result.items[1], locked.items[1]);
      near(result.items[2][axis] + offset, value);
      near(Number(await input(menu, name).inputValue()), value);
      await p.keyboard.press("Escape");
      const restored = await key("undo", "z");
      assert.deepEqual(restored.items, locked.items);
      assert.deepEqual(restored.selection.ids, pair.selection.ids);
      await undo(single);
    }
    console.log("分项保护下中心坐标、宽度和角度的回显、落点及撤销通过");
    for (const [first, second] of [[1, 2], [2, 1]]) {
      await clear();
      await pickBox(first);
      const pair = await pickBox(second, true);
      const ref = original.items[first];
      assert.equal(pair.selection.arrange_reference, ref.id);
      assert(await replace.isDisabled());
      const weight = (i) => p.locator('[data-selection-member="' + original.items[i].id + '"]').getAttribute("stroke-width");
      assert(Number(await weight(first)) > Number(await weight(second)));
      const menu = await sizePanel();
      near(Number(await input(menu, "宽度").inputValue()), ref.width);
      assert(Math.abs(Number(await input(menu, "X").inputValue()) - ref.x - ref.width / 2) < 0.01);
      const sized = await act("arrange", () => item(menu, "等宽").click());
      near(sized.items[second].width, ref.width);
      assert.deepEqual(sized.items[first], ref);
      await undo(pair);
      assert.equal((await run("scene_get")).selection.arrange_reference, ref.id);
    }
    const alignment = await popup("对齐");
    const relative = alignment.getByRole("checkbox", {name:"相对页面"});
    await relative.check();
    await alignment.locator("[data-pin-control]").click();
    assert(await relative.isChecked());
    await alignment.locator("[data-pin-control]").click();
    await clear();
    await pickBox(2);
    const pinned = await sizePanel();
    const precision = pinned.getByRole("combobox", {name:"精确度"});
    await precision.selectOption("4");
    await pinned.locator("[data-pin-control]").click();
    await pinned.locator("fieldset").waitFor({state: "attached"});
    assert.equal(await pinned.getByRole("combobox", { name: "单位", exact: true }).inputValue(), "pt");
    assert.equal(await precision.inputValue(), "4");
    // 步进后撤销，再切换对象并聚焦失焦，不能把旧角度带到新图形或清掉重做栈。
    const angle = input(pinned, "角度");
    const changed = await act("arrange", () =>
      pinned.getByRole("button", { name: "增加 角度", exact: true }).click(),
    );
    near(changed.items[2].rotation, 15);
    const reverted = await key("undo", "z");
    near(Number(await angle.inputValue()), 0);
    await pickBox(1);
    await angle.focus();
    await input(pinned, "宽度").focus();
    const afterFocus = await run("scene_get");
    assert.deepEqual(afterFocus.items, reverted.items);
    assert.deepEqual(afterFocus.history, reverted.history);
    await pickBox(2);
    const steps = [];
    const recordStep = (request) => {
      if (request.url().endsWith("/ipc/arrange")) steps.push(request.postDataJSON().req.action);
    };
    p.on("request", recordStep);
    for (const invalid of ["72 mm", "1e", "76.44.55"]) {
      const field = input(pinned, "宽度");
      await field.fill(invalid);
      await field.press("Enter");
      near(Number(await field.inputValue()), original.items[2].width);
    }
    await input(pinned, "宽度").fill("80");
    await act("arrange", () => pinned.getByRole("button", {name:"增加 宽度", exact:true}).click());
    p.off("request", recordStep);
    assert.deepEqual(steps.map(step => step.width), [81]);
    const stepped = await run("scene_get");
    near(stepped.items[2].width, 81);
    await key("undo", "z");
    await input(pinned, "宽度").fill("81");
    await pickBox(1);
    await viewport.focus();
    const switched = await run("scene_get");
    assert.deepEqual(switched.selection.ids, [initial.id]);
    near(switched.items[2].width, 81);
    assert.deepEqual(switched.items[1], initial);
    near(Number(await input(pinned, "宽度").inputValue()), initial.width);
    await pinned.locator("[data-pin-control]").click();
    await key("undo", "z");
    await clear();
    await pickBox(1);
    console.log("锁定样式、反向加选、主选框、等宽和固定面板切换目标通过");
    const display = await popup("大小");
    for (const digits of [2, 4]) {
      await display.getByRole("combobox", {name:"精确度"}).selectOption(String(digits));
      for (const name of ["宽度", "高度", "X", "Y"]) {
        const metrics = await input(display, name).evaluate(el => [el.scrollWidth, el.clientWidth, el.value]);
        assert(metrics[0] <= metrics[1] + 1, name + " 显示不全 " + JSON.stringify(metrics));
      }
    }
    await p.keyboard.press("Escape");
    for (const [name, axis, value] of [["X", "x", 237.5], ["Y", "y", 256.25]]) {
      const menu = await sizePanel();
      assert(Math.abs(Number(await input(menu, name).inputValue()) - center[axis]) < 0.006);
      const scene = await set(menu, name, value);
      near(scene.selection.geometry.center[axis], value);
      const other = axis === "x" ? "y" : "x";
      near(scene.items[1][other], initial[other]);
      near(Number(await input(menu, name).inputValue()), value);
      await p.keyboard.press("Escape");
      await undo(single);
    }
    // 位置框输入超出纸面时，回显实际中心。左右和上下边距各不相同。
    for (const [name, axis, value, expected] of [
      ["X", "x", 0, padding.left * mm + initial.width / 2],
      ["X", "x", 9999, doc.page.width - padding.right * mm - initial.width / 2],
      ["Y", "y", 0, padding.top * mm + initial.height / 2],
      ["Y", "y", 9999, doc.page.height - padding.bottom * mm - initial.height / 2],
    ]) {
      const menu = await sizePanel();
      const scene = await set(menu, name, value);
      near(scene.selection.geometry.center[axis], expected);
      assert(Math.abs(Number(await input(menu, name).inputValue()) - expected) < 0.006);
      // 已经贴住各侧页边距时，再加宽或转动。尺寸和角度仍应准确，中心只按溢出量校正。
      const fitted = axis === "x" ? await set(menu, "宽度", 145) : await set(menu, "角度", 90);
      const span = axis === "x" ? 145 : initial.width;
      const previous = axis === "x" ? initial.width : initial.height;
      const corrected = expected + (value === 0 ? 1 : -1) * (span - previous) / 2;
      near(fitted.selection.geometry.center[axis], corrected);
      near(axis === "x" ? fitted.items[1].width : fitted.items[1].rotation, axis === "x" ? 145 : 90);
      assert(Math.abs(Number(await input(menu, name).inputValue()) - corrected) < 0.006);
      assert.equal(fitted.history.undo.length, scene.history.undo.length + 1);
      await p.keyboard.press("Escape");
      assert.deepEqual((await key("undo", "z")).items, scene.items);
      assert.deepEqual((await key("redo", "Shift+z")).items, fitted.items);
      assert.deepEqual((await key("undo", "z")).items, scene.items);
      await undo(single);
    }
    for (const linked of [false, true]) {
      for (const [name, axis, value] of [["宽度", "width", 145], ["高度", "height", 90]]) {
        const menu = await sizePanel();
        const lock = item(menu, "锁定纵横比");
        if ((await lock.getAttribute("aria-pressed")) !== String(linked)) await lock.click();
        const scene = await set(menu, name, value);
        const other = axis === "width" ? "height" : "width";
        near(scene.items[1][axis], value);
        near(scene.items[1][other], initial[other] * (linked ? value / initial[axis] : 1));
        near(scene.selection.geometry.center.x, center.x);
        near(scene.selection.geometry.center.y, center.y);
        await p.keyboard.press("Escape");
        await undo(single);
      }
    }
    // 锁定比例后短边先到达 1pt 下限，长边也必须同步停止。
    const ratioPanel = await sizePanel();
    assert.equal(await item(ratioPanel, "锁定纵横比").getAttribute("aria-pressed"), "true");
    await ratioPanel.getByRole("combobox", { name: "精确度" }).selectOption("4");
    const smallest = await set(ratioPanel, "宽度", 1);
    near(smallest.items[1].height, 1);
    near(smallest.items[1].width, initial.width / initial.height);
    near(smallest.selection.geometry.center.x, center.x);
    near(smallest.selection.geometry.center.y, center.y);
    near(Number(await input(ratioPanel, "宽度").inputValue()), 1.6111);
    await p.keyboard.press("Escape");
    await undo(single);
    // Shift 拖动右侧手柄到左边之外，固定左边中点，宽高不能各自缩成 1pt。
    const shrinkEast = async (left) => {
      const east = await p.locator('[data-handle="e"]').boundingBox();
      const y = east.y + east.height / 2;
      const [leftEdge] = await point(left, center.y);
      await p.mouse.move(east.x + east.width / 2, y);
      await p.mouse.down();
      await p.keyboard.down("Shift");
      await p.mouse.move(leftEdge - 20, y, { steps: 6 });
      const result = await act("gesture_end", () => p.mouse.up());
      await p.keyboard.up("Shift");
      return result;
    };
    const tiny = await shrinkEast(initial.x);
    near(tiny.items[1].height, 1);
    near(tiny.items[1].width, initial.width / initial.height);
    near(tiny.items[1].x, initial.x);
    near(tiny.selection.geometry.center.y, center.y);
    await undo(single);
    for (const [title, label, field, expected] of [
      ["翻转", "水平翻转", "flip_h", true],
      ["翻转", "垂直翻转", "flip_v", true],
      ["旋转", "顺时针旋转 90°", "rotation", 90],
      ["旋转", "逆时针旋转 90°", "rotation", 270],
    ]) {
      const menu = await popup(title);
      const scene = await act("arrange", () => item(menu, label).click());
      assert.equal(scene.items[1][field], expected, label);
      near(scene.selection.geometry.center.x, center.x);
      near(scene.selection.geometry.center.y, center.y);
      await undo(single);
    }
    for (const [name, index] of [["置于顶层", 2], ["置于底层", 0], ["上移一层", 2], ["下移一层", 0]]) {
      const menu = await popup("位置");
      const scene = await act("arrange", () => item(menu, name).click());
      assert.equal(scene.items[index].id, initial.id);
      assert.deepEqual(scene.items[index], initial);
      await undo(single);
    }
    const angleMenu = await popup("旋转");
    const rotated = await set(angleMenu, "角度", -27);
    near(rotated.items[1].rotation, 333);
    await p.keyboard.press("Escape");
    const rotatedSelection = await key("selection_all", "a");
    const same = await sizePanel();
    const straightened = await act("arrange", () => item(same, "相同角度").click());
    assert(straightened.items.every(shape => shape.rotation === 0));
    const restoredAngles = await key("undo", "z");
    assert.deepEqual(restoredAngles.items, rotatedSelection.items);
    assert.deepEqual(restoredAngles.selection.ids, rotatedSelection.selection.ids);
    await undo(single);
    console.log("中心坐标、独立宽高、等比缩放、双向翻转、旋转、相同角度及四种层级通过");
    const axes = [
      ["x", "width", ["左对齐", "水平居中", "右对齐"], "水平等间距", ["左边线", "中线", "右边线"]],
      [
        "y",
        "height",
        ["上对齐", "垂直居中", "底部对齐"],
        "垂直等间距",
        ["上边线", "中线", "下边线"],
      ],
    ];
    for (const multiple of [false, true]) {
      const before = multiple ? await key("selection_all", "a") : single;
      for (const [axis, size, labels] of axes) {
        const lo = multiple
          ? original.items[0][axis]
          : (axis === "x" ? padding.left : padding.top) * mm;
        const hi = multiple
          ? original.items[2][axis] + original.items[2][size]
          : doc.page[size] - (axis === "x" ? padding.right : padding.bottom) * mm;
        for (const [i, label] of labels.entries()) {
          const k = i / 2;
          const after = await choose(label, multiple);
          assert.equal(after.history.undo.length, before.history.undo.length + 1);
          assert.equal(after.history.undo[0].kind, "arrange.align");
          for (const [index, item] of after.items.entries()) {
            const prev = original.items[index];
            if (!multiple && index !== 1) assert.deepEqual(item, prev);
            else {
              near(item[axis] + k * item[size], lo + k * (hi - lo));
              near(item[axis === "x" ? "y" : "x"], prev[axis === "x" ? "y" : "x"]);
              near(item.width, prev.width);
              near(item.height, prev.height);
            }
          }
          const mid = after.items[1];
          const [left, top] = await point(mid.x, mid.y);
          const [right, bottom] = await point(mid.x + mid.width, mid.y + mid.height);
          const box = await viewport.boundingBox();
          assert(
            left >= box.x - 1 &&
              top >= box.y - 1 &&
              right <= box.x + box.width + 1 &&
              bottom <= box.y + box.height + 1,
            label + " 结果应可见",
          );
          await undo(before);
          console.log(multiple ? "选区" : "页面", label, "通过");
        }
      }
    }
    const all = await key("selection_all", "a");
    const anchorX = original.items[0].x;
    const tinyGroup = await shrinkEast(anchorX);
    const scale = 1 / Math.min(...original.items.map((shape) => shape.height));
    for (const [i, shape] of tinyGroup.items.entries()) {
      const before = original.items[i];
      near(shape.width, before.width * scale);
      near(shape.height, before.height * scale);
      near(shape.x, anchorX + (before.x - anchorX) * scale);
    }
    await undo(all);
    for (const label of ["等宽", "等高", "相同大小"]) {
      const menu = await sizePanel();
      const scene = await act("arrange", () => item(menu, label).click());
      const ref = original.items[2];
      for (const [i, shape] of scene.items.entries()) {
        near(shape.width, label === "等高" ? original.items[i].width : ref.width);
        near(shape.height, label === "等宽" ? original.items[i].height : ref.height);
      }
      assert.deepEqual(scene.items[2], ref);
      await undo(all);
    }
    for (const [name, axis, dimension] of [["横向间距", "x", "width"], ["纵向间距", "y", "height"]]) {
      const menu = await popup("对齐");
      const scene = await set(menu, name, 12.7);
      near(scene.items[0][axis], original.items[0][axis]);
      for (const i of [1, 2]) {
        const prev = scene.items[i - 1];
        near(scene.items[i][axis] - prev[axis] - prev[dimension], 36);
      }
      await p.keyboard.press("Escape");
      await undo(all);

      const limit = doc.page[dimension] - (axis === "x" ? padding.right : padding.bottom) * mm;
      const panel = await popup("对齐");
      const bounded = await set(panel, name, 1000);
      const [first, mid, last] = bounded.items;
      assert.deepEqual(first, original.items[0]);
      near(last[axis] + last[dimension], limit);
      near(mid[axis] - first[axis] - first[dimension], last[axis] - mid[axis] - mid[dimension]);
      const gap = mid[axis] - first[axis] - first[dimension];
      near(Number(await input(panel, name).inputValue()), Math.round((gap / mm) * 100) / 100);
      assert.equal(bounded.history.undo.length, all.history.undo.length + 1);
      const repeat = await set(panel, name, 1000);
      assert.deepEqual(repeat.items, bounded.items);
      assert.deepEqual(repeat.history, bounded.history);
      await p.keyboard.press("Escape");
      await undo(all);
    }
    console.log("等宽、等高、相同大小、指定间距、页边距限制和撤销后保留基准通过");
    for (const [axis, size, , title, by] of axes) {
      for (const [i, basis] of [...by, null].entries()) {
        const label = basis ? title + "（以" + basis + "为基准）" : title;
        const after = await choose(label, true);
        const [first, mid, last] = after.items;
        assert.equal(after.history.undo.length, all.history.undo.length + 1);
        near(first[axis], original.items[0][axis]);
        near(last[axis], original.items[2][axis]);
        if (basis) {
          const at = (item) => item[axis] + (item[size] * i) / 2;
          near(2 * at(mid), at(first) + at(last));
        } else near(mid[axis] - first[axis] - first[size], last[axis] - mid[axis] - mid[size]);
        await undo(all);
        console.log(label, "通过");
      }
    }
    for (const [axis, size, , title, by] of axes) {
      const lo = (axis === "x" ? padding.left : padding.top) * mm;
      const hi = doc.page[size] - (axis === "x" ? padding.right : padding.bottom) * mm;
      for (const [i, basis] of [...by, null].entries()) {
        const name = basis ? title + "（以" + basis + "为基准）" : title;
        await p
          .locator('[data-ribbon-tab="home"]')
          .getByRole("button", { name: "对齐", exact: true })
          .click();
        const menu = p.getByRole("menu", { name: "对齐", exact: true });
        await menu.getByRole("checkbox", { name: "相对页面" }).check();
        const after = await act("arrange", () =>
          menu.getByRole("menuitem", { name, exact: true }).click(),
        );
        const [first, mid, last] = after.items;
        near(first[axis], lo);
        near(last[axis] + last[size], hi);
        near(after.page[size], doc.page[size]);
        if (basis) {
          const at = (item) => item[axis] + (item[size] * i) / 2;
          near(2 * at(mid), at(first) + at(last));
        } else near(mid[axis] - first[axis] - first[size], last[axis] - mid[axis] - mid[size]);
        await undo(all);
      }
    }
    const result = await choose("右对齐", false);
    await undo(all);
    assert.deepEqual((await key("redo", "Shift+z")).items, result.items);
    await p.close();
    await run("doc_new", { title: "换页" });
    await run("doc_open", { id: doc.doc.id });
    assert.deepEqual((await run("scene_get")).items, result.items);
    // 移动连接线的其中一个图形，只改变这一端。撤销需要恢复真实路线。
    const [a, b] = result.items;
    const attached = await run("connector_insert", {
      start: { x: a.x + a.width / 2, y: a.y + a.height },
      end: { x: b.x + b.width / 2, y: b.y },
      connector: "straight",
    });
    await run("selection_set", { ids: [a.id] });
    const moved = await run("arrange", {
      action: { kind: "align", alignment: "left", target: "page" },
    });
    const wire = moved.items.at(-1);
    near(wire.ends[0].x, a.width / 2);
    near(wire.ends[0].y, a.y + a.height);
    assert.deepEqual(wire.ends[1], attached.items.at(-1).ends[1]);
    assert.deepEqual((await run("undo")).items, attached.items);
    // 订单处理流程：对照实际绘制的灰框，不能把支付节点移动到纸张边缘。
    await call("view_preferences", {
      edits: [["editor.view", JSON.stringify({ ...view, margins: true })]],
    });
    const order = await run("doc_new_from_template", { template: "order" });
    const pay = order.items.find((item) => item.raw_text === "在线支付");
    assert(pay);
    const orderPage = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1454, height: 902 },
    });
    orderPage.setDefaultTimeout(6000);
    orderPage.on("pageerror", (e) => errors.push(e.message));
    await orderPage.goto(url);
    await orderPage.locator('[data-doc-id="' + order.doc.id + '"]').click();
    const guide = orderPage.locator('[data-canvas="margins"]');
    await guide.waitFor();
    const frameLeft = Number(await guide.getAttribute("x"));
    near(frameLeft, 10 * mm);
    const payment = (scene) => scene.items.find((item) => item.id === pay.id);
    const orderAct = async (cmd, fn) => {
      const [response] = await Promise.all([
        orderPage.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
        fn(),
      ]);
      assert(response.ok());
      return response.json();
    };
    const xy = await orderPage.locator('[data-canvas="page"]').evaluate((el, rect) => {
      const pt = new DOMPoint(rect.x + rect.width / 2, rect.y + rect.height / 2).matrixTransform(
        el.getScreenCTM(),
      );
      return [pt.x, pt.y];
    }, pay);
    const picked = await orderAct("selection_pick", () => orderPage.mouse.click(...xy));
    assert.deepEqual(picked.selection.ids, [pay.id]);
    const leftAlign = async () => {
      await orderPage
        .locator('[data-ribbon-tab="home"]')
        .getByRole("button", { name: "对齐", exact: true })
        .click();
      return orderAct("arrange", () =>
        orderPage.getByRole("menuitem", { name: "左对齐", exact: true }).click(),
      );
    };
    const aligned = await leftAlign();
    near(payment(aligned).x, frameLeft);
    near(payment(aligned).y, pay.y);
    const linked = aligned.items
      .flatMap((item) => item.ends)
      .filter(
        (pt) =>
          Math.abs(pt.x - frameLeft - pay.width / 2) < 1e-6 &&
          [pay.y, pay.y + pay.height].some((y) => Math.abs(y - pt.y) < 1e-6),
      );
    assert.equal(linked.length, 2);
    const undoOrder = async () => {
      await orderPage.locator("[data-canvas-viewport]").focus();
      assert.deepEqual(
        (await orderAct("undo", () => orderPage.keyboard.press(mod + "+z"))).items,
        order.items,
      );
    };
    await undoOrder();
    await orderPage.getByRole("tab", { name: "视图", exact: true }).click();
    await orderPage
      .locator('[data-ribbon-tab="view"]')
      .getByRole("checkbox", { name: "页边距", exact: true })
      .click();
    await guide.waitFor({ state: "hidden" });
    await orderPage.getByRole("tab", { name: "开始", exact: true }).click();
    near(payment(await leftAlign()).x, 0);
    await undoOrder();
    await orderPage.close();
    console.log("订单模板支付节点、上下连接线及切换页边距通过");
    assert.deepEqual(errors, []);
    console.log(native ? "GPU" : "SVG", "六向对齐、八种分布、撤销、重做和重开通过");
  });
} finally {
  await browser.close();
}
