import { inflateSync } from "node:zlib";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  for (const lang of ["zh", "zh-TW", "en"]) {
    const t = JSON.parse(readFileSync("src/i18n/locales/" + lang + ".json", "utf8"));
    await withBridge(":memory:", async (call, url) => {
      const run = (cmd, req = {}) => call(cmd, { zoom: 1, ...req });
      await useSvgFixture(call);
      const { doc } = await run("doc_new", { title: "Export" });
      const sizes = [
        [400, 300],
        [500, 400],
        [600, 500],
      ];
      for (const [index, [width, height]] of sizes.entries()) {
        if (index) await run("page", { action: { kind: "add" } });
        await run("page", { action: { kind: "resize", width, height } });
        await run("page", { action: { kind: "rename", index, name: "Test-" + index } });
      }
      await run("page", { action: { kind: "switch", index: 1 } });
      await run("page", { action: { kind: "background", color: "#663399" } });
      const shape = await run("element_insert", {
        shape: "rectangle",
        x: 170,
        y: 140,
        width: 90,
        height: 60,
        exact: true,
      });
      const id = shape.selection.ids[0];
      const p = await browser.newPage({
        locale: lang === "zh" ? "zh-CN" : lang,
        viewport: { width: lang === "zh" ? 1454 : 1100, height: 800 },
        acceptDownloads: true,
      });
      p.setDefaultTimeout(7500);
      await p.addInitScript(() => {
        let denied = true;
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            async write(items) {
              if (denied) {
                denied = false;
                throw new Error("denied");
              }
              const blob = await items[0].getType("image/png");
              const img = new Image();
              img.src = URL.createObjectURL(blob);
              await img.decode();
              window.copied = [img.width, img.height];
              URL.revokeObjectURL(img.src);
            },
          },
        });
      });
      const errors = [];
      p.on("pageerror", (error) => errors.push(error.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.id + '"]').click();
      await p.locator('[data-canvas=content] [data-element-id="' + id + '"]').click();
      const before = await run("scene_get");
      const dialog = p.getByRole("dialog", { name: t.export.imageTitle, exact: true });
      const radio = (name) => dialog.getByRole("radio", { name, exact: true });
      const open = async () => {
        await p.getByRole("button", { name: t.qat.export, exact: true }).click();
        await p.getByRole("menuitem", { name: t.qat.fileMenu.exportImage, exact: true }).click();
        await dialog.waitFor();
        // 对话框记住上次的格式 / 清晰度 / 透明背景：每条流程从默认（PNG、2×、不透明）开始
        if ((await radio("PNG").getAttribute("aria-checked")) !== "true") await radio("PNG").click();
        const two = radio(t.export.scale.replace("{{times}}", "2"));
        if ((await two.getAttribute("aria-checked")) !== "true") await two.click();
        const box = dialog.getByRole("checkbox", { name: t.export.transparent });
        if ((await box.getAttribute("aria-checked")) === "true") await box.click();
      };
      const save = dialog.getByRole("button", { name: t.export.confirm, exact: true });
      const preview = dialog.getByRole("img", { name: t.export.preview });
      async function download(n = 1) {
        const files = [];
        const collect = (f) => files.push(f);
        p.on("download", collect);
        await save.click();
        await dialog.waitFor({ state: "hidden" });
        for (let i = 0; i < 80 && files.length < n; i++)
          await new Promise((done) => setTimeout(done, 50));
        p.off("download", collect);
        assert.equal(files.length, n);
        const info = [];
        for (const file of files) {
          const data = readFileSync(await file.path());
          const name = file.suggestedFilename();
          const jpg = name.endsWith(".jpg");
          assert.equal(data.subarray(0, 3).toString("hex"), jpg ? "ffd8ff" : "89504e");
          const pixels = await p.evaluate(
            async (url) => {
              const image = new Image();
              image.src = url;
              await image.decode();
              const canvas = document.createElement("canvas");
              canvas.width = image.width;
              canvas.height = image.height;
              const ctx = canvas.getContext("2d");
              ctx.drawImage(image, 0, 0);
              return {
                width: image.width,
                height: image.height,
                left: Array.from(ctx.getImageData(1,350,1,1).data),
                right: Array.from(ctx.getImageData(image.width-2,350,1,1).data),
                rgba: Array.from(ctx.getImageData(0, 0, 1, 1).data),
              };
            },
            "data:image/" + (jpg ? "jpeg" : "png") + ";base64," + data.toString("base64"),
          );
          info.push({ name, ...pixels });
        }
        return info;
      }
      await open();
      await radio(t.export.custom).click();
      const custom=dialog.getByRole("spinbutton",{name:t.export.customScale});
      await custom.fill("0");
      assert(await save.isDisabled());
      await custom.fill("1.5");
      await dialog.getByText("750 × 600 px").waitFor();
      await dialog.getByRole("checkbox",{name:t.export.omitBackground}).check();
      const [plain]=await download();
      assert.deepEqual([plain.width,plain.height,plain.rgba],[750,600,[255,255,255,255]]);
      await open();
      await dialog.getByRole("checkbox",{name:t.export.crop}).check();
      await dialog.getByRole("checkbox",{name:t.export.grid}).check();
      const [trimmed]=await download();
      assert(trimmed.width>180 && trimmed.width<250 && trimmed.height>120 && trimmed.height<180);
      const context = (name) => p.getByRole("menuitem", { name, exact: true });
      const clickRight = (target) => target.click({ button: "right" });
      const activeTab = p.locator('[data-page-tab="1"]');
      await clickRight(p.locator('[data-page-tab="0"]'));
      await context(t.transfer.savePage).waitFor();
      assert.equal(await context(t.menu.exportCurrent).count(), 0);
      await p.keyboard.press("Escape");
      await clickRight(activeTab);
      await context(t.menu.exportCurrent).click();
      await dialog.getByText("1000 × 800 px").waitFor();
      assert.equal(await radio(t.export.scopeCurrent).getAttribute("aria-checked"), "true");
      await p.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
      await clickRight(p.locator('[data-canvas=content] [data-element-id="' + id + '"]'));
      await context(t.menu.exportSelection).click();
      await preview.waitFor();
      assert.equal(await radio(t.export.scopeSelection).getAttribute("aria-checked"), "true");
      await p.keyboard.press("Escape");
      await dialog.waitFor({state:"hidden"});
      await open();
      await dialog.getByText("1000 × 800 px").waitFor();
      await radio(t.export.scopeSelection).click();
      const transparent = dialog.getByRole("checkbox", { name: t.export.transparent });
      await transparent.click();
      await radio("JPG").click();
      assert(await transparent.isDisabled());
      assert.equal(await transparent.getAttribute("aria-checked"), "false");
      await radio("PNG").click();
      assert.equal(await transparent.getAttribute("aria-checked"), "true");
      await preview.waitFor();
      const copy = dialog.getByRole("button", { name: t.export.copy, exact: true });
      await copy.click();
      await dialog.getByRole("alert").waitFor();
      assert(await save.isEnabled());
      const [selected] = await download();
      await open();
      await radio(t.export.scopeSelection).click();
      await copy.click();
      await dialog.waitFor({ state: "hidden" });
      assert.deepEqual(await p.evaluate(() => window.copied), [selected.width, selected.height]);
      assert(
        selected.width > 180 &&
          selected.width < 250 &&
          selected.height > 120 &&
          selected.height < 180,
      );
      assert.equal(selected.rgba[3], 0);
      await open();
      await radio("JPG").click();
      await radio(t.export.scale.replace("{{times}}", "1")).click();
      const [current] = await download();
      assert.deepEqual([current.width, current.height], sizes[1]);
      assert(current.rgba.every((value, i) => Math.abs(value - [102, 51, 153, 255][i]) <= 3));
      await open();
      await radio(t.export.scopePages).click();
      const boxes = dialog.getByRole("group", { name: t.export.scopePages }).getByRole("checkbox");
      await boxes.nth(1).uncheck();
      assert(await save.isDisabled());
      await boxes.nth(2).check();
      await boxes.first().check();
      await dialog.getByText("800 × 600 px").waitFor();
      const picked = await download(2);
      assert.deepEqual(
        picked.map((f) => [f.name, f.width, f.height]),
        [
          ["Export-1.png", 800, 600],
          ["Export-3.png", 1200, 1000],
        ],
      );
      const archive = async (ext) => {
        const pending = p.waitForEvent("download");
        await save.click();
        const file = await pending;
        await dialog.waitFor({ state: "detached" });
        assert.equal(file.suggestedFilename(), "Export." + ext);
        const data = readFileSync(await file.path());
        if (process.env.EM_PRINT_SAMPLES) {
          await file.saveAs(process.env.EM_PRINT_SAMPLES + "/" + lang + "." + ext);
        }
        return data;
      };
      await open();
      await radio("TIFF").click();
      await radio(t.export.scopeAll).click();
      await transparent.click();
      await radio("EPS").click();
      assert.equal(await radio(t.export.scopeAll).count(), 0);
      assert.equal(await radio(t.export.scopeCurrent).getAttribute("aria-checked"), "true");
      assert(await transparent.isDisabled());
      await radio("TIFF").click();
      assert.equal(await transparent.getAttribute("aria-checked"), "true");
      assert.equal(await radio(t.export.scopeAll).getAttribute("aria-checked"), "true");
      const tif = await archive("tiff");
      assert.equal(tif.subarray(0, 4).toString("hex"), "49492a00");
      let offset = tif.readUInt32LE(4);
      for (const [w, h] of sizes) {
        const tags = new Map();
        const count = tif.readUInt16LE(offset);
        assert(offset > 0 && count < 32);
        offset += 2;
        for (let n = 0; n < count; n++, offset += 12)
          tags.set(tif.readUInt16LE(offset), tif.readUInt32LE(offset + 8));
        offset = tif.readUInt32LE(offset);
        assert.deepEqual([tags.get(256),tags.get(257),tags.get(259),tags.get(338)], [2*w,2*h,8,2]);
        assert.equal(tif.readUInt32LE(tags.get(282)) / tif.readUInt32LE(tags.get(282)+4), 144);
        const rgba = inflateSync(tif.subarray(tags.get(273), tags.get(273)+tags.get(279)));
        assert.equal(rgba.length,w*h*16);
        assert.equal(rgba[3],0);
        if (w===500) assert.equal(rgba[(160*2*w*2+200*2)*4+3],255);
      }
      assert.equal(offset,0);
      await open();
      await radio("PS").click();
      await radio(t.export.scopePages).click();
      await boxes.nth(2).check();
      assert(await transparent.isDisabled());
      const ps=(await archive("ps")).toString("ascii");
      assert(ps.startsWith("%!PS-Adobe-3.0\n"));
      assert(ps.includes("%%Pages: 2\n"));
      const pages=ps.split("%%Page: ").slice(1);
      assert.equal(pages.length,2);
      for(const [i,page] of pages.entries()) {
        const [w,h]=sizes[i+1];
        assert(page.includes("%%PageBoundingBox: 0 0 "+w+" "+h));
        assert(page.includes("showpage"));
        const rgb=inflateSync(Buffer.from(page.split(">> image\n")[1].split(">")[0].replaceAll("\n",""),"hex"));
        assert.equal(rgb.length,w*h*12);
        if(!i) assert.deepEqual([...rgb.subarray(0,3)],[102,51,153]);
      }
      await open();
      await radio("EPS").click();
      await radio(t.export.scopeSelection).click();
      const eps=(await archive("eps")).toString("ascii");
      assert(eps.startsWith("%!PS-Adobe-3.0 EPSF-3.0"));
      assert(eps.includes("/Width "+selected.width+" /Height "+selected.height+" "));
      assert(!eps.includes("showpage") && !eps.includes("setpagedevice"));
      await open();
      await radio(t.export.scopeAll).click();
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      // 故障只注入第一页。浏览器能成功画出缺少位图的外层 SVG，不能拿该结果保存。
      await p.route("**/ipc/export_svg", async (route) => {
        if (route.request().postDataJSON().req.page !== 0) return route.continue();
        const response = await route.fetch();
        const body = (await response.text()).replace("</svg>", '<image href="asset:missing" width="12" height="12"/></svg>');
        await route.fulfill({ response, body });
      });
      await open();
      await radio(t.export.scopeAll).click();
      await dialog.getByRole("status").filter({ hasText: "#1 · missing" }).waitFor();
      await save.click();
      const message = await dialog.getByRole("alert").innerText();
      assert(message.includes(t.export.error.asset) && message.includes("#1 · missing"), message);
      await radio(t.export.scopeCurrent).click();
      assert.equal((await download()).length, 1);
      const after = await run("scene_get");
      for (const key of ["history", "selection", "items", "page"])
        assert.deepEqual(after[key], before[key]);
      await run("page",{action:{kind:"set_auto_expand",enabled:false}});
      await run("element_insert",{shape:"rectangle",x:460,y:150,width:90,height:60,exact:true});
      await run("element_style_set",{fill:{kind:"solid",color:"#12a456"}});
      await open();
      await dialog.getByRole("checkbox",{name:t.export.paginate}).check();
      await dialog.getByText(t.export.sheetCount.replace("{{count}}","2")).waitFor();
      assert.equal(await copy.count(),0);
      const tiles=await download(2);
      assert.deepEqual(tiles.map(tile=>tile.name),["Export-2-1.png","Export-2-2.png"]);
      assert.deepEqual(tiles.map(tile=>[tile.width,tile.height]),[[1000,800],[1000,800]]);
      assert.deepEqual(tiles[0].right,[18,164,86,255]);
      assert.deepEqual(tiles[1].left,tiles[0].right);
      for(const bitmap of [true,false]){
        await p.getByRole("button",{name:t.qat.export,exact:true}).click();
        await p.getByRole("menuitem",{name:t.export.pdfOptions,exact:true}).click();
        const pdf=p.getByRole("dialog",{name:t.export.pdfOptions});
        await pdf.getByRole("radio",{name:t.export.scopeCurrent,exact:true}).click();
        if(bitmap)await pdf.getByRole("radio",{name:t.export.bitmap,exact:true}).click();
        await pdf.getByRole("checkbox",{name:t.export.paginate}).check();
        const [file]=await Promise.all([p.waitForEvent("download"),pdf.getByRole("button",{name:t.export.confirm,exact:true}).click()]);
        const path=await file.path();
        assert.equal(readFileSync(path).toString("latin1").match(/\/Type\/Page\//g)?.length,2);
        if(process.env.EM_PDF_CHECK){
          const info=execFileSync("pdfinfo",[path],{encoding:"utf8"});
          assert.match(info,/Pages:\s+2\b/);
          const pixels=execFileSync("pdftoppm",["-f","2","-l","2","-r","72","-singlefile",path]);
          assert(pixels.includes(Buffer.from([18,164,86])));
        }
        await pdf.waitFor({state:"detached"});
      }
      assert.deepEqual(errors, []);
      console.log(lang, "多页 TIFF、PS、选区 EPS、透明 PNG、当前页 JPG、不连续页文件名与尺寸、预览切换及取消通过");
      await p.close();
    });
  }
} finally {
  await browser.close();
}
