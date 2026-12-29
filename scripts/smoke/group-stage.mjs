// 第 8 批「分组与演示进阶」：组折叠占位框（右键折叠 / 展开）、进入 / 退出组钻取、链接动作
// （隐藏图层 / 折叠组，经链接对话框设置）、推挤移动（对齐菜单开关 + 拖动推开）、动画分步
// （幻灯片面板设置 + 演示时逐步显示）。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-group-stage-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
const mod = process.platform === "darwin" ? "Meta" : "Control";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    const doc = await call("doc_new", { title: "分组与演示" });
    const docId = doc.doc.id;
    const insert = async (x, y, w, h) => {
      const scene = await call("element_insert", {
        shape: "rectangle",
        x,
        y,
        width: w,
        height: h,
        exact: true,
        zoom,
      });
      return scene.selection.ids[0];
    };
    const idA = await insert(200, 220, 60, 40);
    const idB = await insert(270, 220, 60, 40);
    const idC = await insert(200, 380, 60, 40);
    const layered = await call("layer_add", { name: "动作层", zoom });
    const layerId = layered.page.layers.at(-1).id;
    await call("layer_move_elements", { layer: layerId, ids: [idC], zoom });

    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.locator('[data-doc-id="' + docId + '"]').click();
    const canvas = p.locator('[data-canvas="page"]');
    await canvas.waitFor();
    const scene = () => call("scene_get", { zoom });
    const xy = async (x, y) =>
      canvas.evaluate(
        (node, [px, py]) => {
          const point = new DOMPoint(px, py).matrixTransform(node.getScreenCTM());
          return [point.x, point.y];
        },
        [x, y],
      );
    const waitScene = async (predicate, what) => {
      for (let i = 0; i < 80; i++) {
        const now = await scene();
        if (predicate(now)) {
          await sleep(180);
          return now;
        }
        await sleep(100);
      }
      assert.fail(what + "：" + JSON.stringify(await scene()));
    };
    const menuItem = (name) => p.getByRole("menuitem", { name, exact: true });
    const waitFor = async (check, what) => {
      for (let i = 0; i < 50; i++) {
        if (await check()) return;
        await sleep(100);
      }
      assert.fail("界面没有跟上：" + what);
    };
    const clickDoc = async (x, y, { modifiers = [], ...options } = {}) => {
      const at = await xy(x, y);
      for (const key of modifiers) await p.keyboard.down(key);
      await p.mouse.click(at[0], at[1], options);
      for (const key of modifiers) await p.keyboard.up(key);
    };
    const centerOf = (item) => [item.x + item.width / 2, item.y + item.height / 2];

    // ---- 推挤移动：对齐菜单里打开开关，拖动 A 把 B 沿较小重叠方向推开 ----
    const original = await scene();
    const a0 = original.items.find((i) => i.id === idA);
    const b0 = original.items.find((i) => i.id === idB);
    await p.getByRole("button", { name: "对齐", exact: true }).first().click();
    const alignMenu = p.getByRole("menu", { name: "对齐", exact: true });
    await alignMenu.getByRole("checkbox", { name: "推挤移动", exact: true }).check();
    await p.keyboard.press("Escape");
    const aCenter = centerOf(a0);
    const aStart = await xy(...aCenter);
    const aEnd = await xy(aCenter[0] + 20, aCenter[1]);
    await p.mouse.move(aStart[0], aStart[1]);
    await p.mouse.down();
    await p.mouse.move(aEnd[0], aEnd[1], { steps: 8 });
    await p.mouse.up();
    const pushed = await waitScene(
      (now) =>
        now.items.some((i) => i.id === idA && Math.abs(i.x - (a0.x + 20)) < 0.6) &&
        now.items.some((i) => i.id === idB && Math.abs(i.x - (b0.x + 10)) < 0.6),
      "推挤移动",
    );
    assert.equal(pushed.history.undo[0].kind, "move");
    // 撤销：A 与 B 一起回到原位（同一步）
    await p.keyboard.press(mod + "+z");
    await waitScene(
      (now) =>
        now.items.some((i) => i.id === idA && Math.abs(i.x - a0.x) < 0.2) &&
        now.items.some((i) => i.id === idB && Math.abs(i.x - b0.x) < 0.2),
      "撤销推挤移动",
    );
    // 关掉「推挤移动」，避免影响后面的拖动
    await p.getByRole("button", { name: "对齐", exact: true }).first().click();
    await p
      .getByRole("menu", { name: "对齐", exact: true })
      .getByRole("checkbox", { name: "推挤移动", exact: true })
      .uncheck();
    await p.keyboard.press("Escape");

    // ---- 组合（快捷键）→ 右键折叠组 → 占位框 ----
    await clickDoc(...aCenter);
    await waitScene((now) => now.selection?.ids?.includes(idA), "点选 A");
    await clickDoc(...centerOf(b0), { modifiers: ["Shift"] });
    await waitScene((now) => now.selection?.ids?.includes(idB), "Shift 加选 B");
    await p.getByRole("button", { name: "组合", exact: true }).first().click();
    const grouped = await waitScene(
      (now) =>
        now.items.find((i) => i.id === idA)?.group_id &&
        now.items.find((i) => i.id === idA).group_id ===
          now.items.find((i) => i.id === idB)?.group_id,
      "组合",
    );
    const groupId = grouped.items.find((i) => i.id === idA).group_id;
    await clickDoc(...aCenter, { button: "right" });
    await menuItem("折叠组").click();
    const collapsed = await waitScene(
      (now) => now.page.collapsed_groups.length === 1 && now.items.length === 2,
      "折叠组",
    );
    assert.equal(collapsed.page.collapsed_groups[0].group_id, groupId);
    await waitFor(
      async () => (await p.getByText("组（2 个元素）", { exact: true }).count()) >= 1,
      "占位框文字",
    );
    // 折叠后直接拖占位框：整组一起动（选区是整组，不只是占位代表）；撤销一步一起回去。
    // 场景里只有占位项（成员不渲染），它的框按成员当下的外接框算——它动了就是成员动了。
    // 页面在视口里按自己的缩放画着：拖 24pt 要按 CTM 的比例换算成屏幕像素
    const scale = await canvas.evaluate((node) => node.getScreenCTM().a);
    const placeholder = (now) => now.items.find((i) => i.placeholder?.group === groupId);
    const beforeDrag = placeholder(await scene());
    assert.ok(beforeDrag, "占位项在场景里");
    const grip = await xy(beforeDrag.x + beforeDrag.width / 2, beforeDrag.y + beforeDrag.height / 2);
    await p.mouse.move(...grip);
    await p.mouse.down();
    await p.mouse.move(grip[0] + 24 * scale, grip[1], { steps: 6 });
    await p.mouse.up();
    const dragged = await waitScene(
      (now) => Math.abs(placeholder(now).x - beforeDrag.x - 24) < 0.6,
      "拖占位框整组一起动",
    );
    assert.equal(dragged.history.undo[0]?.kind, "move", "拖占位框是普通的一步移动");
    assert.equal(dragged.history.undo[0]?.count, 2, "两个成员一起动");
    await p.keyboard.press(`${mod}+z`);
    await waitScene(
      (now) => Math.abs(placeholder(now).x - beforeDrag.x) < 0.2,
      "撤销拖占位框",
    );

    // ---- 钻取：右键占位框进入组 → 组外元素看不到 → 面包屑退出 ----
    await clickDoc(280, 240, { button: "right" });
    await menuItem("进入组").click();
    const drilled = await waitScene((now) => now.drill === groupId, "进入组钻取");
    assert.equal(drilled.items.length, 1, "钻取后只剩占位框（组外元素被隐藏）");
    const crumb = p.locator("[data-drill-breadcrumb]");
    await crumb.waitFor();
    await crumb.getByRole("button", { name: "退出组", exact: true }).click();
    await waitScene((now) => !now.drill, "退出钻取");
    await crumb.waitFor({ state: "detached" });

    // ---- 展开组：右键占位框 ----
    await clickDoc(280, 240, { button: "right" });
    await menuItem("展开组").click();
    await waitScene(
      (now) => now.page.collapsed_groups.length === 0 && now.items.length === 3,
      "展开组",
    );
    assert.equal(await p.getByText("组（2 个元素）", { exact: true }).count(), 0);

    // ---- 双击占位框 = 展开这个组（不进文字编辑：占位框的 id 是占位代表的元素，编辑会把标签写进它）----
    await clickDoc(...aCenter, { button: "right" });
    await menuItem("折叠组").click();
    await waitScene(
      (now) => now.page.collapsed_groups.length === 1 && now.items.length === 2,
      "再次折叠",
    );
    await clickDoc(280, 240, { clickCount: 2 });
    await waitScene(
      (now) => now.page.collapsed_groups.length === 0 && now.items.length === 3,
      "双击占位框展开",
    );
    assert.equal(await p.locator("[contenteditable]").count(), 0, "双击占位框不进文字编辑");
    assert.equal(await p.getByText("组（2 个元素）", { exact: true }).count(), 0);

    // ---- 链接动作：经「超链接」对话框给 A 加「隐藏图层」动作；按住 ⌘/Ctrl 点 A 执行 ----
    await clickDoc(...aCenter);
    await waitScene((now) => now.selection?.ids?.includes(idA), "点选 A");
    await clickDoc(...aCenter, { button: "right" });
    await menuItem("超链接…").click();
    const linkDialog = p.getByRole("dialog", { name: "超链接" });
    await linkDialog.waitFor();
    const actionSelect = linkDialog.getByRole("combobox", { name: "添加动作…" });
    await actionSelect.selectOption({ label: "隐藏图层 · 动作层" });
    await linkDialog.getByRole("button", { name: "确定", exact: true }).click();
    await linkDialog.waitFor({ state: "detached" });
    const linked = await waitScene(
      (now) => (now.items.find((i) => i.id === idA)?.link_actions?.length ?? 0) === 1,
      "链接动作保存",
    );
    assert.equal(linked.items.find((i) => i.id === idA).link_actions[0].kind, "show_layer");
    await clickDoc(...aCenter, { modifiers: [mod] });
    await waitScene(
      (now) =>
        now.page.layers.find((layer) => layer.id === layerId)?.visible === false &&
        now.items.length === 2,
      "点击动作链接隐藏图层",
    );
    // 撤销这一步：图层重新可见（回到后面的分步编辑前）
    await p.keyboard.press(mod + "+z");
    await waitScene(
      (now) =>
        now.page.layers.find((layer) => layer.id === layerId)?.visible === true &&
        now.items.length === 3,
      "撤销隐藏图层",
    );

    // ---- 动画分步：幻灯片面板打开对话框，点选 A、B 各成一步 ----
    await p.getByRole("button", { name: "幻灯片", exact: true }).click();
    const stepsOpen = p.locator("[data-slide-steps-open]");
    await stepsOpen.waitFor();
    await stepsOpen.click();
    const stepsDialog = p.getByRole("dialog", { name: "动画分步" });
    await stepsDialog.waitFor();
    await stepsDialog.locator('[data-step-element="' + idA + '"]').click();
    await stepsDialog.getByRole("button", { name: "新建一步", exact: true }).click();
    await stepsDialog.locator('[data-step-element="' + idB + '"]').click();
    await stepsDialog.getByRole("button", { name: "确定", exact: true }).click();
    await stepsDialog.waitFor({ state: "detached" });
    const stepped = await waitScene((now) => now.page.steps.length === 2, "保存动画分步");
    assert.deepEqual(stepped.page.steps[0].ids, [idA]);
    assert.deepEqual(stepped.page.steps[1].ids, [idB]);

    // 从当前页开始演示：先只有不在任何步里的 C，再按空格逐步显示 A、B，再按出现「结束」
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    await p.getByRole("button", { name: "从当前页开始", exact: true }).click();
    const slide = p.locator('[data-canvas="slide"]');
    await slide.waitFor();
    const shownIds = () =>
      slide.evaluate((node) =>
        Array.from(node.querySelectorAll("[data-element-id]"), (el) =>
          el.getAttribute("data-element-id"),
        ),
      );
    await waitFor(async () => (await shownIds()).length === 1, "分步初始只显示未分组元素");
    assert.deepEqual(await shownIds(), [idC]);
    await p.keyboard.press("Space");
    await waitFor(async () => (await shownIds()).length === 2, "第 1 步显示 A");
    assert(await shownIds().then((ids) => ids.includes(idA)));
    await p.keyboard.press("Space");
    await waitFor(async () => (await shownIds()).length === 3, "第 2 步显示 B");
    assert(await shownIds().then((ids) => ids.includes(idB)));
    await p.keyboard.press("Space");
    await p.getByText("结束", { exact: true }).waitFor();
    await p.keyboard.press("Escape");
    await slide.waitFor({ state: "detached" });

    assert.deepEqual(errors, [], "没有页面错误");
    console.log(
      "group-stage 通过：推挤移动、组折叠与占位框、钻取进出、链接动作（隐藏图层）、动画分步与逐步放映",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
