import { pickWorksheet } from "./workbook.mjs";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-insert-"));
const db = join(dir, "sheet.db");
try {
  await withBridge(db, async (call, url) => {
    const browser = await launchSmokeBrowser();
    try {
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(4000);
      p.on("pageerror", (e) => {
        throw e;
      });
      const control = (role, name) => p.getByRole(role, { name, exact: true });
      const click = (role, name) => control(role, name).click();
      const press = (name) => click("button", name);
      // macOS WebKit 的 Home / End 滚动页面，行首尾移动使用 Command + 方向键。
      const macWebKit = process.platform === "darwin" && browser.browserType().name() === "webkit";
      const scene = () => call("scene_get", { zoom: 1 });
      // 隔离导入与复制，避免拆掉正在操作的页面或改动原会话撤销栈。
      const checkCopy = async (source, select) => {
        const before = await scene();
        const archive = await call("project", {kind:"export",id:before.doc.id});
        await withBridge(":memory:", async (read) => {
          const { scene: imported } = await read("project", {kind:"import",data:archive.data});
          const index = imported.doc.active_page;
          const item = imported.items.find(select);
          assert(item);
          const page = await read("page", {action:{kind:"duplicate",index},zoom:1});
          const copy = page.items.find(select);
          assert(copy);
          assert.notEqual(copy.id,item.id);
          for (const key of ["x","y","width","height","rotation","stencil","path","detail_path"]) {
            assert.deepEqual(copy[key],item[key],key);
          }
          if (source.attachments) {
            assert.deepEqual(copy.attachments, item.attachments);
            for (const [n, from] of source.attachments.entries()) {
              const to = copy.attachments[n];
              assert.deepEqual(to,{...from,asset_id:to.asset_id});
              assert.notEqual(from.asset_id,to.asset_id);
              const oldFile = await call("asset_get",{id:from.asset_id});
              const newFile = await read("asset_get",{id:to.asset_id});
              assert.equal(newFile.data_url,oldFile.data_url);
            }
          }
          if (source.href) {
            const original = await call("asset_get",{id:source.href.slice(6)});
            const cloned = await read("asset_get",{id:copy.href.slice(6)});
            assert.equal(original.data_url,cloned.data_url);
          }
          assert.deepEqual((await read("undo",{zoom:1})).items,imported.items);
        });
        assert.deepEqual((await scene()).history,before.history);
      };
      const snap = async (name) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
      };
      await useSvgFixture(call);
      await p.goto(url);
      await press("新建");

      await p.locator('[data-canvas="page"]').first().waitFor();
      {
        const find=control("searchbox","搜索功能、素材和帮助…");
        await find.click();
        await p.keyboard.type("vector");
        assert.equal(await find.inputValue(),"vector");
        assert(await find.evaluate(el=>el===document.activeElement));
        await p.keyboard.press("Enter");
        await control("dialog","添加矢量文本").waitFor();
        await p.keyboard.press("Escape");
        await find.fill("视图");
        const list=control("listbox","搜索功能、素材和帮助…");
        await list.waitFor();
        await p.keyboard.press("ArrowUp");
        const last=list.getByRole("option").last();
        assert.equal(await find.getAttribute("aria-activedescendant"),await last.getAttribute("id"));
        assert(await last.evaluate(el=>{
          const r=el.getBoundingClientRect(), b=el.parentElement.getBoundingClientRect();
          return r.top>=b.top&&r.bottom<=b.bottom;
        }));
        await p.keyboard.press("Escape");
        await list.waitFor({state:"hidden"});
        assert.equal(await find.inputValue(),"");
        assert(await find.evaluate(el=>el===document.activeElement), "清空查询后仍可直接连续输入");
        await p.keyboard.type("vsdx");
        await p.keyboard.press("Enter");
        await control("dialog","导出为 Visio").waitFor();
        await p.keyboard.press("Escape");
        await find.fill("视图");
        await p.keyboard.press("Escape");
        await list.waitFor({state:"hidden"});
        await p.keyboard.press("ArrowDown");
        await list.waitFor();
        assert.equal(await find.getAttribute("aria-activedescendant"),await list.getByRole("option").first().getAttribute("id"));
        await p.keyboard.press("Escape");
        await list.waitFor({state:"hidden"});
        assert(await p.locator("[data-canvas-viewport]").evaluate(el=>el===document.activeElement));
        console.log("顶栏命令搜索连续输入、跨语言执行、滚动、Esc 和导出通过");
      }
      await click("tab", "插入");
      await snap("insert1454");
      {
        await press("表格");
        const table = control("menu", "表格");
        const cell = (label) => table.getByRole("button", { name: label, exact: true });
        const focused = (el) => el === document.activeElement;
        await cell("8 × 2").hover();
        await p.keyboard.press("ArrowDown");
        assert(await cell("插入表格选项…").evaluate(focused));
        await p.keyboard.press("ArrowUp");
        assert(await cell("8 × 2").evaluate(focused));
        await cell("2 × 2").hover();
        await p.keyboard.press("ArrowRight");
        await p.keyboard.press("ArrowDown");
        assert(await cell("3 × 3").evaluate(focused));
        await snap("table-keys");
        const insertion = p.waitForResponse(r => r.url().endsWith("/table_insert"));
        await p.keyboard.press("Enter");
        await insertion;
        assert.equal((await scene()).items.length, 9);
        const undo = p.waitForResponse(r => r.url().endsWith("/undo"));
        await press("撤销");
        await undo;
        assert.equal((await scene()).items.length, 0);
        await press("形状");
        const shapes = control("menu", "形状").getByRole("group", {name: "基本形状"}).getByRole("button");
        await shapes.nth(1).hover();
        await p.keyboard.press("ArrowDown");
        assert(await shapes.nth(7).evaluate(focused));
        await p.keyboard.press("ArrowLeft");
        assert(await shapes.nth(6).evaluate(focused));
        await p.keyboard.press("ArrowLeft");
        assert(await shapes.nth(6).evaluate(focused));
        await p.keyboard.press("Escape");
        assert.equal((await scene()).items.length, 0);
        console.log("表格鼠标与键盘共同选择、选项返回、九格插入与撤销、形状按列导航通过");
      }
      {
        const openHelp=async(name)=>{
          await press("帮助");
          const menu=control("menu","帮助");
          await menu.getByRole("menuitem",{name,exact:true}).click();
          const sheet=control("dialog",name);
          await sheet.waitFor();
          const backdrop=await sheet.locator("..").boundingBox();
          assert.deepEqual(backdrop,{x:0,y:0,...p.viewportSize()},"帮助遮罩应覆盖整个窗口");
          return sheet;
        };
        const help=async()=>{
          const sheet=await openHelp("键盘快捷键");
          const rect=await sheet.boundingBox();
          assert.deepEqual([rect.width,rect.height],[648,820]);
          await snap("keys110");
          await sheet.getByRole("button",{name:"自定义快捷键"}).click();
          return control("dialog","自定义快捷键");
        };
        const keys=await help();
        const button=name=>keys.getByRole("button",{name,exact:true});
        await button("地图").click();
        assert(await button("地图").evaluate(el=>document.activeElement===el));
        assert.equal(await button("地图").getAttribute("aria-pressed"),"true");
        await p.keyboard.press("Control+s");
        await keys.getByText("快捷键已被占用").waitFor();
        await p.keyboard.press("Control+Alt+m");
        const search=keys.getByRole("searchbox");
        await search.fill("PDF");
        await button("导出为PDF").click();
        await p.keyboard.press("Control+Alt+p");
        await search.fill("xxx-no-command");
        await keys.getByRole("status").waitFor();
        await search.fill("");
        assert(await button("地图").locator("kbd").count());
        await snap("custom110");
        await button("保存").click();
        const view=control("dialog","键盘快捷键");
        await view.waitFor();
        await p.keyboard.press("Escape");
        await view.waitFor({state:"hidden"});
        assert.deepEqual((await call("app_settings_get")).key_bindings,[["map","mod+alt+m"],["file.export.pdf","mod+alt+p"]]);
        const [pdf]=await Promise.all([p.waitForEvent("download"),p.keyboard.press("Control+Alt+p")]);
        assert.equal(readFileSync(await pdf.path()).subarray(0,5).toString(),"%PDF-");
        await p.keyboard.press("Control+Alt+m");
        await control("dialog","插入地图").waitFor();
        await p.keyboard.press("Escape");
        await help();
        await button("恢复默认").click();
        await control("dialog","恢复默认快捷键").getByRole("button",{name:"恢复默认",exact:true}).click();
        assert.equal(await button("地图").locator("kbd").count(),0);
        assert.deepEqual((await call("app_settings_get")).key_bindings,[["map","mod+alt+m"],["file.export.pdf","mod+alt+p"]]);
        await button("返回").click();
        await control("dialog","保存快捷键改动？").getByRole("button",{name:"保存",exact:true}).click();
        await view.waitFor();
        await p.keyboard.press("Escape");
        assert.equal((await call("app_settings_get")).key_bindings,undefined);
        // 为每一行分配独立键位，覆盖旧版超过 128 项时保存清空的边界。
        await help();
        const rows=keys.locator("fieldset button[aria-pressed]");
        const combos=["Alt","Alt+Shift","Control+Alt","Control+Alt+Shift"]
          .flatMap(mod=>[..."abcdefghijklmnopqrstuvwxyz0123456789"].map(k=>mod+"+"+k))
          .filter(k=>k!=="Control+Alt+v");
        const n=await rows.count();
        assert.equal(n,139);
        for(let i=0;i<n;i++) await rows.nth(i).press(combos[i]);
        assert.equal(await rows.filter({has:p.locator("kbd")}).count(),n);
        const capture=()=>rows.evaluateAll(nodes=>nodes.map(node=>({
          label:node.getAttribute("aria-label"),
          keys:Array.from(node.querySelectorAll("kbd"),el=>el.textContent),
        })));
        const assigned=await capture();
        await button("保存").click();
        await view.waitFor();
        const recorded=(await call("app_settings_get")).key_bindings;
        for(const i of [0,1]) assert.equal(new Set(recorded.map(pair=>pair[i])).size,n);
        await p.keyboard.press("Escape");
        await help();
        assert.deepEqual(await capture(),assigned);
        await button("恢复默认").click();
        await control("dialog","恢复默认快捷键").getByRole("button",{name:"恢复默认",exact:true}).click();
        await button("保存").click();
        await view.waitFor();
        await p.keyboard.press("Escape");
        assert.equal((await call("app_settings_get")).key_bindings,undefined);
        if(process.env.EM_SHORTCUT_RESULTS) {
          const results=assigned.map(({label},i)=>({id:recorded[i][0],label}));
          writeFileSync(process.env.EM_SHORTCUT_RESULTS,JSON.stringify(results,null,2));
        }
        const originalSize=p.viewportSize();
        const collapse=p.locator("[data-ribbon-collapse]");
        await collapse.click();
        await p.setViewportSize({width:960,height:540});
        const news=await openHelp("新功能");
        await p.keyboard.press("Escape");
        await news.waitFor({state:"hidden"});
        const compact=await openHelp("键盘快捷键");
        assert.equal((await compact.boundingBox()).height,540);
        assert(await compact.locator("fieldset").evaluate(el=>el.clientHeight>0 && el.scrollHeight>el.clientHeight));
        await p.keyboard.press("Escape");
        await compact.waitFor({state:"hidden"});
        assert.equal(await collapse.getAttribute("aria-expanded"),"false");
        await p.setViewportSize(originalSize);
        await collapse.click();
        console.log("帮助下拉、键盘窗口、冲突拦截、自定义按键执行与清除通过");
      }
      {
        const dialog=control("dialog","评论");
        const act=name=>dialog.getByRole("button",{name,exact:true}).click();
        const before=(await scene()).history;
        await press("评论");
        await dialog.getByText("暂无评论").waitFor();
        const draft=dialog.getByRole("textbox",{name:"添加评论"});
        await draft.fill("只保存在本机");
        await draft.press("Control+Enter");
        await act("回复");
        await dialog.getByRole("textbox",{name:"回复"}).fill("已核实");
        await dialog.locator("article").getByRole("button",{name:"发送"}).click();
        await dialog.getByText("已核实").waitFor();
        await dialog.getByRole("button",{name:"编辑"}).last().click();
        await dialog.getByRole("textbox",{name:"编辑"}).fill("本地回复");
        await act("保存");
        await dialog.getByText("本地回复").waitFor();
        await act("解决");
        await act("未解决");
        await dialog.getByText("暂无评论").waitFor();
        await act("已解决");
        await snap("comments109");
        await act("关闭");
        await press("评论");
        await act("重新打开");
        await act("回复");
        await dialog.getByRole("textbox",{name:"回复"}).press("Escape");
        await dialog.getByRole("button",{name:"删除",exact:true}).first().click();
        await act("确认删除");
        await dialog.getByText("暂无评论").waitFor();
        await act("关闭");
        assert.deepEqual((await scene()).history,before);
        console.log("评论、回复、更新、解决、筛选、关闭重开与整条删除均不影响绘图历史");
      }
      {
        const dialog=control("dialog","竖排文本");
        const btn=name=>dialog.getByRole("button",{name,exact:true});
        await press("竖排文本");
        const field=dialog.getByRole("textbox",{name:"竖排编辑区"});
        await field.waitFor();
        const mode=()=>field.evaluate(el=>getComputedStyle(el).writingMode);
        assert.equal(await mode(),"vertical-rl");
        await field.click();
        await p.keyboard.insertText("你好");
        await p.keyboard.press("Enter");
        await p.keyboard.insertText("画布");
        assert.equal(await field.textContent(),"你好\n画布");
        await btn("从左到右").click();
        assert.equal(await mode(),"vertical-lr");
        await btn("撤销").click();
        assert.equal(await mode(),"vertical-rl");
        await btn("重做").click();
        await field.press("Shift+ArrowUp");
        await btn("加粗").click();
        await btn("字号").click();
        await dialog.getByRole("option",{name:"24",exact:true}).click();
        assert.deepEqual(await field.locator("span").evaluateAll(nodes =>
          nodes.map(node => [node.textContent, node.style.fontSize])),
          [["你好\n画","12pt"],["布","24pt"]]);
        await btn("间距").click();
        const spacing=control("menu","间距");
        assert.equal((await spacing.boundingBox()).width,248);
        const gap=spacing.getByRole("spinbutton",{name:"字间距"});
        await gap.fill("8");
        await gap.press("Enter");
        await snap("vertical127");
        await p.keyboard.press("Escape");
        await spacing.waitFor({state:"hidden"});
        const edge=p.locator('[data-vertical-edge="bottom-right"]');
        const point=await edge.boundingBox();
        await p.mouse.move(point.x+7,point.y+7);
        await p.mouse.down();await p.mouse.move(point.x+27,point.y+37);await p.mouse.up();
        const render=p.waitForRequest(r=>r.url().endsWith("/vertical_text_render"));
        await btn("插入到画布").click();
        const spec=(await render).postDataJSON().req;
        assert.deepEqual([spec.width,spec.height,spec.rtl],[620,330,false]);
        assert.deepEqual(spec.runs.map(r=>[r.text,r.bold,r.size,r.tracking]),[["你好\n画",false,12,2],["布",true,24,8]]);
        await dialog.waitFor({state:"hidden"});
        const before=(await scene()).items[0];
        const image=p.locator('[data-canvas=page] g[data-element-id] image').first();
        await image.waitFor();
        const pos=await image.boundingBox();
        await p.mouse.dblclick(pos.x+pos.width/2,pos.y+pos.height/2);
        await field.waitFor();
        assert.equal(await field.textContent(),"你好\n画布");
        assert.equal(await mode(),"vertical-lr");
        await btn("从右到左").click();
        await btn("更新竖排文本").click();
        await dialog.waitFor({state:"hidden"});
        const updated=(await scene()).items[0];
        assert.notEqual(updated.href,before.href);
        for(const k of ["id","x","y","width","height"])assert.equal(updated[k],before[k]);
        for(let i=0;i<2;i++){
          const done=p.waitForResponse(r=>r.url().endsWith("/undo"));
          await press("撤销");
          await done;
          if(!i)assert.equal((await scene()).items[0].href,before.href);
        }
        assert.equal((await scene()).items.length,0);
        console.log("竖排编辑器列序、局部格式、间距、拖动、双击回编与撤销通过");
      }
      {
        const editor = p.locator("[data-canvas-viewport] [contenteditable=true]");
        await press("竖排文本更多选项");
        await click("menuitem","在画布上绘制竖排文本");
        await p.mouse.click(660,400);
        await editor.waitFor();
        assert.equal(await editor.evaluate(el=>getComputedStyle(el).writingMode),"vertical-rl");
        await p.keyboard.insertText("文字ABC");
        const committed=p.waitForResponse(r=>r.url().endsWith("/text_commit"));
        await p.keyboard.press("Escape");
        await committed;
        const item=(await scene()).items[0];
        assert.equal(item.text_style.writing_mode,"vertical_rl");
        assert.equal(item.raw_text,"文字ABC");
        assert.equal(item.text.length,5);
        assert(item.text[0].y<item.text[1].y && item.height===160);
        await snap("vertical108");
        const changed=p.waitForResponse(r=>r.url().endsWith("/text_style_set"));
        await press("竖排文本更多选项");
        await click("menuitem","切换横排与竖排");
        await changed;
        assert.equal((await scene()).items[0].text_style.writing_mode,undefined);
        for(let i=0;i<3;i++){
          const done=p.waitForResponse(r=>r.url().endsWith("/undo"));
          await press("撤销");
          await done;
          if(!i)assert.equal((await scene()).items[0].text_style.writing_mode,"vertical_rl");
        }
        assert.equal((await scene()).items.length,0);
        console.log("竖排工具、原生编辑、方向切换和撤销通过");
      }
      {
        const vector=control("dialog","添加矢量文本");
        const text=control("textbox","添加文本");
        const btn=name=>vector.getByRole("button",{name,exact:true});
        await press("矢量文本");
        const bounds=await vector.boundingBox();
        assert.deepEqual([bounds.width,bounds.height],[480,388]);
        const edit=await text.boundingBox();
        assert.deepEqual([edit.width,edit.height],[432,192]);
        assert.equal(await btn("字体").textContent(),"Arial");
        assert.equal(await control("textbox","自定义字号").inputValue(),"36");
        await text.fill("Ab 图示");
        await text.press(macWebKit ? "Meta+ArrowRight" : "End");
        await text.press("Shift+ArrowLeft");
        await btn("加粗").click();
        await btn("下划线").click();
        await btn("上标").click();
        await btn("字号").click();
        await vector.getByRole("option",{name:"24",exact:true}).click();
        await btn("上标").and(p.locator('[aria-pressed="true"]')).waitFor();
        await snap("vector104");
        await text.press(macWebKit ? "Meta+ArrowLeft" : "Home");
        assert(await text.evaluate(el => {
          const s = window.getSelection();
          return s.isCollapsed && el.contains(s.anchorNode) && s.anchorOffset === 0;
        }));
        await vector.getByRole("textbox",{name:"自定义字号"}).and(p.locator('[value="36"]')).waitFor();
        const request=p.waitForRequest(req=>req.url().endsWith("/vector_text_render"));
        await btn("确定").click();
        const runs=(await request).postDataJSON().req;
        assert.equal(runs.map(r=>r.text).join(""),"Ab 图示");
        assert.equal(runs[0].bold,false);
        const last=runs.at(-1);
        assert.equal(last.text,"示");
        assert(last.bold && last.underline && last.script==="superscript" && last.size===24,JSON.stringify(runs));
        await vector.waitFor({state:"detached"});
        await p.locator("[data-canvas=page] image").first().waitFor();
        const current=await scene();
        assert.equal(current.items.length,1);
        assert.equal(current.history.undo.length,1);
        const asset=await call("asset_get",{id:current.items[0].href.slice(6)});
        const body=Buffer.from(asset.data_url.split(",")[1],"base64").toString();
        assert.match(body,/<path /);
        assert.match(body,/<rect /);
        assert.doesNotMatch(body,/<text|Arial|图示/);
        await press("撤销");
        await p.locator("[data-canvas=page] image").waitFor({state:"hidden"});
        await press("矢量文本");
        await btn("字体").click();
        await vector.getByRole("listbox").waitFor();
        await p.keyboard.press("Escape");
        assert(await vector.isVisible());
        await text.fill("x".repeat(2049));
        await btn("确定").click();
        await vector.getByRole("alert").waitFor();
        await btn("取消").click();
        assert.equal((await scene()).items.length,0);
        console.log("矢量文本字体、混合格式、局部字号、路径和一步撤销通过");
      }
      {
        const formula = control("dialog", "公式编辑器");
        const source = control("textbox", "公式输入");
        const preview = control("img", "公式预览");
        const loaded = () =>
          p.evaluate(() =>
            performance.getEntriesByType("resource").some((r) => r.name.includes("renderFormula-")),
          );
        assert.equal(await loaded(), false);
        await press("公式");
        const box = await formula.boundingBox();
        assert.deepEqual([box.width, box.height], [928, 717]);
        const btn = (name) => formula.getByRole("button", { name, exact: true });
        assert(await btn("插入到画布").isDisabled());
        await btn("求根公式").locator("img").waitFor();
        assert(await loaded());
        await btn("求根公式").click();
        await preview.waitFor();
        await p.waitForFunction(() => document.querySelector('[alt="公式预览"]')?.naturalWidth > 0);
        const initial = await source.inputValue();
        assert.match(initial, /\\sqrt/);
        await snap("formula88");
        await formula.getByRole("searchbox").fill("极限");
        await btn("求根公式").waitFor({ state: "hidden" });
        await btn("重要极限").click();
        await preview.waitFor();
        const limit = await source.inputValue();
        assert.match(limit, /\\lim/);
        await btn("结构").click();
        await source.press(macWebKit ? "Meta+ArrowRight" : "End");
        await btn("a/b").click();
        assert((await source.inputValue()).endsWith("\\frac{a}{b}"));
        await btn("撤销").click();
        assert.equal(await source.inputValue(), limit);
        assert.equal(await source.evaluate(el=>el.selectionStart),limit.length);
        await source.press("Control+Shift+z");
        assert.equal(await source.inputValue(),limit+"\\frac{a}{b}");
        await source.press("Control+z");
        assert.equal(await source.inputValue(),limit);
        await btn("撤销").click();
        assert.equal(await source.inputValue(),initial);
        await btn("重做").click();
        assert.equal(await source.inputValue(),limit);
        await btn("清空输入").click();
        assert.equal(await source.inputValue(),"");
        assert(await btn("重做").isDisabled());
        await btn("撤销").click();
        assert.equal(await source.inputValue(),limit);
        const file = p.waitForEvent("download");
        await btn("另存为").click();
        const saved = await file;
        assert.equal(saved.suggestedFilename(), "formula.tex");
        assert.equal(readFileSync(await saved.path(), "utf8"), limit);
        await source.fill("\\frac{");
        await formula.getByRole("alert").waitFor();
        assert(await btn("插入到画布").isDisabled());
        const dialog = p.waitForEvent("filechooser");
        await btn("打开").click();
        await (
          await dialog
        ).setFiles({
          name: "source.mml",
          mimeType: "text/plain",
          buffer: Buffer.from('<math mathcolor="#126498"><msqrt><mi>x</mi></msqrt></math>'),
        });
        await preview.waitFor();
        assert.equal(await btn("MathML").getAttribute("aria-pressed"), "true");
        const mathSvg=Buffer.from((await preview.getAttribute("src")).split(",")[1],"base64").toString();
        assert.match(mathSvg,/color="#126498"/);
        const originalMath=await source.inputValue();
        await btn("自定义矩阵").click();
        const matrix=control("menu","自定义矩阵");
        assert.equal((await matrix.boundingBox()).width,250);
        const rows=matrix.getByRole("spinbutton",{name:"行",exact:true});
        assert.equal(await rows.inputValue(),"2");
        await rows.fill("11");
        assert.equal(await rows.inputValue(),"10");
        await rows.fill("3");
        await snap("matrix128");
        await matrix.getByRole("button",{name:"确定"}).click();
        assert.equal((await source.inputValue()).match(/<mtd>/g)?.length,6);
        await preview.waitFor();
        await btn("LaTeX").click();
        assert.equal(await source.inputValue(), "\\frac{");
        await btn("撤销").click();
        assert.equal(await source.inputValue(),limit);
        await btn("MathML").click();
        await btn("撤销").click();
        assert.equal(await source.inputValue(),originalMath);
        await btn("重做").click();
        assert.equal((await source.inputValue()).match(/<mtd>/g)?.length,6);
        await btn("LaTeX").click();
        await btn("重做").click();
        assert.equal(await source.inputValue(), "\\frac{");
        await btn("重要极限").click();
        await btn("字号").click();
        await formula.getByRole("option",{name:"36",exact:true}).click();
        await preview.waitFor();
        for (const [format,ext,signature] of [["PNG","png","89504e47"],["JPG","jpg","ffd8ff"],["SVG","svg","3c737667"],["MathML","mml","3c6d617468"],["LaTeX","tex","5c6c696d"]]){
          await btn("导出公式").click();
          const dl=p.waitForEvent("download",{timeout:5000});
          await control("menu","导出公式").getByRole("menuitem",{name:format,exact:true}).click();
          const file=await dl;
          assert.equal(file.suggestedFilename(),"formula."+ext);
          const data=readFileSync(await file.path());
          assert(data.toString("hex").startsWith(signature));
          if(ext==="png"||ext==="jpg"||ext==="svg"){
            assert(await p.evaluate(async src=>{const img=new Image();img.src=src;await img.decode();return img.naturalWidth>0},"data:"+(ext==="svg"?"image/svg+xml":ext==="jpg"?"image/jpeg":"image/png")+";base64,"+data.toString("base64")));
          }
        }
        await preview.waitFor();
        await btn("插入到画布").click();
        await formula.waitFor({ state: "detached" });
        await p.locator("[data-canvas=page] image").first().waitFor();
        const placed = await scene();
        assert.equal(placed.items.length, 1);
        assert.equal(placed.history.undo.length, 1);
        const svg = await call("asset_get", { id: placed.items[0].href.slice(6) });
        assert.match(Buffer.from(svg.data_url.split(",")[1], "base64").toString(), /<path/);
        await checkCopy(placed.items[0], i=>i.kind==="image");
        const formulaBox=await p.locator("[data-canvas=page] image").first().boundingBox();
        await p.mouse.dblclick(formulaBox.x+formulaBox.width/2,formulaBox.y+formulaBox.height/2);
        await source.waitFor();
        assert.equal(await source.inputValue(),limit);
        assert.equal(await formula.getByRole("textbox",{name:"自定义字号"}).inputValue(),"36");
        await source.fill("x^3");
        await btn("更新公式").click();
        await formula.waitFor({state:"hidden"});
        const updated=(await scene()).items[0];
        assert.equal(updated.id,placed.items[0].id);
        assert.notEqual(updated.href,placed.items[0].href);
        const back=p.waitForResponse(r=>r.url().endsWith("/undo"));
        await press("撤销");
        await back;
        assert.equal((await scene()).items[0].href,placed.items[0].href);
        await press("撤销");
        await p.locator("[data-canvas=page] image").first().waitFor({ state: "hidden" });
        await press("公式");
        await source.fill("x^2");
        await p.keyboard.press("Escape");
        assert.equal((await scene()).items.length, 0);
        console.log("公式按需排版、矩阵、五种导出、带色 MathML、错误拦截、双击更新和撤销通过");
      }
      const fieldText = p.locator("[data-canvas=page] [data-decoration=title] text");
      const sub = async (name) => {
        await control("menuitem", name).hover();
        const group = control("group", name);
        await group.waitFor();
        return group.getByRole("menuitemradio");
      };
      await press("页码");
      const checkPreview = async(name,count) => {
        const trigger = control("menuitem",name);
        await trigger.focus();
        await p.keyboard.press("ArrowRight");
        const group = control("group",name);
        await group.waitFor();
        const rows = group.getByRole("menuitemradio");
        assert.equal(await rows.count(),count);
        assert(await rows.evaluateAll(nodes=>nodes.every(row=>row.getAttribute("aria-disabled")==="true" && row.getAttribute("aria-checked")==="false")));
        await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve(true)))));
        assert(await trigger.evaluate(node=>node===document.activeElement));
        await p.keyboard.press("Escape");
        await group.waitFor({state:"hidden"});
        assert(await trigger.isVisible());
      };
      await checkPreview("页码位置",3);
      assert(await control("menuitem", "删除页码").isDisabled());
      const nums = await sub("页码样式");
      assert.deepEqual(await nums.allTextContents(), ["无", "1", "1/1", "页 1", "~1~"]);
      await snap("number82");
      await nums.nth(2).click();
      await fieldText.filter({ hasText: "1/1" }).waitFor();
      await press("空白页");
      await fieldText.filter({ hasText: "2/2" }).waitFor();
      await press("页码");
      const aligns = await sub("页码位置");
      assert.equal(await aligns.count(), 3);
      await aligns.last().click();
      await press("日期");
      await checkPreview("样式",18);
      await checkPreview("位置",6);
      const types = await sub("类型");
      assert.equal(await types.count(), 4);
      await types.nth(1).click();
      await fieldText.nth(1).waitFor();
      await press("日期");
      const formats = await sub("样式");
      assert.equal(await formats.count(), 18);
      assert(
        await formats
          .last()
          .evaluate((el) => el.getBoundingClientRect().bottom <= window.innerHeight - 8),
      );
      assert(
        await formats
          .last()
          .evaluate(
            (el) =>
              el.closest("[data-cascade]").scrollHeight ===
              el.closest("[data-cascade]").clientHeight,
          ),
      );
      const dateEnd=await formats.last().boundingBox();
      const dateRow=await control("menuitem","样式").boundingBox();
      const dx=dateEnd.x<dateRow.x ? dateEnd.width-20 : 20;
      await p.mouse.move(dateEnd.x+dx,dateEnd.y+dateEnd.height/2,{steps:20});
      assert(await formats.last().isVisible(),"斜穿位置行时保留日期样式子菜单");
      await snap("date82");
      await formats.nth(14).click();
      await fieldText.filter({ hasText: "星期" }).waitFor();
      await press("日期");
      const positions = await sub("位置");
      assert.equal(await positions.count(), 6);
      await positions.last().click();
      await press("日期");
      await control("menuitem", "位置").focus();
      await p.keyboard.press("ArrowRight");
      await control("menuitemradio", "右下").and(p.locator(":focus")).waitFor();
      await p.keyboard.press("Escape");
      await control("group", "位置").waitFor({ state: "hidden" });
      await control("menu", "日期").waitFor();
      await p.keyboard.press("Escape");
      await control("menu", "日期").waitFor({ state: "hidden" });
      const pages = await call("pages_render");
      assert.equal(pages[0].decorations[0].lines[0].content, "1/2");
      const [num, date] = pages[1].decorations[0].lines;
      assert(date.y < num.y && Math.abs(num.x + num.width - date.x - date.width) < 0.01);
      assert((await call("export_svg", { page: 0 })).toString().includes("1/2"));
      await snap("fields82");
      await press("日期");
      await click("menuitem", "删除日期");
      await fieldText.nth(1).waitFor({ state: "hidden" });
      await press("页码");
      await click("menuitem", "删除页码");
      await fieldText.first().waitFor({ state: "hidden" });
      await press("撤销");
      await fieldText.filter({ hasText: "2/2" }).waitFor();
      await press("撤销");
      await fieldText.filter({ hasText: "星期" }).waitFor();
      const title = (await scene()).doc.title;
      await p.reload();
      await click("tab", title);
      await fieldText.filter({ hasText: "星期" }).waitFor();
      await click("tab", "插入");
      assert.equal((await scene()).page.fields.position, "bottom_right");
      console.log("动态页码、18 项日期格式、位置避让、层级键盘、重启回读、预览及导出通过");
      await press("空白页更多选项");
      await click("menuitem", "空白页");
      await fieldText.filter({ hasText: "3/3" }).waitFor();
      await p.reload();
      await click("tab", title);
      await fieldText.filter({ hasText: "3/3" }).waitFor();
      await click("tab", "插入");
      const beforeInsert = (await scene()).history.undo.length;
      const undo = async () => {
        await press("撤销");
        await p
          .getByRole("button", { name: "重做", exact: true })
          .and(p.locator(":enabled"))
          .waitFor();
      };
      await press("空白页更多选项");
      await snap("page81");
      assert.equal((await scene()).pages.length, 3);
      assert(await control("menuitem", "复制本页").isEnabled());
      await press("空白页");
      await control("menu", "空白页").waitFor({ state: "hidden" });
      await fieldText.filter({ hasText: "4/4" }).waitFor();
      await undo();
      {
        await press("二维码");
        const dialog = control("dialog","插入二维码");
        const image = control("img","二维码预览");
        const choose = (name,value) => dialog.getByRole("combobox",{name}).selectOption(value);
        const field = (name) => dialog.getByRole("textbox",{name,exact:true});
        const shot = async (name) => {
          await image.waitFor();
          if(process.env.EM_SHOTS) await image.screenshot({path:join(process.env.EM_SHOTS,name+".png")});
        };
        await field("内容").fill("图".repeat(300));
        await shot("qr-long");
        await choose("内容类型","url");
        await field("网页链接").fill("file:///a");
        await dialog.getByRole("alert").waitFor();
        assert(await dialog.getByRole("button",{name:"插入",exact:true}).isDisabled());
        await field("网页链接").fill("https://example.org/demo");
        await choose("容错","Q");
        await choose("旋转","90");
        await dialog.locator('input[type=color]').first().fill("#182e56");
        await field("边界").fill("6");
        await field("边界").press("Tab");
        await shot("qr-blue");
        const upload=async()=>{
          const picking=p.waitForEvent("filechooser");
          await press("上传 Logo");
          await (await picking).setFiles({name:"logo.png",mimeType:"image/png",buffer:await control("button","上传 Logo").screenshot()});
          await control("button","移除 Logo").waitFor();
        };
        await upload();
        assert.equal(await dialog.getByRole("combobox",{name:"容错"}).inputValue(),"H");
        await shot("qr-logo");
        await press("移除 Logo");
        assert.equal(await dialog.getByRole("combobox",{name:"容错"}).inputValue(),"Q");
        await image.waitFor();
        await upload();
        await image.waitFor();
        await snap("qr118");
        const src=await image.getAttribute("src");
        const svg=Buffer.from(src.split(",")[1],"base64").toString();
        assert.match(svg,/rotate\(90 /);
        assert.match(svg,/#182e56/);
        assert.match(svg,/<image href="data:image\/png/);
        await dialog.getByRole("button",{name:"插入",exact:true}).click();
        await p.locator("[data-canvas=page] image").first().waitFor();
        const current=await scene();
        assert.equal(current.items.length,1);
        const asset=await call("asset_get",{id:current.items[0].href.slice(6)});
        assert.equal(asset.data_url,src);
        await checkCopy(current.items[0], i=>i.kind==="image");
        await undo();
        console.log("二维码、长文本、链接、容错、旋转、颜色、Logo、落库及撤销通过");
      }
      await press("图片更多选项");
      await click("menuitem", "图片库");
      await p.locator("[data-pane=image]").waitFor();
      await press("图表更多选项");
      await snap("charts81");
      await click("menuitem", "Apache ECharts图表");
      const chartDialog=control("dialog","Apache ECharts图表");
      const gallery=chartDialog.getByRole("searchbox",{name:"搜索图表"});
      const dataField=chartDialog.getByRole("textbox",{name:"图表数据"});
      const chartButton=name=>chartDialog.getByRole("button",{name,exact:true});
      await gallery.waitFor();
      await p.waitForFunction(()=>document.querySelectorAll('[role=dialog] img').length===22,null,{timeout:8000});
      await snap("gallery125");
      await gallery.fill("环形图");
      await gallery.press("Enter");
      await control("img", "图表预览").waitFor();
      await dataField.fill("-2 5");
      assert(await chartButton("插入到画布").isDisabled());
      await dataField.fill("5 10 20");
      await chartButton("转化为折线图").click();
      await dataField.fill("5 10 20\n10 15 30");
      await chartDialog.getByRole("textbox",{name:"类别名称"}).fill("一季度,二季度,三季度");
      await chartDialog.getByRole("textbox",{name:"系列名称"}).fill("线上,线下");
      const seriesPreview=chartDialog.getByRole("button",{name:/^线上 · 一季度 5/});
      await seriesPreview.focus();
      await chartDialog.getByText("一季度 5 · 二季度 10 · 三季度 20",{exact:true}).waitFor();
      const normalChart=await control("img","图表预览").getAttribute("src");
      await p.waitForFunction((url)=>document.querySelector('[role=dialog] img')?.getAttribute("src")!==url,normalChart);
      await dataField.focus();
      assert.equal(await control("img","图表预览").getAttribute("src"),normalChart);
      const sheetInput=chartDialog.locator('input[type="file"]');
      const fileHistory=(await scene()).history;
      await sheetInput.setInputFiles({name:"empty.csv",mimeType:"text/csv",buffer:Buffer.from("类别,线上\nA,\nB,20")});
      await chartDialog.getByRole("alert").waitFor();
      assert.equal(await dataField.inputValue(),"5 10 20\n10 15 30");
      const seriesNames=chartDialog.getByRole("textbox",{name:"系列名称"});
      const categoryNames=chartDialog.getByRole("textbox",{name:"类别名称"});
      const seriesText='"线上,直营","线下""门店"""';
      const categoryText='"一，季度",二季度,三季度';
      await seriesNames.fill(seriesText);
      await categoryNames.fill(categoryText);
      await dataField.fill("5.00 10 2e1\n10 15 30");
      const grid=control("dialog","数据表");
      const gridCell=(r,c)=>grid.getByRole("textbox",{name:"第 "+r+" 行第 "+c+" 列",exact:true});
      const editGrid=()=>chartButton("数据表").click();
      const pasteRows=async text=>gridCell(2,2).evaluate((el,text)=>{
        const e=new Event("paste",{bubbles:true,cancelable:true});
        Object.defineProperty(e,"clipboardData",{value:{getData:()=>text}});
        el.dispatchEvent(e);
      },text);
      await editGrid();
      assert.equal(await gridCell(1,2).inputValue(),"线上,直营");
      assert.equal(await gridCell(1,3).inputValue(),'线下"门店"');
      await grid.getByRole("button",{name:"添加系列"}).click();
      await grid.getByRole("button",{name:"添加类别"}).click();
      await gridCell(5,4).fill("35");
      await p.keyboard.press("Escape");
      await grid.waitFor({state:"hidden"});
      assert.equal(await dataField.inputValue(),"5.00 10 2e1\n10 15 30");
      await editGrid();
      await pasteRows(Array(9).fill("1").join("\t"));
      await grid.getByRole("alert").waitFor();
      assert.equal(await gridCell(2,2).inputValue(),"5.00");
      await pasteRows("12\t15\n13\t18");
      assert.equal(await gridCell(3,3).inputValue(),"18");
      await gridCell(2,2).fill("");
      assert(await grid.getByRole("button",{name:"应用"}).isDisabled());
      await gridCell(2,2).fill("5.00");
      await grid.getByRole("button",{name:"应用"}).click();
      assert.equal(await dataField.inputValue(),"5.00 13 2e1\n15 18 30");
      await dataField.fill("5.00 10 2e1\n10 15 30");
      const chartType=chartDialog.getByRole("combobox",{name:"图表类型",exact:true});
      for(const variant of ["stackedHorizontal","stepArea","outlineRadar","percentBar","percentHorizontal","percentLine","percentRadar"]){
        await chartType.selectOption(variant);
        await control("img","图表预览").waitFor();
        if (variant.startsWith("percent")) await chartDialog.getByRole("button",{name:/^线上,直营 · 一，季度 33.33%/}).waitFor();
      }
      await chartType.selectOption("gauge");
      assert(await chartButton("插入到画布").isDisabled());
      await seriesNames.fill("进度");
      await dataField.fill("0 30 90");
      await control("img","图表预览").waitFor();
      await chartType.selectOption("percentBar");
      await dataField.fill("5.00 10 2e1\n10 15 30");
      await seriesNames.fill(seriesText);
      for(const format of ["CSV","XLSX"]){
        const download=p.waitForEvent("download");
        await chartButton("导出 "+format).click();
        const path=join(dir,"series."+format.toLowerCase());
        await (await download).saveAs(path);
        await dataField.fill("1 2 3\n2 3 4");
        await sheetInput.setInputFiles(path);
        await chartDialog.getByText("已载入 series."+format.toLowerCase(),{exact:false}).waitFor();
        assert.equal(await dataField.inputValue(),"5.00 10 2e1\n10 15 30");
        assert.equal(await chartDialog.getByRole("textbox",{name:"系列名称"}).inputValue(),seriesText);
        assert.equal(await chartDialog.getByRole("textbox",{name:"类别名称"}).inputValue(),categoryText);
      }
      await dataField.fill("1 2 3\n2 3 4");
      await pickWorksheet(chartDialog,sheetInput,join(dir,"series.xlsx"));
      await chartDialog.getByText("已载入 multi.xlsx · 明细",{exact:false}).waitFor();
      assert.equal(await dataField.inputValue(),"5.00 10 2e1\n10 15 30");
      const chartPreview = control("img","图表预览");
      await chartPreview.waitFor();
      const dataUrl=await chartPreview.getAttribute("src");
      const metadata=Buffer.from(dataUrl.split(",")[1],"base64").toString().match(/<metadata id="local-chart-v1">([^<]+)<\/metadata>/);
      assert(metadata);
      const loaded=JSON.parse(Buffer.from(metadata[1],"base64").toString());
      assert.equal(loaded.kind,"percentBar");
      assert.equal(loaded.names,seriesText);
      assert.equal(loaded.categories,categoryText);
      await chartType.selectOption("line");
      assert.equal(loaded.data,"5.00 10 2e1\n10 15 30");
      await snap("chart-files");
      assert.deepEqual((await scene()).history,fileHistory);
      await chartButton("转化为堆叠").click();
      await chartButton("标签设置").click();
      const placement=chartDialog.getByRole("combobox",{name:"标签位置"});
      await placement.selectOption("top");
      await chartButton("图例设置").click();
      await placement.waitFor({state:"hidden"});
      const legend=chartDialog.getByRole("combobox",{name:"图例位置"});
      await legend.selectOption("middleRight");
      await p.keyboard.press("Escape");
      await legend.waitFor({state:"hidden"});
      await chartDialog.waitFor();
      await control("img","图表预览").waitFor();
      await snap("chart125");
      await chartButton("插入到画布").click();
      await chartDialog.waitFor({state:"hidden"});
      await control("button", "撤销").and(p.locator(":enabled")).waitFor();
      const originalChart=(await scene()).items[0];
      assert.equal(originalChart.kind, "image");
      const art=p.locator('[data-canvas=page] g[data-element-id] image').first();
      await art.waitFor();
      const pos=await art.boundingBox();
      await p.mouse.dblclick(pos.x+pos.width/2,pos.y+pos.height/2);
      await dataField.waitFor();
      assert.equal(await dataField.inputValue(),"5.00 10 2e1\n10 15 30");
      assert.equal(await seriesNames.inputValue(),seriesText);
      assert.equal(await categoryNames.inputValue(),categoryText);
      assert.equal(await chartButton("转化为堆叠").getAttribute("aria-pressed"),"true");
      await chartButton("转化为柱状图").click();
      await chartButton("图例设置").click();
      assert.equal(await legend.inputValue(),"middleRight");
      await chartButton("重置图形").click();
      assert.equal(await chartDialog.getByRole("combobox").inputValue(),"line");
      await chartButton("转化为柱状图").click();
      await chartButton("更新图表").click();
      await chartDialog.waitFor({state:"hidden"});
      const updatedChart=(await scene()).items[0];
      assert.notEqual(updatedChart.href,originalChart.href);
      for(const k of ["id","x","y","width","height"])assert.equal(updatedChart[k],originalChart[k]);
      const editUndo=p.waitForResponse(r=>r.url().endsWith("/undo"));
      await press("撤销");assert((await editUndo).ok());
      assert.equal((await scene()).items[0].href,originalChart.href);
      await undo();
      console.log("图表图库搜索、两组数据、标签、图例、堆叠、双击编辑、重置和撤销通过");
      await press("图表更多选项");
      await click("menuitem", "图示图表");
      await press("年度预算占比饼图");
      await control("button", "撤销").and(p.locator(":enabled")).waitFor();
      assert((await scene()).items.length > 0);
      await undo();
      {
        await press("地图");
        const maps = control("dialog", "插入地图");
        const choose = name => maps.getByRole("button",{ name, exact:true }).click();
        const choices = maps.getByRole("option");
        await maps.waitFor();
        const size = await maps.boundingBox();
        assert.deepEqual([size.width,size.height],[750,652]);
        assert.equal(await choices.count(),8);
        await snap("map107");
        await choose("国家");
        assert.equal(await choices.count(),239);
        await choose("中国省份");
        assert.equal(await choices.count(),34);
        await choose("中国城市");
        assert.equal(await choices.count(),427);
        const input=maps.getByRole("searchbox");
        const suggestions=maps.getByRole("listbox",{name:"搜索地图"});
        await input.fill("Hang");
        await suggestions.waitFor();
        await snap("map-suggest113");
        await input.press("Enter");
        assert(await maps.getByText("未找到匹配的地图").isVisible());
        assert.equal((await scene()).items.length,0);
        await choose("世界");
        await input.fill("Hangzhou");
        await input.press("Enter");
        assert.equal(await maps.getByRole("button",{name:"中国城市"}).getAttribute("aria-pressed"),"true");
        const cityOption=maps.getByRole("option",{name:"杭州",exact:true});
        assert.equal(await cityOption.getAttribute("aria-selected"),"true");
        assert.equal((await scene()).items.length,0);
        await snap("map-locate113");
        await input.fill("杭州");
        await input.press("Escape");
        assert(await maps.isVisible());
        assert(!await suggestions.isVisible());
        await input.press("ArrowDown");
        await input.press("Enter");
        await cityOption.dblclick();
        await maps.waitFor({state:"hidden"});
        const city=(await scene()).items[0];
        assert.match(city.stencil,/natural_earth\/city_/);
        assert(city.path.length>100 && city.detail_path.length>10);
        await checkCopy(city, i=>i.stencil===city.stencil);
        await snap("city107");
        await undo();
        await press("地图");
        await input.fill("NoSuchMap");
        assert(await maps.getByRole("button",{name:"插入",exact:true}).isDisabled());
        await choose("首页");
        await choose("插入");
        await maps.waitFor({state:"hidden"});
        assert.equal((await scene()).items[0].stencil,"natural_earth/world");
        await snap("world107");
        await undo();
        console.log("地图四类、跨语言定位、城市标记、世界地图和一步撤销通过");
      }
      const dialog = control("dialog", "插入时间线");
      const options = dialog.getByRole("radio");
      await press("时间线");
      await options.first().waitFor();
      assert.equal(await options.count(), 11);
      assert(await options.first().isChecked());
      assert(await dialog.getByRole("checkbox").isChecked());
      const rect = await dialog.boundingBox();
      assert.deepEqual([rect.width, rect.height], [560, 480]);
      const card = await options.first().locator("..").boundingBox();
      assert.deepEqual([card.width, card.height], [248, 140]);
      await snap("timeline81");
      await options.last().click();
      await snap("timelineV81");
      await p.keyboard.press("Escape");
      await dialog.waitFor({ state: "hidden" });
      assert.equal((await scene()).items.length, 0);
      await press("时间线");
      await options.first().waitFor();
      await dialog.getByRole("checkbox").uncheck();
      await options.nth(1).dblclick();
      await dialog.waitFor({ state: "hidden" });
      await control("button", "撤销").and(p.locator(":enabled")).waitFor();
      await p.locator("[data-pane=chart]").waitFor();
      assert.equal((await scene()).history.undo.length, beforeInsert + 1);
      await undo();
      await press("时间线");
      await options.first().waitFor();
      await p.keyboard.press("Enter");
      const pane = p.locator("[data-pane=template]");
      await pane.getByRole("button", { name: "箭头时间线", exact: true }).waitFor();
      assert.equal(await pane.locator('button[draggable="true"]').count(), 11);
      assert.equal(await pane.locator("button[data-star]").count(), 11);
      const placed = await scene();
      assert(placed.items.length > 10);
      await snap("timelinePlaced81");
      const link = control("dialog", "超链接");
      await press("超链接更多选项");
      assert(await control("menuitem", "鼠标点击事件映射").isDisabled());
      await click("menuitem", "超链接");
      await link.waitFor();
      await snap("link83");
      const bounds = await link.boundingBox();
      assert.deepEqual([bounds.width, bounds.height], [512, 480]);
      await control("textbox", "链接地址").fill("https://example.com");
      await control("textbox", "描述").fill("外部参考");
      await press("添加链接");
      await press("当前文档");
      const targets = link.getByRole("combobox", { name: "形状" });
      const targetRows = (await targets.getByRole("option").allTextContents()).slice(1);
      const numbers = placed.items.map((item) => item.shape_number);
      assert.equal(new Set(numbers).size, placed.items.length);
      assert.deepEqual(
        targetRows.map((row) => Number(/^形状ID (\d+)/.exec(row)?.[1])),
        numbers,
      );
      await link.getByRole("combobox", { name: "页码" }).selectOption({ index: 1 });
      await link.getByRole("combobox", { name: "缩放" }).selectOption("150");
      await control("textbox", "描述").fill("返回第一页");
      await snap("linkPage83");
      await press("确定");
      await link.waitFor({ state: "hidden" });
      const focusId = placed.selection.ids.at(-1);
      const linkedItem = async () => (await scene()).items.find((i) => i.id === focusId);
      assert.equal((await linkedItem()).links.length, 2);
      await press("超链接更多选项");
      await click("menuitem", "鼠标点击事件映射");
      await click("radio", "返回第一页");
      await press("确定");
      await control("dialog", "鼠标点击事件映射").waitFor({ state: "hidden" });
      assert.match((await linkedItem()).link, /^#draw\?page=/);
      await press("撤销");
      await control("button", "重做").and(p.locator(":enabled")).waitFor();
      assert.equal((await linkedItem()).link, "https://example.com");
      await press("撤销");
      await p.locator("[data-canvas=page] [data-badge=link]").first().waitFor({ state: "hidden" });
      {
        await press("附件");
        const dialog = control("dialog", "插入附件");
        const button = (name) => dialog.getByRole("button",{ name,exact:true }).click();
        assert.equal((await dialog.boundingBox()).height,426);
        const upload=dialog.locator("input[type=file]");
        await upload.setInputFiles({ name:"plan.txt",mimeType:"text/plain",buffer:Buffer.from("附件内容") });
        await dialog.locator("#attachment-name").fill("说明");
        await button("添加附件");
        await upload.setInputFiles({ name:"binary.bin",mimeType:"application/octet-stream",buffer:Buffer.from([0,9,255]) });
        await snap("attachment106");
        await button("确定");
        const clip=p.locator("[data-canvas=page] [data-badge=attachment]").first();
        await clip.waitFor();
        assert.deepEqual((await linkedItem()).attachments.map(f=>f.name),["说明","binary.bin"]);
        await checkCopy(await linkedItem(), i=>i.attachments?.length===2);
        await clip.click();
        await button("打开文件");
        await control("dialog","plan.txt").getByText("附件内容").waitFor();
        await p.keyboard.press("Escape");
        await button("删除附件");
        await button("取消");
        assert.equal((await linkedItem()).attachments.length,2);
        await press("撤销");
        await clip.waitFor({state:"hidden"});
        assert.equal((await linkedItem()).attachments,undefined);
        console.log("附件列表、角标、回读、取消和整批撤销通过");
      }
      await press("注释更多选项");
      const display = await sub("注释显示设置");
      assert.deepEqual(await display.allTextContents(), [
        "显示注释图标",
        "展开注释内容",
        "隐藏注释图标",
      ]);
      await snap("noteMenu84");
      await click("menuitem", "插入注释");
      const note = control("dialog", "插入注释");
      const editor = control("textbox", "注释内容");
      const size = await note.boundingBox();
      assert.deepEqual([size.width, size.height], [732, 450]);
      await editor.fill("评审内容");
      await editor.selectText();
      const inNote = (name) => note.getByRole("button", { name, exact: true }).click();
      await inNote("加粗");
      await inNote("字号");
      await note.getByRole("option", { name: "18", exact: true }).click();
      await inNote("文本高光颜色");
      await inNote("文本对齐");
      await click("menuitem", "居中");
      await p.keyboard.press("ArrowRight");
      await inNote("插入日期更多选项");
      await note.getByRole("menu", { name: "插入日期" }).waitFor();
      await p.keyboard.press("Escape");
      await inNote("插入日期");
      const picker = p.waitForEvent("filechooser");
      await inNote("注释图片");
      await (
        await picker
      ).setFiles({
        name: "sample.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="24"><rect width="40" height="24" fill="#2a6aff"/></svg>',
        ),
      });
      await editor.locator("img").waitFor();
      await snap("note84");
      await inNote("确定");
      await note.waitFor({ state: "hidden" });
      const richNote = await linkedItem();
      assert.match(richNote.note, /评审内容\d{4}-\d{2}-\d{2}/);
      assert.equal(richNote.note_content.pictures.length, 1);
      assert.match(richNote.note_content.body, /background/);
      const marker = p.locator("[data-canvas=page] [data-badge=note]").first();
      const expanded = p.locator("[data-canvas=page] [data-note-card]").first();
      for (const [index, label] of ["展开注释内容", "隐藏注释图标", "显示注释图标"].entries()) {
        await press("注释更多选项");
        await sub("注释显示设置");
        await click("menuitemradio", label);
        await marker.waitFor({ state: index === 2 ? "visible" : "hidden" });
        await expanded.waitFor({ state: index === 0 ? "visible" : "hidden" });
        if (index === 0) await expanded.locator("img").waitFor();
      }
      await press("注释");
      await editor.locator("b").first().waitFor();
      await p.waitForFunction(
        () => document.querySelector(".note-editor img")?.naturalWidth === 40,
      );
      assert.equal(
        await editor
          .locator("b")
          .first()
          .evaluate((n) => getComputedStyle(n.firstElementChild ?? n).fontSize),
        "24px",
      );
      assert.equal(
        await editor
          .locator("b")
          .first()
          .evaluate((n) => getComputedStyle(n).textAlign),
        "center",
      );
      await editor.fill("取消修改");
      await press("取消");
      assert.equal((await linkedItem()).note, richNote.note);
      await press("注释");
      await press("删除注释");
      await marker.waitFor({ state: "hidden" });
      await press("撤销");
      await marker.waitFor();
      assert.deepEqual((await linkedItem()).note_content, richNote.note_content);
      await press("撤销");
      await marker.waitFor({ state: "hidden" });
      console.log("注释格式、字号、对齐、日期、图片、取消、删除及撤销通过");
      await press("空白页更多选项");
      await click("menuitem", "复制本页");
      await control("button", "重做").and(p.locator(":disabled")).waitFor();
      const copy = await scene();
      assert.equal(copy.pages.length, 4);
      assert.equal(copy.items.length, placed.items.length);
      await undo();
      await p.setViewportSize({ width: 1100, height: 740 });
      await snap("insert1100");
      await pane.getByRole("combobox").selectOption("");
      await press("时间线");
      await options.last().focus();
      await p.keyboard.press("Enter");
      await dialog.waitFor({ state: "hidden" });
      await pane
        .getByRole("combobox")
        .and(p.locator(":has(option[value=timeline]:checked)"))
        .waitFor();
      assert.equal((await scene()).history.undo.length, beforeInsert + 2);
      await press("超链接");
      await press("当前文档");
      await link.getByRole("combobox", { name: "页码" }).selectOption({ index: 1 });
      await press("确定");
      await link.waitFor({ state: "hidden" });
      const badge = p.locator("[data-canvas=page] [data-badge=link]").first();
      await badge.waitFor();
      const shape = p
        .locator("[data-canvas=page] g[data-element-id]:has([data-badge=link])")
        .first();
      const editedAt = async () =>
        (await call("doc_list")).find((d) => d.title === title).updated_at;
      const lastEdit = await editedAt();
      const box = await shape.boundingBox();
      await p.keyboard.down("Meta");
      await p.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await p.keyboard.up("Meta");
      await fieldText.filter({ hasText: "1/3" }).waitFor();
      assert.equal((await scene()).doc.active_page, 0);
      assert.equal(await editedAt(), lastEdit);
      console.log("超链接分体、多条链接、默认目标、撤销与文档内跳转通过");
      console.log(
        "插入分体菜单、复制本页、图表、11 种时间线、取消、快捷键、图库定位及一步撤销通过",
      );
    } finally {
      await browser.close();
    }
  });
  await withBridge(db, async (call) => {
    const restored = await call("doc_restore", { zoom: 1 });
    assert.equal(restored.doc.active_page, 0);
    assert.equal(restored.page.fields.position, "bottom_right");
    assert.equal(restored.page.fields.format, 14);
    assert.equal(restored.pages[0].decorations[0].lines[0].content, "1/3");
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
