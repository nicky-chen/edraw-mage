// 第 4 批「图片非破坏裁剪」：右键进裁剪模式（八个手柄），拖手柄改裁剪区（Shift 等比、Alt 中心），
// Enter 应用（一步撤销、种类 Crop）、Esc 整段还原；画布上只露裁剪区、导出 SVG / PDF 同法；
// 换图保留裁剪。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-crop-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await withBridge(db, async (call, url) => {
    await useSvgFixture(call);
    await call("doc_new", { title: "裁剪" });
    // 一张四色图（左上红、右上绿、左下蓝、右下黄），200×200 像素：借一个空白页的 canvas 生成
    const maker = await browser.newPage();
    const dataUrl = await maker.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 200;
      canvas.height = 200;
      const g = canvas.getContext("2d");
      g.fillStyle = "#ff0000";
      g.fillRect(0, 0, 100, 100);
      g.fillStyle = "#00ff00";
      g.fillRect(100, 0, 100, 100);
      g.fillStyle = "#0000ff";
      g.fillRect(0, 100, 100, 100);
      g.fillStyle = "#ffff00";
      g.fillRect(100, 100, 100, 100);
      return canvas.toDataURL("image/png");
    });
    await maker.close();
    await call("image_insert", { data_url: dataUrl, x: 420, y: 300, zoom });
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1500, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    await p.getByRole("tab", { name: "裁剪", exact: true }).first().click();
    const viewport = p.locator("[data-canvas-viewport]");
    await viewport.waitFor();
    const scene = async () => call("scene_get", { zoom });
    const imageItem = async () => (await scene()).items.find((item) => item.kind === "image");
    const waitImage = async (predicate, what) => {
      for (let i = 0; i < 50; i++) {
        const item = await imageItem();
        if (item && predicate(item)) return item;
        await sleep(100);
      }
      assert.fail(`${what}：${JSON.stringify(await imageItem())}`);
    };
    const cropOf = async () => (await imageItem())?.crop ?? null;
    const near = (a, b, eps = 0.02) => Math.abs(a - b) <= eps;
    const inserted = await waitImage(() => true, "图片在场景里");
    const id = inserted.id;
    // 页面（文档坐标 → 屏幕）的换算：page 元素的框就是整页
    const pageBox = async () => {
      const s = await scene();
      const box = await p.locator("[data-canvas=page]").boundingBox();
      const at = (x, y) => ({
        x: box.x + (x * box.width) / s.page.width,
        y: box.y + (y * box.height) / s.page.height,
      });
      return { box, at };
    };

    // 图片在场景里画出来了（元素节点就是它）
    await p.locator('[data-canvas="content"] [data-element-id="' + id + '"]').waitFor();
    const { at } = await pageBox();
    const center = at(inserted.x + inserted.width / 2, inserted.y + inserted.height / 2);
    /** 在图片正中点一下 / 右键一下：选中它、弹它的右键菜单。 */
    const onImage = async (button = "left") => {
      await p.mouse.click(center.x, center.y, { button });
    };
    const enterCrop = async () => {
      await onImage();
      await onImage("right");
      await p.locator('[data-menu-id="crop-image"]').click();
      await p.locator("[data-crop-overlay]").waitFor();
    };

    // 右键图片 → 「裁剪图片」进裁剪模式：八个手柄 + 覆盖层
    await enterCrop();
    assert.equal(await p.locator("[data-crop-handle]").count(), 8, "八个裁剪手柄");
    assert.equal(await p.locator("[data-selection]").count(), 0, "裁剪模式下不画选择框");

    // 拖右下角手柄到图片中心：裁剪区变成左上四分之一
    const se = await p.locator('[data-crop-handle="se"]').boundingBox();
    await p.mouse.move(se.x + se.width / 2, se.y + se.height / 2);
    await p.mouse.down();
    await p.mouse.move(center.x, center.y, { steps: 8 });
    await p.mouse.up();
    const quarter = await waitImage(
      (item) =>
        item.crop &&
        near(item.crop.x, 0) &&
        near(item.crop.y, 0) &&
        near(item.crop.width, 0.5) &&
        near(item.crop.height, 0.5),
      "拖手柄后裁剪区是左上四分之一",
    );
    assert.ok(quarter.crop, "渲染项带着裁剪区");
    // 松手还没进撤销栈：整段裁剪模式是一步
    let s = await scene();
    assert.equal(s.history.undo[0].kind, "insert", "只有插入那一步");

    // Enter 应用：一步撤销，种类 crop、数量 1
    await p.keyboard.press("Enter");
    await p.waitForFunction(() => !document.querySelector("[data-crop-overlay]"));
    s = await (async () => {
      for (let i = 0; i < 40; i++) {
        const now = await scene();
        if (now.history.undo[0].kind === "crop") return now;
        await sleep(100);
      }
      assert.fail("Enter 之后历史里应当有一步 crop：" + JSON.stringify((await scene()).history.undo[0]));
    })();
    assert.equal(s.history.undo[0].count, 1);
    assert.ok(s.items.find((item) => item.kind === "image").crop, "裁剪留在文档里");
    // 应用之后画布只露裁剪区：原来右上角是绿的，裁成左上四分之一后整张图都是红的
    const sample = async (fx, fy) => {
      const box = await p.locator("[data-canvas=page]").boundingBox();
      const x = Math.round(box.x + ((inserted.x + inserted.width * fx) * box.width) / s.page.width);
      const y = Math.round(box.y + ((inserted.y + inserted.height * fy) * box.height) / s.page.height);
      const png = (await p.screenshot()).toString("base64");
      return p.evaluate(
        async ({ png, x, y }) => {
          const img = new Image();
          img.src = "data:image/png;base64," + png;
          await img.decode();
          const canvas = document.createElement("canvas");
          canvas.width = img.width;
          canvas.height = img.height;
          const ctx = canvas.getContext("2d");
          ctx.drawImage(img, 0, 0);
          return Array.from(ctx.getImageData(x, y, 1, 1).data.slice(0, 3));
        },
        { png, x, y },
      );
    };
    const reddish = (rgb) => rgb[0] > 180 && rgb[1] < 90 && rgb[2] < 90;
    let rgb = await sample(0.8, 0.2);
    for (let i = 0; i < 20 && !reddish(rgb); i++) {
      await sleep(100);
      rgb = await sample(0.8, 0.2);
    }
    assert.ok(reddish(rgb), "右上角也成了红色（只剩左上四分之一被拉伸铺满）：" + rgb);


    // 导出 SVG：嵌套 <svg viewBox> 只露裁剪区，里面是整张图
    const svg = (await call("export_svg", {})).toString();
    assert.ok(
      svg.includes('<svg x="0" y="0" width="150" height="150" viewBox="0 0 0.5 0.5" preserveAspectRatio="none">'),
      "SVG 里是裁剪窗口：" + svg.slice(svg.indexOf("<svg x="), svg.indexOf("<svg x=") + 200),
    );
    assert.ok(svg.includes('<image href="asset:' + inserted.href.replace("asset:", "")), "图片还是整张的引用");
    // 导出 PDF：内容流里有夹取（0 0 1 1 re W n）与 2 倍的裁剪窗口变换
    const pdfBytes = await call("export_pdf", {});
    let content = "";
    for (let at = 0; at + 7 < pdfBytes.length; at++) {
      if (pdfBytes.subarray(at, at + 7).toString() !== "stream\n") continue;
      const until = pdfBytes.indexOf("endstream", at + 7);
      for (const raw of [pdfBytes.subarray(at + 7, until), pdfBytes.subarray(at + 7, until - 1)]) {
        try {
          content += inflateSync(raw).toString("latin1");
          break;
        } catch {
          // 末字节可能正好是换行：两种都试
        }
      }
    }
    assert.ok(content.includes("0 0 1 1 re"), "PDF 里先把画布夹在元素框：" + content.slice(0, 400));
    // 裁剪区是拖出来的（≈0.5），窗口变换 ≈ 2 倍、平移 −0 左右
    assert.match(content, /1\.99\d+ 0 0 1\.99\d+ /, "PDF 里图片放大两倍（0.5 的裁剪窗口）");

    // 撤销一步回到整张图；重做又回来
    await call("undo", { zoom });
    const full = await waitImage((item) => !item.crop, "撤销后没有裁剪");
    assert.equal(full.crop ?? null, null);
    await call("redo", { zoom });
    await waitImage((item) => item.crop && near(item.crop.width, 0.5), "重做后裁剪回来");

    // 再进裁剪：拖 E 手柄（宽度往右拉到 0.75），Esc 整段还原
    await enterCrop();
    const before = await cropOf();
    const east = await p.locator('[data-crop-handle="e"]').boundingBox();
    const eTo = at(inserted.x + inserted.width * 0.75, inserted.y + inserted.height * 0.5);
    await p.mouse.move(east.x + east.width / 2, east.y + east.height / 2);
    await p.mouse.down();
    await p.mouse.move(eTo.x, eTo.y, { steps: 8 });
    await p.mouse.up();
    const wider = await waitImage(
      (item) => item.crop && item.crop.width > (before?.width ?? 0.5) + 0.1,
      "拖 E 手柄把右边界往外拉",
    );
    assert.ok(wider.crop.width <= 1 && wider.crop.x === 0, "右边界往右拉：" + JSON.stringify(wider.crop));
    await p.keyboard.press("Escape");
    await p.waitForFunction(() => !document.querySelector("[data-crop-overlay]"));
    for (let i = 0; i < 40; i++) {
      const now = await cropOf();
      if (now && near(now.width, 0.5)) break;
      await sleep(100);
    }
    const after = await cropOf();
    assert.ok(after && near(after.width, 0.5) && near(after.height, 0.5), "Esc 把裁剪还原回进裁剪前的样子：" + JSON.stringify(after));
    assert.equal((await scene()).history.undo[0].kind, "crop", "Esc 不入新历史");

    // 换图保留裁剪
    await call("image_replace", { id, data_url: dataUrl, zoom, name: "换.png" });
    const replaced = await waitImage((item) => item.crop && near(item.crop.width, 0.5), "换图后裁剪还在");
    assert.ok(replaced.crop, "替换图片不动裁剪");

    assert.deepEqual(errors, [], "没有页面错误");
    console.log("crop-image 通过：裁剪模式、手柄、Enter / Esc、画布像素、SVG / PDF 导出、撤销重做、换图保留");
  });
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
