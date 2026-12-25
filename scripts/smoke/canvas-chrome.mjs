import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, webkit } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-canvas-chrome-"));
const safari = process.env.EM_BROWSER === "webkit";
const browser = safari
  ? await webkit.launch({ executablePath: process.env.EM_WEBKIT_EXECUTABLE })
  : await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(join(root, "test.db"), async (call, url) => {
    await useSvgFixture(call);
    const doc = await call("doc_new", { title: "画布外围检查" });
    const p = await browser.newPage({
      locale: "zh-CN",
      viewport: { width: 1440, height: 900 },
      deviceScaleFactor: 2,
    });
    p.setDefaultTimeout(6000);
    await p.goto(url);
    await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
    const paper = p.locator('[data-canvas="page"]');
    await paper.waitFor();
    assert.equal(await paper.evaluate((el) => getComputedStyle(el).backgroundColor), "rgb(255, 255, 255)");
    assert.equal(await p.locator("[data-canvas-viewport]").evaluate((el) => getComputedStyle(el).backgroundColor),
      "rgb(236, 235, 241)");
    const unit = p.locator('[data-canvas="ruler-unit"]');
    const track = (axis) => p.locator('[data-scrollbar="' + axis + '"]');
    async function check(ruler, mode) {
      // 浏览器联调桥不挂原生图层。临时加入桌面成功呈现的标记，激活相同的透明背景规则。
      const colors = await paper.evaluate((page, mode) => {
        const marker = document.createElementNS(page.namespaceURI, "g");
        marker.setAttribute("data-present", mode);
        page.append(marker);
        try {
          const color = (s) => getComputedStyle(document.querySelector(s)).backgroundColor;
          return {
            paper: color('[data-canvas="page"]'),
            viewport: color("[data-canvas-viewport]"),
            bottom: getComputedStyle(
              document.querySelector('[data-scrollbar="horizontal"]').parentElement,
            ).backgroundColor,
            frame: [...document.querySelectorAll('[data-canvas^="ruler-"],[data-scrollbar]')].map(
              (el) => [
                el.dataset.canvas ?? el.dataset.scrollbar,
                getComputedStyle(el).backgroundColor,
              ],
            ),
          };
        } finally {
          marker.remove();
        }
      }, mode);
      assert.equal(colors.paper, "rgba(0, 0, 0, 0)");
      assert.equal(colors.viewport, colors.paper);
      assert.equal(colors.bottom, "rgb(255, 255, 255)");
      assert.equal(colors.frame.length, ruler ? 5 : 2);
      for (const [part, fill] of colors.frame) assert.equal(fill, "rgb(255, 255, 255)", part);
      const viewport = await p.locator("[data-canvas-viewport]").boundingBox();
      const h = await track("horizontal").boundingBox();
      const v = await track("vertical").boundingBox();
      assert.deepEqual(
        [h.x, h.width, v.y, v.height],
        [viewport.x, viewport.width, viewport.y, viewport.height],
      );
      assert.equal(v.x, viewport.x + viewport.width);
      assert(h.y >= viewport.y + viewport.height && h.y <= viewport.y + viewport.height + 1);
    }
    await check(true, "metal");
    await unit.click();
    await p.getByRole("menuitemcheckbox", { name: "英寸" }).click();
    await unit.filter({ hasText: "in" }).waitFor();
    await p.getByRole("tab", { name: "视图", exact: true }).click();
    const toggle = p.getByRole("checkbox", { name: "标尺", exact: true });
    await toggle.click();
    await unit.waitFor({ state: "hidden" });
    await check(false, "dcomp");
    await toggle.click();
    await unit.waitFor();
    await p.setViewportSize({ width: 1100, height: 700 });
    await check(true, "metal");
    for (const axis of ["horizontal", "vertical"]) {
      const bar = track(axis);
      const r = await bar.boundingBox();
      await p.mouse.click(
        r.x + r.width * (axis === "horizontal" ? 0.99 : 0.5),
        r.y + r.height * (axis === "vertical" ? 0.99 : 0.5),
      );
      await p.waitForFunction(
        (axis) =>
          document
            .querySelector('[data-scrollbar="' + axis + '"]')
            .getAttribute("aria-valuenow") === "100",
        axis,
      );
    }
    // 两条轴已在末端。继续超拖后只反向 12px，纸面应立刻跟随。
    const viewport = await p.locator("[data-canvas-viewport]").boundingBox();
    const x = viewport.x + viewport.width / 2;
    const y = viewport.y + viewport.height / 2;
    const before = await paper.boundingBox();
    await p.mouse.move(x, y);
    await p.mouse.down({ button: "middle" });
    await p.mouse.move(x - 60, y - 60, { steps: 4 });
    await p.mouse.move(x - 48, y - 48);
    await p.mouse.up({ button: "middle" });
    await p.waitForFunction(({ x, y }) => {
      const r = document.querySelector('[data-canvas="page"]').getBoundingClientRect();
      return Math.abs(r.left - x - 12) < 1 && Math.abs(r.top - y - 12) < 1;
    }, before);
    const band = p.getByRole("group", { name: "快速取色", exact: true });
    const chips = band.getByRole("button", { name: /^#[0-9a-f]{6}$/ });
    assert.equal(await chips.count(), 91);
    const row = band.locator(".color-swatches");
    const narrow = await row.boundingBox();
    await p.mouse.move(narrow.x + 40, narrow.y + 6);
    const prior = await paper.boundingBox();
    await p.mouse.wheel(0, 1800);
    await p.waitForFunction(() => {
      const strip = document.querySelector(".color-swatches");
      return strip.scrollLeft > 0 && strip.scrollLeft + strip.clientWidth >= strip.scrollWidth - 1;
    });
    assert.deepEqual(await paper.boundingBox(), prior);
    for (const width of [1816, 2560, 1440]) {
      await p.setViewportSize({ width, height: 900 });
      const stats = await band.evaluate((band) => {
        const bounds = band.getBoundingClientRect();
        const buttons = [...band.querySelectorAll('button[aria-label^="#"]')];
        const rects = buttons.map((b) => b.getBoundingClientRect());
        const widths = rects.map((r) => r.width);
        return {
          left: rects[0].left - bounds.left,
          right: bounds.right - rects.at(-1).right,
          spread: Math.max(...widths) - Math.min(...widths),
          gap: rects[1].left - rects[0].right,
          full: buttons.every((b, i) => b.disabled && getComputedStyle(b).opacity === "1"
            && getComputedStyle(b).borderRadius === "2px" && rects[i].height === 14),
        };
      });
      assert(stats.full && Math.abs(stats.left - 32) < 1 && Math.abs(stats.right - 4) < 1,
        JSON.stringify({ width, stats }));
      assert(stats.spread < 1 && Math.abs(stats.gap - (width >= 1816 ? 2 : 1)) < 0.1);
    }
    await p.close();
    console.log(
      safari ? "WebKit" : "Chromium",
      "原生呈现透明区、标尺交角、单位切换、横竖轨道、显隐、窄窗取色和宽屏色带通过",
    );
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
