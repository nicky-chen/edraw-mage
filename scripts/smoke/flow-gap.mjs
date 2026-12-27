import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge, useSvgFixture } from "./bridge.mjs";
import assert from "node:assert/strict";
const browser = await launchSmokeBrowser();
try {
  for (const reverse of [false, true])
    await withBridge(":memory:", async (call, url) => {
      if (process.env.EM_NATIVE !== "1") await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      const { doc } = await run("doc_new", { title: "跳线动效" });
      await run("page", { action: { kind: "set_line_jump", style: "gap" } });
      await run("connector_insert", {
        start: { x: 240, y: 300 },
        end: { x: 550, y: 300 },
        connector: "orthogonal",
      });
      const s = await run("connector_insert", {
        start: { x: 400, y: 180 },
        end: { x: 400, y: 420 },
        connector: "orthogonal",
      });
      const id = s.selection.ids[0];
      const scene = await run("element_style_set", {
        begin_arrow: reverse ? "open" : "none",
        end_arrow: "none",
        flow_animation: true,
      });
      const wire = scene.items.find((i) => i.id === id);
      const body = wire.path.slice(0, wire.flow_path_end);
      assert.equal(body, "M0 0 L0 116 M0 124 L0 240");
      await run("selection_set", { ids: [] });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1560, height: 1000 } });
      p.setDefaultTimeout(6000);
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      const pulse = p.locator('[data-flow-line="' + id + '"] .flow-pulse');
      await pulse.waitFor({ state: "attached" });
      assert.equal(await pulse.locator("[data-flow-head]").count(), 1);
      // 直接在实际渲染的 SVG 上采样描边。跨线前、中、后都只应有一条尾迹。
      for (const t of [0.2, 0.55, 0.8]) {
        const sample = await pulse.evaluate(async (el, t) => {
          const svg = el.ownerSVGElement;
          svg.pauseAnimations();
          svg.setCurrentTime(1.6 * t);
          await new Promise((resolve) =>
            requestAnimationFrame(() => requestAnimationFrame(resolve)),
          );
          const head = el.querySelector("[data-flow-head]");
          const local = new DOMPoint(0, 0)
            .matrixTransform(head.getScreenCTM())
            .matrixTransform(el.getScreenCTM().inverse());
          const paths = [...el.querySelectorAll(".flow-direction")];
          const hits = [];
          for (let y = 0; y <= 240; y++) {
            if (paths.some((path) => path.isPointInStroke(new DOMPoint(0, y)))) hits.push(y);
          }
          return { head: local.y, hits };
        }, t);
        const { head, hits } = sample;
        const distance = (reverse ? 1 - t : t) * 232;
        assert(
          Math.abs(head - (distance > 116 ? distance + 8 : distance)) < 0.1,
          JSON.stringify(sample),
        );
        assert(hits.length >= 26 && hits.length <= 31, JSON.stringify(sample));
        assert(!hits.some((y) => y > 116 && y < 124));
        for (const y of hits) {
          const behind = (distance - (y >= 124 ? y - 8 : y)) * (reverse ? -1 : 1);
          assert(behind >= -1 && behind <= 29, JSON.stringify(sample));
        }
      }
      assert.deepEqual((await run("scene_get")).history, scene.history);
      console.log(reverse ? "反向" : "正向", "跨线断口两侧的引线与亮点同步，未重复或消失");
      await p.close();
    });
} finally {
  await browser.close();
}
