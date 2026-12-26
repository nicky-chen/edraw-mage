import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-image-click-"));
const browser = await launchSmokeBrowser();
try {
  for (const native of [false, true]) {
    await withBridge(join(root, native ? "gpu.db" : "svg.db"), async (call, url) => {
      const name = "图片点选回归";
      const doc = await call("doc_new", { title: name });
      const x = doc.page.width / 2,
        y = doc.page.height / 2;
      const data_url =
        "data:image/png;base64," + readFileSync("src-tauri/icons/128x128.png", "base64");
      const image = async (dx) =>
        (await call("image_insert", { x: x + dx, y, data_url, zoom: 1, name: "test.png" }))
          .selection.ids[0];
      const id = await image(-125);
      await call("element_style_set", {
        shadow: {
          kind: "set", shadow_kind: "perspective", color: "#000000", opacity: 0.6,
          offset_x: 0, offset_y: 12, blur: 6,
        },
        zoom: 1,
      });
      const layers = [];
      for (let i = 0; i < 3; i++) {
        layers.push(await image(110));
        // 插入默认会找空位，必须用引擎命令把三张图移到同一位置。
        await call("arrange", {
          action: { kind: "set_position", x: x + 110 - 48, y: y - 48 },
          zoom: 1,
        });
      }
      const initial = await call("selection_set", { ids: [], zoom: 1 });
      assert.deepEqual(
        initial.items.slice(1).map((item) => [item.x, item.y]),
        layers.map(() => [x + 110 - 48, y - 48]),
      );
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 900 } });
      p.setDefaultTimeout(5500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      p.on("filechooser", () => errors.push("编辑时出现文件选择框"));
      if (!native) await useSvgFixture(call);
      await p.goto(url);
      await p.getByRole("tab", { name, exact: true }).click();
      const page = p.locator('[data-canvas="page"]');
      await page.waitFor();
      if (native) {
        await p.locator('canvas[data-native-canvas="gpu"][data-current="true"]').waitFor();
      }
      const click = async (dx, count = 1, dy = 0) => {
        const pt = await page.evaluate(
          (el, [a, b]) => {
            const pt = new DOMPoint(a, b).matrixTransform(el.getScreenCTM());
            return [pt.x, pt.y];
          },
          [x + dx, y + dy],
        );
        await p.mouse.click(...pt, { clickCount: count });
      };
      const scene = () => call("scene_get", { zoom: 1 });
      const pic = async () => (await scene()).items.find((it) => it.id === id);
      async function expectScene(read, expected) {
        const deadline = Date.now() + 3500;
        let value = read(await scene());
        while (value !== expected && Date.now() < deadline) {
          await delay(50);
          value = read(await scene());
        }
        assert.equal(value, expected);
      }
      const selected = async (expected) => {
        await expectScene((s) => s.selection?.ids[0] ?? null, expected);
        await p.evaluate(
          () =>
            new Promise((resolve) =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))),
            ),
        );
      };
      const toolbar = p.getByRole("toolbar", { name: "图片", exact: true });
      const dialog = p.getByRole("dialog", { name: "编辑图片" });
      const canvas = dialog.locator("canvas");
      const btn = (scope, name) => scope.getByRole("button", { name, exact: true });
      const shot = async (state) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({
            path: join(process.env.EM_SHOTS, (native ? "gpu" : "svg") + "-image-" + state + ".png"),
          });
      };
      const original = await pic();
      const history = (await scene()).history;
      assert(original.perspective);
      if (!native) {
        const node = page.locator('[data-element-id="' + id + '"]');
        await node.locator("image").waitFor();
        assert.equal(await node.locator("g[filter] image").count(), 0, "原图不应模糊");
        assert.equal(await node.locator('g[filter][pointer-events="none"] path').count(), 1);
      }
      await click(-125);
      await selected(id);
      // 96pt 图片底边外 15pt，在向下渐隐的投影内，点击应按画布空白处理。
      await click(-125, 1, 63);
      await selected(null);
      await click(-125);
      await toolbar.waitFor();
      await selected(id);
      assert.equal(await p.locator("[data-handle]").count(), 9);
      assert.equal(await dialog.count(), 0);
      await shot("selected");
      const [download] = await Promise.all([
        p.waitForEvent("download"),
        btn(toolbar, "下载原图").click(),
      ]);
      assert.equal(download.suggestedFilename(), name + ".png");
      assert.deepEqual(readFileSync(await download.path()), readFileSync("src-tauri/icons/128x128.png"));
      assert.deepEqual((await scene()).history, history);
      await selected(id);
      await click(-125);
      await toolbar.waitFor({ state: "hidden" });
      await selected(null);
      for (const layer of [...layers.reverse(), null]) {
        await click(110);
        await selected(layer);
      }
      await click(-125, 2);
      await canvas.waitFor();
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await selected(id);
      await click(-125, 2);
      await canvas.waitFor();
      // 已选对象双击时，等过单击的判定窗口，确保迟到的拾取没有把选框清空。
      await delay(420);
      assert.deepEqual((await scene()).selection?.ids, [id]);
      await shot("edit");
      await btn(dialog, "应用").click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual((await scene()).history, history);
      assert.deepEqual(await pic(), original);
      await p.keyboard.press("F2");
      await canvas.waitFor();
      await dialog.getByRole("slider", { name: "亮度" }).press("ArrowRight");
      await btn(dialog, "重置").click();
      assert.equal(await dialog.getByRole("slider", { name: "亮度" }).inputValue(), "100");
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      await btn(toolbar, "编辑图片").click();
      await canvas.waitFor();
      const box = await canvas.boundingBox();
      await p.mouse.move(box.x + 10, box.y + 10);
      await p.mouse.down();
      await p.mouse.move(box.x + 106, box.y + 106, { steps: 5 });
      await p.mouse.up();
      await dialog.getByText("96 × 96 px").waitFor();
      await dialog.getByRole("slider", { name: "透明度" }).press("ArrowRight");
      const replaced = p.waitForResponse((r) => r.url().endsWith("/ipc/image_replace"));
      await btn(dialog, "应用").click();
      assert((await replaced).ok());
      await dialog.waitFor({ state: "hidden" });
      const edited = await pic();
      assert.notEqual(edited.href, original.href);
      assert.deepEqual({ ...edited, href: original.href }, original);
      const asset = await call("asset_get", { id: edited.href.slice(6) });
      assert.equal(asset.width, 96);
      assert.equal(asset.height, 96);
      assert.equal((await scene()).history.undo.length, history.undo.length + 1);
      await p.keyboard.press("ControlOrMeta+z");
      await expectScene((s) => s.items[0].href, original.href);
      assert.deepEqual(await pic(), original);
      // 页面已更新但旧进程还在运行时，模拟旧版命令忽略扩展字段。
      const legacy = "**/ipc/selection_pick";
      let omitted = false;
      await p.route(legacy, (route) => {
        const data = route.request().postDataJSON();
        if (data.req.cycle_after) {
          omitted = true;
          delete data.req.cycle_after;
        }
        return route.continue({ postData: JSON.stringify(data) });
      });
      await selected(id);
      await click(-125);
      await selected(null);
      assert(omitted);
      await p.unroute(legacy);
      assert.deepEqual(errors, []);
      console.log(
        native ? "GPU" : "SVG",
        "图片透视投影与空白拾取、单选、再点取消、三层轮选、双击、取消与无改动、裁剪调色、一步撤销通过",
      );
      await p.close();
    });
  }
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
