import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-flow-follow-"));
const native = process.env.EM_NATIVE === "1";
const browser = await launchSmokeBrowser();
try {
  await withBridge(join(root, "test.db"), async (call, url) => {
    if (!native) await useSvgFixture(call);
    const doc = await call("doc_new_from_template", {
      template: "order",
      title: "移动时追踪流向",
      zoom: 1,
    });
    const payment = doc.items.find((item) => item.raw_text === "在线支付");
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1560, height: 1140 } });
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const page = p.locator('[data-canvas="page"]');
    await page.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const point = () =>
      page.evaluate((el, item) => {
        const pt = new DOMPoint(item.x + item.width / 2, item.y + item.height / 2).matrixTransform(
          el.getScreenCTM(),
        );
        return [pt.x, pt.y];
      }, payment);
    const receive = (name) => p.waitForResponse((r) => r.url().endsWith("/ipc/" + name));
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    await p.getByRole("checkbox", { name: "流向动效", exact: true }).click();
    const pick = receive("selection_pick");
    await p.mouse.click(...(await point()));
    const picked = await (await pick).json();
    const paths = p.getByRole("combobox", { name: "追踪路径" });
    let ids = picked.selection.related_lines.filter(([, near]) => near).map(([id]) => id);
    const verify = async (scene, phase) => {
      const expected = ids
        .map((id) => scene.items.find((i) => i.id === id))
        .map((i) => [i.path, "translate(" + i.x + " " + i.y + ")"]);
      await p.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      const actual = await p
        .locator(".flow-pulse")
        .evaluateAll((groups) =>
          groups.map((g) => [
            g.querySelector("animateMotion").getAttribute("path"),
            g.parentNode.getAttribute("transform"),
          ]),
        );
      const offsets = await p.locator("[data-flow-head]").evaluateAll((heads) =>
        heads.map((head) => {
          const trail = head.parentNode.querySelector(".flow-direction");
          const pt = new DOMPoint(0, 0)
            .matrixTransform(head.getScreenCTM())
            .matrixTransform(trail.getScreenCTM().inverse());
          const length = trail.getTotalLength();
          let min = Infinity;
          for (let d = 0; d <= length; d += 0.5) {
            const sample = trail.getPointAtLength(d);
            min = Math.min(min, Math.hypot(pt.x - sample.x, pt.y - sample.y));
          }
          return min;
        }),
      );
      assert(
        offsets.every((v) => v < 1),
        phase + " 亮点离开路径 " + offsets,
      );
      console.log(phase, "目标", ids.length, "实际", actual.length);
      assert.deepEqual(actual.sort(), expected.sort());
    };
    async function checkMotion(phase) {
      const heads = p.locator("[data-flow-head]");
      const frames = await heads.evaluateAll(async (elements) => {
        const sample = () => elements.map((head) => {
          const m = head.getScreenCTM();
          const path = head.parentElement.querySelector(".flow-direction");
          return [m.e, m.f, getComputedStyle(path).strokeDashoffset];
        });
        const first = sample();
        const start = performance.now();
        while (performance.now() - start < 1800) {
          await new Promise(requestAnimationFrame);
          const current = sample();
          if (current.every(([x, y, dash], i) =>
            Math.hypot(x - first[i][0], y - first[i][1]) > 1 && dash !== first[i][2]))
            return current.length;
        }
        return 0;
      });
      assert(ids.length > 0);
      assert.equal(frames, ids.length, phase + " 每条线的亮点和引线都应随时间前进");
    }
    await verify(picked, "普通播放");
    await checkMotion("普通播放");
    await paths.selectOption({ index: 1 });
    ids = picked.selection.structure.paths[0].lines;
    await verify(picked, "追踪");
    let current;
    await p.mouse.move(110, 110);
    for (const code of ["ArrowDown", "ArrowRight", "ArrowUp", "ArrowLeft"]) {
      const arranged = receive("arrange");
      await p.keyboard.press("Shift+" + code);
      current = await (await arranged).json();
      await verify(current, code);
    }
    const [x, y] = await point();
    await p.mouse.move(x, y);
    await p.mouse.down();
    // 高频帧会合并。等指定落点的回包，不能拿首次回包后的旧场景与下一帧动效比较。
    for (const [dx, dy] of [[35, -15], [70, -30]]) {
      // WebKit 将鼠标位置取整，预期坐标与实际派发都用整数像素。
      const dest = [Math.round(x + dx), Math.round(y + dy)];
      const target = await page.evaluate((el, xy) => {
        const point = new DOMPoint(...xy).matrixTransform(el.getScreenCTM().inverse());
        return [point.x, point.y];
      }, dest);
      const frame = p.waitForResponse((r) => {
        if (!r.url().endsWith("/ipc/gesture_frame")) return false;
        const { point } = r.request().postDataJSON().req;
        return Math.hypot(point.x - target[0], point.y - target[1]) * point.zoom < 1;
      });
      await p.mouse.move(...dest, { steps: 6 });
      assert((await frame).ok());
      await p.locator("[data-move-preview]").waitFor();
      await verify(await call("scene_get", { zoom: 1 }), "拖动中 " + dx);
    }
    const end = receive("gesture_end");
    await p.mouse.up();
    await verify(await (await end).json(), "松手");
    await checkMotion("松手");
    await p.close();
  });
  // 固定页靠边障碍不能把自动路线赶到纸外。删除障碍和撤销都要同步更新流向。
  const edgeDb = join(root, "edge.db");
  let saved;
  await withBridge(edgeDb, async (call, url) => {
    if (!native) await useSvgFixture(call);
    const run = (name, req = {}) => call(name, { zoom: 1, ...req });
    const { doc } = await run("doc_new", { title: "固定页面内避障" });
    await run("page", { action: { kind: "set_auto_expand", enabled: false } });
    for (const x of [100, 400]) {
      await run("element_insert", { shape: "rectangle", x, y: 0, width: 100, height: 40, exact: true });
    }
    const { selection } = await run("connector_insert", {
      start: { x: 200, y: 20 }, end: { x: 400, y: 20 }, connector: "orthogonal",
    });
    const id = selection.ids[0];
    const line = (scene) => scene.items.find((i) => i.id === id);
    const direct = line(await run("element_style_set", { flow_animation: true }));
    const wall = await run("element_insert", {
      shape: "rectangle", x: 270, y: 0, width: 50, height: 90, exact: true,
    });
    const detour = line(wall);
    assert(detour.y >= 0 && detour.y + detour.height > 90, JSON.stringify([detour.y, detour.path]));
    await run("selection_set", { ids: [] });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1800, height: 1350 } });
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.id + '"]').click();
    const paper = p.locator('[data-canvas="page"]');
    await paper.waitFor();
    if (native) await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
    const verify = async (expected) => {
      await p.waitForFunction(({ id, x, y, path }) => {
        const groups = document.querySelectorAll("[data-flow-line]");
        return groups.length === 1 && groups[0].dataset.flowLine === id &&
          groups[0].getAttribute("transform") === "translate(" + x + " " + y + ")" &&
          groups[0].querySelector("animateMotion")?.getAttribute("path") === path;
      }, expected);
    };
    await verify(detour);
    const mod = process.platform === "darwin" ? "Meta" : "Control";
    const fire = async (name, action) => {
      const received = p.waitForResponse((r) => r.url().endsWith("/ipc/" + name));
      await action();
      return (await received).json();
    };
    const at = await paper.evaluate((el) => {
      const point = new DOMPoint(295, 45).matrixTransform(el.getScreenCTM());
      return [point.x, point.y];
    });
    await fire("selection_pick", () => p.mouse.click(...at));
    for (const [key, cmd, expected] of [
      ["Delete", "element_delete", direct],
      [mod + "+z", "undo", detour],
      [mod + "+Shift+z", "redo", direct],
      [mod + "+z", "undo", detour],
    ]) {
      saved = await fire(cmd, () => p.keyboard.press(key));
      assert.deepEqual(line(saved), expected);
      await verify(expected);
    }
    await p.close();
  });
  await withBridge(edgeDb, async (call) => {
    assert.deepEqual((await call("doc_restore", { zoom: 1 })).items, saved.items);
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
