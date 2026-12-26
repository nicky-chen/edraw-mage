import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { launchSmokeBrowser } from "./browser.mjs";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { useSvgFixture, withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-files-"));
const db = join(dir, "test.db");
try {
  await withBridge(db, async (call, url) => {
    const browser = await launchSmokeBrowser();
    try {
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(5000);
      const b = (name) => p.getByRole("button", { name, exact: true }).first();
      await useSvgFixture(call);
      await p.goto(url);
      await b("订单处理流程").click();
      await p.locator("[data-canvas=page] g[data-element-id]").first().waitFor();
      const before = await call("scene_get", { zoom: 1 });
      const save = p.waitForEvent("download");
      await b("保存").click();
      const dl = await save;
      assert(dl.suggestedFilename().endsWith(".emage"));
      const data = readFileSync(await dl.path());
      assert.equal(data.toString("ascii", 0, 2), "PK");
      await b("文件").click();
      const menu = p.getByRole("menu", {name:"文件",exact:true});
      const row = name => menu.getByRole("menuitem", {name,exact:true});
      const bounds = await menu.boundingBox();
      assert.equal(bounds.width,172);
      assert.equal(bounds.height,487);
      const origin = await row("打开").boundingBox();
      await row("新建").hover();
      const branch = menu.getByRole("group",{name:"新建"});
      await branch.waitFor();
      assert((await branch.boundingBox()).x >= bounds.x + bounds.width - 1);
      assert.deepEqual(await row("打开").boundingBox(), origin);
      if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, "file-menu.png") });
      await row("新建").click();
      await p.waitForFunction(() => !!document.activeElement.closest("[data-cascade]"));
      await row("打开").hover();
      await branch.waitFor({state:"detached"});
      assert(await row("打开").evaluate(el=>el===document.activeElement));
      await row("新建").click();
      await p.waitForFunction(() => !!document.activeElement.closest("[data-cascade]"));
      await p.keyboard.press("Escape");
      assert(await row("新建").evaluate(el=>el===document.activeElement));
      const formats=row("导出为更多格式");
      await formats.hover();
      const end=await row("Visio").boundingBox();
      await p.mouse.move(end.x+16,end.y+end.height/2,{steps:16});
      assert(await row("Visio").isVisible(),"斜穿打印和分享时保留导出子菜单");
      await row("打开").hover();
      await row("Visio").waitFor({state:"hidden"});
      await formats.press("ArrowRight");
      await row("SVG/EMF").waitFor();
      await p.keyboard.press("ArrowLeft");
      await row("SVG/EMF").waitFor({state:"detached"});
      const chooser = p.waitForEvent("filechooser");
      await p.getByRole("menuitem", { name: "导入", exact: true }).click();
      await (
        await chooser
      ).setFiles({ name: "test.emage", mimeType: "application/octet-stream", buffer: data });
      await p.waitForFunction(
        (id) => !document.querySelector('[data-element-id="' + id + '"]'),
        before.items[0].id,
      );
      const copy = await call("scene_get", { zoom: 1 });
      assert.notEqual(copy.doc.id, before.doc.id);
      assert.equal(copy.items.length, before.items.length);
      const advanced = p.getByRole("tab", { name: "高级", exact: true });
      await advanced.click();
      await b("历史版本").click();
      const versions = p.getByRole("dialog", { name: "本地版本" });
      await versions.getByRole("textbox", { name: "名称" }).fill("改动前");
      await versions.getByRole("button", {name:"保存当前版本"}).click();
      await versions.getByTitle("打开为新副本").waitFor();
      await p.keyboard.press("Escape");
      await versions.waitFor({state:"detached"});
      await b("文件恢复").click();
      const recovery = p.getByRole("dialog", { name: "文件恢复" });
      const search = recovery.getByRole("searchbox");
      await search.fill("不存在的文档");
      await recovery.getByRole("status").filter({hasText:"不存在的文档"}).waitFor();
      await search.fill(copy.doc.title);
      const copies = recovery.getByTitle(copy.doc.title, { exact: true });
      await copies.last().waitFor();
      if (process.env.EM_SHOTS) await p.screenshot({ path: join(process.env.EM_SHOTS, "recover.png") });
      await copies.last().click();
      await recovery.waitFor({state:"detached"});
      const recovered = await call("scene_get", {zoom:1});
      assert.notEqual(recovered.doc.id, copy.doc.id);
      assert.match(recovered.doc.title, /^已恢复/);
      assert.equal(recovered.items.length, copy.items.length);
      assert.notEqual(recovered.items[0].id, copy.items[0].id);
      assert.equal(recovered.history.undo.length, 0);
      assert.equal((await call("project", {kind:"list",owner:copy.doc.id})).rows[0][1],"改动前");
      assert.equal((await call("project", {kind:"list",owner:recovered.doc.id})).rows.length,0);
      await b("更多保存选项").click();
      await p.getByRole("menuitem", { name: "另存为个人模板" }).click();
      await b("另存为个人模板").click();
      await p.getByRole("dialog").getByTitle("打开为新副本").first().waitFor();
    } finally {
      await browser.close();
    }
    const project = (req) => call("project", req);
    const scene = await call("doc_new", {});
    const id = scene.doc.id;
    const data_url =
      "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
    const asset = await call("asset_upload", { data_url });
    await call("page", {
      action: {
        kind: "set_background_image",
        image: { asset_id: asset.id, fit: "tile", width: 5, height: 6 },
      },
      zoom: 1,
    });
    await call("page", { action: { kind: "add" }, zoom: 1 });
    const shape=await call("element_insert",{shape:"rectangle",x:10,y:10,width:60,height:40,zoom:1});
    assert.equal(shape.items[0].shape_number,101);
    const order=s=>s.items.map(i=>i.shape_number);
    const duplicate=await call("clipboard",{action:"duplicate",zoom:1});
    assert.deepEqual(order(duplicate),[101,102]);
    assert.deepEqual(order(await call("arrange",{action:{kind:"reorder",order:"to_back"},zoom:1})),[102,101]);
    await call("undo",{zoom:1});
    assert.deepEqual(order(await call("undo",{zoom:1})),[101]);
    assert.deepEqual(order(await call("redo",{zoom:1})),[101,102]);
    const pictureUrl = "data:image/svg+xml;base64,"+Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="30" height="18"><circle cx="9" cy="9" r="8"/></svg>').toString("base64");
    const image=await call("asset_upload",{data_url:pictureUrl});
    const note={id:shape.selection.ids[0],note:"示意",zoom:1,note_content:{
      body:JSON.stringify(["示意",{tag:"img",children:[],image:0}]),pictures:[{asset_id:image.id}]
    }};
    await assert.rejects(call("element_note_set",{...note,note_content:{...note.note_content,pictures:[{asset_id:"missing"}]}}));
    await call("element_note_set",note);
    await project({ kind: "store", owner: id, name: "v1" });
    const saved = await project({ kind: "export", id });
    const imported = await project({ kind: "import", data: saved.data });
    assert.equal(imported.scene.pages.length, 2);
    assert.notEqual(imported.scene.doc.id, id);
    assert.deepEqual(order(imported.scene),[101,102]);
    const importedNote=imported.scene.items.find(item=>item.note==="示意").note_content;
    assert.equal(importedNote.body,note.note_content.body);
    assert.equal((await call("asset_get",{id:importedNote.pictures[0].asset_id})).data_url,pictureUrl);
    assert.equal(
      execFileSync("sqlite3", [db, "SELECT count(*) FROM assets"], { encoding: "utf8" }).trim(),
      "2",
    );
    const local = await project({kind:"recover", id, name:"重启恢复"});
    assert.equal(local.scene.pages.length, 2);
    assert.notEqual(local.scene.doc.id, id);
    const docs = await call("doc_list");
    await assert.rejects(project({kind:"recover", id:"missing", name:"失败"}));
    assert.equal((await call("scene_get",{zoom:1})).doc.id,local.scene.doc.id);
    await assert.rejects(project({ kind: "import", data: saved.data.slice(0, 88) }));
    assert.equal((await call("doc_list")).length, docs.length);
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", {zoom:1});
    assert.equal(restored.doc.title, "重启恢复");
    assert.equal(restored.pages.length, 2);
    assert.equal(execFileSync("sqlite3", [db, "SELECT count(*) FROM assets"], {encoding:"utf8"}).trim(), "2");
    assert.deepEqual(restored.items.map(i=>i.shape_number),[101,102]);
    const picture=restored.items.find(item=>item.note==="示意").note_content.pictures[0];
    assert.match((await call("asset_get",{id:picture.asset_id})).data_url,/^data:image\/svg\+xml/);
    const p = (req) => call("project", req);
    const { rows } = await p({ kind: "list", owner: null });
    assert.equal(rows.length, 1);
    const id = rows[0][0];
    await p({ kind: "rename", id, name: "renamed" });
    assert.equal((await p({ kind: "list", owner: null })).rows[0][1], "renamed");
    assert((await p({ kind: "restore", id })).scene.items.length > 0);
    await p({ kind: "delete", id });
    assert.equal((await p({ kind: "list", owner: null })).rows.length, 0);
  });
  const xmlDb = join(dir, "drawio.db");
  await withBridge(xmlDb, async (call, url) => {
    const browser = await launchSmokeBrowser();
    try {
      const p = await browser.newPage({locale:"zh-CN"});
      p.setDefaultTimeout(5000);
      await useSvgFixture(call);
      await p.goto(url);
      const chooser = p.waitForEvent("filechooser");
      await p.getByRole("button", {name:"导入", exact:true}).first().click();
      const fixture = "src-tauri/src/engine/drawio/fixtures/flow.drawio";
      await (await chooser).setFiles(fixture);
      await p.locator("[data-canvas=page] g[data-element-id]").first().waitFor();
      const scene = () => call("scene_get",{zoom:1});
      const first = await scene();
      assert.deepEqual(first.pages.map(a=>a.name),["订单","复核"]);
      assert.equal(first.items.length,3);
      assert.deepEqual(first.items[0].ends[0],{x:150,y:60});
      const downloadBook = async (format,ext,configure) => {
        await p.getByRole("button",{name:"文件",exact:true}).first().click();
        const menu=p.getByRole("menu",{name:"文件"});
        await menu.getByRole("menuitem",{name:"导出为更多格式"}).hover();
        const more=menu.getByRole("group",{name:"导出为更多格式"});
        await more.waitFor();
        assert.deepEqual(await more.getByRole("menuitem").allTextContents(),["Word","Excel","PPT","SVG/EMF","HTML","Visio","CAD (DXF)","GIF 动图"]);
        if (process.env.EM_SHOTS && ext==="docx") await p.screenshot({path:join(process.env.EM_SHOTS,"file-exports.png")});
        await more.getByRole("menuitem",{name:format,exact:true}).click();
        const dialog=p.getByRole("dialog",{name:"导出为 "+format});
        if (format==="SVG/EMF") {
          assert.equal(await dialog.getByRole("radio",{name:"SVG"}).getAttribute("aria-checked"),"true");
          if (ext==="emf") await dialog.getByRole("radio",{name:"EMF"}).click();
        }
        await configure?.(dialog);
        const pending=p.waitForEvent("download",{timeout:15000});
        await dialog.getByRole("button",{name:"导出",exact:true}).click();
        const download=await pending;
        await dialog.waitFor({state:"detached"});
        assert(download.suggestedFilename().endsWith("."+ext));
        const path=join(process.env.EM_SHOTS||dir,"pages."+ext);
        await download.saveAs(path);
        assert.equal((await scene()).page.id,first.page.id);
        assert.deepEqual((await scene()).history,first.history);
        return path;
      };
      const parts=(path)=>execFileSync("unzip",["-Z1",path],{encoding:"utf8"}).split("\n");
      const readPart=(path,file)=>execFileSync("unzip",["-p",path,file],{encoding:"utf8"});
      const word=await downloadBook("Word","docx");
      assert.equal(parts(word).filter(name=>/^word\/media\/page\d+\.png$/.test(name)).length,2);
      assert.equal(readPart(word,"word/document.xml").match(/<w:drawing>/g).length,2);
      const book=await downloadBook("Excel","xlsx");
      assert.equal(parts(book).filter(name=>/^xl\/worksheets\/sheet\d+\.xml$/.test(name)).length,2);
      assert.match(readPart(book,"xl/worksheets/sheet2.xml"),/记录/);
      const ppt=await downloadBook("PPT","pptx");
      assert.equal(parts(ppt).filter(name=>/^ppt\/slides\/slide\d+\.xml$/.test(name)).length,2);
      const drawing=readFileSync(await downloadBook("CAD (DXF)","dxf"),"utf8");
      assert(drawing.includes("LWPOLYLINE") && !drawing.includes("记录"));
      const visio=await downloadBook("Visio","vsdx");
      assert.equal(parts(visio).filter(name=>/^visio\/media\/page\d+\.png$/.test(name)).length,2);
      assert.match(readPart(visio,"visio/pages/pages.xml"),/订单.*复核/);
      assert.match(readPart(visio,"visio/pages/_rels/page2.xml.rels"),/media\/page2.png/);
      const svgFile=await downloadBook("SVG/EMF","svg");
      const svgBytes=readFileSync(svgFile);
      assert.match(svgBytes.toString(),/<svg [^>]*width="600pt" height="450pt" viewBox="0 0 600 450"/);
      const {width,height,width_pt,height_pt}=await call("asset_upload",{
        data_url:"data:image/svg+xml;base64,"+svgBytes.toString("base64"),
      });
      assert.deepEqual([width,height,width_pt,height_pt],[800,600,600,450]);
      const emf=readFileSync(await downloadBook("SVG/EMF","emf"));
      assert.equal(emf.readUInt32LE(40),0x464d4520);
      assert.equal(emf.readUInt32LE(48),emf.length);
      if (process.env.EM_OFFICE_PYTHON) {
        execFileSync(process.env.EM_OFFICE_PYTHON,
          ["scripts/smoke/read_office.py",process.env.EM_SHOTS||dir],{stdio:"inherit"});
      }
      const html=await downloadBook("HTML","html");
      const local=await browser.newPage();
      const requests=[];
      local.on("request",req=>{if(/^https?:/.test(req.url()))requests.push(req.url())});
      await local.goto(pathToFileURL(html).href);
      assert.deepEqual(await local.locator("nav a").allTextContents(),["订单","复核"]);
      await local.getByRole("link",{name:"复核"}).click();
      assert(local.url().endsWith("#page-2"));
      assert.deepEqual(await local.locator("img").evaluateAll(nodes=>nodes.map(i=>i.naturalWidth>0)),[true,true]);
      assert.deepEqual(requests,[]);
      const check=(dialog,name)=>dialog.getByRole("checkbox",{name,exact:true}).check();
      const radio=(dialog,name)=>dialog.getByRole("radio",{name,exact:true}).click();
      const secondOnly=async dialog=>{
        await radio(dialog,"指定页面");
        const boxes=dialog.getByRole("group",{name:"指定页面"}).getByRole("checkbox");
        await boxes.first().uncheck();
        assert(await dialog.getByRole("button",{name:"导出",exact:true}).isDisabled());
        await boxes.nth(1).check();
      };
      const secondWord=await downloadBook("Word","docx",secondOnly);
      assert.equal(readPart(secondWord,"word/document.xml").match(/<w:drawing>/g).length,1);
      const oneSheet=await downloadBook("Excel","xlsx",secondOnly);
      assert.match(readPart(oneSheet,"xl/worksheets/sheet1.xml"),/记录/);
      assert(!parts(oneSheet).includes("xl/worksheets/sheet2.xml"));
      const standard=await downloadBook("PPT","pptx",async dialog=>{
        await secondOnly(dialog);
        await radio(dialog,"4∶3");
        await radio(dialog,"75%");
        await check(dialog,"移除背景色和背景图");
      });
      assert.match(readPart(standard,"ppt/presentation.xml"),/<p:sldSz cx="10972800" cy="8229600"/);
      assert.match(readPart(standard,"ppt/slides/slide1.xml"),/cx="8229600" cy="6172200"/);
      assert(!parts(standard).includes("ppt/slides/slide2.xml"));
      const only=await downloadBook("SVG/EMF","svg",secondOnly);
      assert.match(readFileSync(only,"utf8"),/记录/);
      const stripped=await downloadBook("HTML","html",async dialog=>{
        await secondOnly(dialog);
        for (const name of ["显示文档标题","显示页面导航","导出网格线","裁去页边空白"])
          await dialog.getByRole("checkbox",{name,exact:true}).click();
      });
      await local.goto(pathToFileURL(stripped).href+"?single");
      assert.equal(await local.locator("nav,strong").count(),0);
      assert.deepEqual(await local.locator("figcaption").allTextContents(),["复核"]);
      const grid=decodeURIComponent(await local.locator("img").getAttribute("src"));
      assert.match(grid,/paper-grid/);
      assert.match(grid,/记录/);
      assert.deepEqual(requests,[]);
      const pdfOptions=async()=>{
        await p.getByRole("button",{name:"导出",exact:true}).first().click();
        await p.getByRole("menuitem",{name:"PDF 导出设置",exact:true}).click();
        return p.getByRole("dialog",{name:"PDF 导出设置"});
      };
      for(const bitmap of [true,false]){
        const dialog=await pdfOptions();
        await secondOnly(dialog);
        if(bitmap)await radio(dialog,"图片 PDF");
        for(const name of ["导出网格线","裁去页边空白","移除背景色和背景图"])await check(dialog,name);
        const [file]=await Promise.all([p.waitForEvent("download"),dialog.getByRole("button",{name:"导出",exact:true}).click()]);
        const path=await file.path();
        const pdf=readFileSync(path).toString("latin1");
        assert.equal(pdf.match(/\/Type\/Page\//g).length,1);
        assert.equal(pdf.includes("/Subtype/Image"),bitmap);
        if(process.env.EM_PDF_CHECK){
          const info=execFileSync("pdfinfo",[path],{encoding:"utf8"});
          assert.match(info,/Pages:\s+1\b/);
          const pixels=execFileSync("pdftoppm",["-scale-to","240","-singlefile","-gray",path]);
          assert(pixels.subarray(64).some(v=>v<100));
          console.log(bitmap?"图片":"矢量",info.match(/Page size:.*/)?.[0]);
        }
      }
      const split=await pdfOptions();
      await check(split,"每页单独保存为 PDF");
      const files=[];
      const collect=file=>files.push(file);
      p.on("download",collect);
      await split.getByRole("button",{name:"导出",exact:true}).click();
      await split.waitFor({state:"detached"});
      for(let i=0;i<50 && files.length<2;i++)await new Promise(r=>setTimeout(r,50));
      p.off("download",collect);
      assert.deepEqual(files.map(f=>f.suggestedFilename().slice(-6)),["-1.pdf","-2.pdf"]);
      for(const f of files)assert.equal(readFileSync(await f.path()).toString("latin1").match(/\/Type\/Page\//g).length,1);
      const switcher=(await pdfOptions()).getByRole("combobox",{name:"导出类型"});
      await switcher.selectOption("image");
      await p.getByRole("dialog",{name:"导出为图片"}).getByRole("combobox",{name:"导出类型"}).selectOption("dxf");
      assert.equal(await p.getByRole("dialog").count(),1);
      await p.getByRole("dialog",{name:"导出为 CAD (DXF)"}).getByRole("button",{name:"取消"}).click();
      assert.deepEqual((await scene()).history,first.history);
      console.log("指定第二页、比例和缩放、离线网页去导航、PDF 分文件、格式切换通过");
      await local.close();
      await p.getByRole("button",{name:"导出",exact:true}).first().click();
      await p.getByRole("menuitem",{name:"HTML",exact:true}).click();
      await p.getByRole("dialog").getByRole("button",{name:"取消"}).click();
      console.log("Word、Excel、PPT、Visio、SVG/EMF、离线网页下载、导航及取消通过");
      const project = req => call("project",req);
      const broken = readFileSync(fixture,"utf8").replace(/复核">[^<]+/,'复核">bad!');
      await assert.rejects(project({kind:"import",data:Buffer.from(broken).toString("base64")}));
      assert.equal((await call("doc_list")).length,1);
      assert.equal((await scene()).doc.id,first.doc.id);
      const next = await call("page",{action:{kind:"switch",index:1},zoom:1});
      assert.equal(next.items[1].raw_text,"记录");
      await call("element_insert",{shape:"rectangle",x:300,y:200,width:60,height:40,zoom:1});
      assert.equal((await scene()).items.length,4);
      assert.equal((await call("undo",{zoom:1})).items.length,3);
      const saved = await project({kind:"export",id:first.doc.id});
      const copy = await project({kind:"import",data:saved.data});
      assert.notEqual(copy.scene.doc.id,first.doc.id);
      assert.equal(copy.scene.pages.length,2);
    } finally {
      await browser.close();
    }
  });
  await withBridge(xmlDb, async call => {
    const scene = await call("doc_restore",{zoom:1});
    assert.equal(scene.pages[1].name,"复核");
    const first = await call("page",{action:{kind:"switch",index:0},zoom:1});
    assert.deepEqual(first.items[0].ends[0],{x:150,y:60});
  });
  console.log("draw.io 双页导入、编辑、撤销、错误回滚、工程另存和重启通过");
  console.log("历史版本、自动保存恢复、工程下载、重新导入、多页、背景去重、损坏文件和模板跨重启通过");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
