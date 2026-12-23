import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-flow-follow-"));
const native = process.env.EM_NATIVE === "1";
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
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
    await verify(picked, "普通播放");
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
    const frame = receive("gesture_frame");
    await p.mouse.move(x + 70, y - 30, { steps: 6 });
    await frame;
    await p.locator("[data-move-preview]").waitFor();
    await verify(await call("scene_get", { zoom: 1 }), "拖动中");
    const end = receive("gesture_end");
    await p.mouse.up();
    await verify(await (await end).json(), "松手");
    await p.close();
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
