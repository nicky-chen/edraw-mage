// pnpm build:renderer && cargo build && node scripts/smoke/editor.mjs
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-editor-"));
try {
  await withBridge(join(dir, "test.db"), async (call, url) => {
    const browser = await launchSmokeBrowser();
    try {
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(4000);
      const errors = [];
      p.on("pageerror", (error) => errors.push(error.message));
      const button = (name) => p.getByRole("button", { name, exact: true }).first();
      const snap = async (name) => {
        if (process.env.EM_SHOTS)
          await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
      };
      await useSvgFixture(call);
      await p.goto(url);
      await button("订单处理流程").waitFor();
      const hero = await p.locator("[data-view=start] main section").first().boundingBox();
      const form = await p.getByRole("search").boundingBox();
      console.log("首页", hero, form);
      assert.equal(hero.y, 91);
      assert.equal(hero.height, 216);
      assert.equal(form.y, 123);
      assert.equal(hero.x + hero.width, 1429);
      await snap("home");
      await button("新建").click();
      const paper = p.locator("[data-canvas=page]");
      await paper.waitFor();
      const rail = p.getByRole("navigation", { name: "左侧工具栏" });
      const pane = async (name) => {
        await rail.getByRole("button", { name, exact: true }).click();
        const side = p.getByRole("complementary", { name, exact: true });
        await side.waitFor();
        return side;
      };
      const figures = paper.locator("g[data-element-id]");
      const undoInsert = async () => {
        await figures.first().waitFor();
        const s = await call("scene_get", { zoom: 1 });
        assert.equal(s.history.undo.length, 1);
        await button("撤销").click();
        await figures.first().waitFor({ state: "detached" });
        return s;
      };
      {
        // 独立测试页内模拟外部文字，避免触碰本机剪贴板。
        await p.evaluate(()=>Object.defineProperty(navigator,"clipboard",{
          configurable:true,value:{readText:async()=>"外部文字"}
        }));
        const special = async()=>{
          await button("粘贴更多选项").click();
          const menu = p.getByRole("menu",{name:"粘贴",exact:true});
          assert.deepEqual(await menu.getByRole("menuitem").allTextContents(),["粘贴","选择性粘贴…"]);
          await menu.getByText("选择性粘贴…").click();
          const dialog = p.getByRole("dialog",{name:"选择性粘贴"});
          const list = dialog.getByRole("listbox");
          await list.getByRole("option",{name:"无格式文本",selected:true}).waitFor();
          const box = await dialog.boundingBox(), area = await list.boundingBox();
          assert.deepEqual([box.width,box.height,area.width,area.height],[360,308,312,152]);
          assert(await list.evaluate(el=>el===document.activeElement));
          return dialog;
        };
        const dialog = await special();
        await snap("paste-special");
        await p.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
        assert.equal(await figures.count(),0);
        await special();
        await p.keyboard.press("Enter");
        const statusId=p.getByTitle("形状ID",{exact:true});
        await statusId.waitFor();
        assert.equal(await statusId.textContent(),"形状ID: 101");
        if(process.env.EM_SHOTS) await p.screenshot({path:join(process.env.EM_SHOTS,"shape-id87.png")});
        assert.equal((await undoInsert()).items[0].kind,"text");
        await statusId.waitFor({state:"detached"});
        await p.evaluate(()=>Reflect.deleteProperty(navigator,"clipboard"));
      }
      async function drop(source) {
        await source.scrollIntoViewIfNeeded();
        const box = await source.boundingBox();
        await p.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await p.mouse.down();
        await p.mouse.move(610, 410, { steps: 12 });
        await p.mouse.move(620, 412);
        await p.mouse.up();
      }
      const templates = await pane("模板");
      await templates.getByRole("searchbox").fill("订单");
      await templates.getByRole("button", { name: "订单处理流程", exact: true }).click();
      const diagram = await undoInsert();
      assert(diagram.items.some((i) => i.kind === "connector"));
      assert(diagram.items.some((i) => i.kind === "shape"));
      const charts = await pane("图表");
      await charts.getByRole("textbox").fill("1 0 3 6");
      await drop(charts.getByRole("button", { name: "折线图", exact: true }));
      assert((await undoInsert()).items.length > 8);
      await charts.getByRole("textbox").fill("-1 0");
      assert(await charts.getByRole("button", { name: "柱状图", exact: true }).isDisabled());
      await charts.getByRole("textbox").fill("12 16 5");
      await charts.getByRole("button", { name: "柱状图", exact: true }).click();
      assert((await undoInsert()).items.length > 6);
      await snap("chart-panel");
      assert.equal(await (await pane("模板")).getByRole("searchbox").inputValue(), "订单");
      const icons = await pane("图标");
      await icons.getByRole("searchbox").fill("邮件");
      assert.equal(await icons.getByRole("button", { name: "邮件", exact: true }).count(), 1);
      await drop(icons.getByRole("button", { name: "邮件", exact: true }));
      assert.equal((await undoInsert()).items[0].kind, "image");
      const stickers = await pane("贴纸");
      await snap("sticker-panel");
      await stickers.getByRole("button", { name: "沟通", exact: true }).click();
      await stickers.getByRole("button", { name: "爱心", exact: true }).click();
      await figures.first().waitFor();
      const images = await pane("图片");
      await images.getByRole("button", { name: "图片 1", exact: true }).click();
      await figures.nth(1).waitFor();
      await button("撤销").click();
      await figures.nth(1).waitFor({ state: "detached" });
      await undoInsert();
      const input = p.waitForEvent("filechooser");
      await images.getByRole("button", { name: "本地图片" }).click();
      await (
        await input
      ).setFiles({
        name: "dot.svg",
        mimeType: "image/svg+xml",
        buffer: Buffer.from(
          '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><circle cx="36" cy="36" r="28"/></svg>',
        ),
      });
      assert.equal((await undoInsert()).items[0].kind, "image");
      const components = await pane("组件");
      await drop(components.getByRole("button", { name: /3 × 3/ }));
      assert.equal((await undoInsert()).items.length, 9);
      const textStyles = await pane("文字");
      await drop(textStyles.locator("[data-text-preset]").first());
      await p.locator("[data-canvas-viewport] [contenteditable=true]").waitFor();
      await p.keyboard.insertText("Label");
      const savedText = p.waitForResponse((r) => r.url().endsWith("/text_commit"));
      await p.keyboard.press("Escape");
      await savedText;
      assert.equal((await call("scene_get", { zoom: 1 })).items[0].raw_text, "Label");
      {
        const original=(await call("scene_get",{zoom:1})).items[0];
        await button("行间距").click();
        const row=p.getByRole("group",{name:"行间距"}).getByRole("button",{name:"2.5",exact:true});
        const taller=await editStyle(row,"text_style_set");
        assert(taller.height>original.height);
        assert.equal(taller.text_style.line_height,2.5);
        assert.equal((await editStyle(button("撤销"),"undo")).height,original.height);
      }
      const undoText = p.waitForResponse((r) => r.url().endsWith("/undo"));
      await button("撤销").click();
      await undoText;
      assert.equal((await undoInsert()).items[0].kind, "text");
      await p.setViewportSize({ width: 1100, height: 520 });
      await rail.getByRole("button", { name: "组件" }).click();
      const lastRail = rail.getByRole("button", { name: "组件" });
      const measureRail = () => lastRail.evaluate((el) => {
        const list = el.parentElement;
        return [list.clientHeight, list.scrollHeight, list.scrollTop,
          el.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom + 1];
      });
      const tinyRail = await measureRail();
      assert(tinyRail[1] > tinyRail[0] && tinyRail[2] > 0 && tinyRail[3]);
      for (const height of [692, 720, 768, 794, 902]) {
        await p.setViewportSize({ width: 1280, height });
        const [available, content, scroll, visible] = await measureRail();
        assert.equal(available, content);
        assert.equal(scroll, 0);
        assert(visible);
        if (height === 720) await snap("rail720");
      }
      console.log("短窗独立滚动和 692 至 902 高的八项完整展示通过");
      await rail.getByRole("button", { name: "收起侧栏" }).click();
      assert.equal(await components.count(), 0);
      await rail.getByRole("button", { name: "展开侧栏" }).click();
      await components.waitFor();
      await p.setViewportSize({ width: 1454, height: 902 });
      await rail.getByRole("button", { name: "符号" }).click();
      console.log("素材分栏插入、切换、搜索、拖放、撤销通过");
      const center = async (name) => {
        const box = await button(name).boundingBox();
        return [box.x + box.width / 2, box.y + box.height / 2];
      };
      const [cutX, cutY] = await center("剪切");
      const [brushX, brushY] = await center("格式刷");
      const [copyX, copyY] = await center("复制");
      const [pasteX, pasteY] = await center("粘贴");

      assert(
        cutX < brushX &&
          copyX < pasteX &&
          cutY === brushY &&
          copyY === pasteY &&
          copyY - cutY === 34,
      );
      const paints = p.locator(".style-tools [data-split] > button:first-child");
      assert.equal(await paints.count(), 3);
      assert.equal(await paints.locator("[data-color-bar]").count(), 0);
      for (const body of await paints.all()) {
        assert(await body.isDisabled());
        assert.equal(await body.locator("svg").count(), 1);
        const frame = await body.boundingBox();
        const icon = await body.locator("svg").boundingBox();
        assert(icon.y >= frame.y && icon.y + icon.height <= frame.y + frame.height);
      }
      const railTop = (await rail.boundingBox()).y;
      const railIcons = await rail.locator("button[aria-pressed] svg").all();
      assert.equal(railIcons.length, 8);
      for (const [i, icon] of railIcons.entries()) {
        const box = await icon.boundingBox();
        assert.equal(box.y + box.height / 2 - railTop, 56 + i * 64);
      }
      const fontBox=await button("字体").boundingBox();
      assert.equal(fontBox.x,106);
      const fontSizeLeft=await button("字号").evaluate(el=>el.parentElement.getBoundingClientRect().x);
      assert.equal(fontSizeLeft,280);
      const groupEdges = await p.locator("[data-ribbon-tab=home]").evaluate(el=>
        Array.from(el.children,c=>c.getBoundingClientRect().right));
      for(const [index,target] of [89,460,650,1064,1420].entries()){
        assert(Math.abs(groupEdges[index]-target)<=3,JSON.stringify(groupEdges));
      }
      await snap("toolbar-default");
      const open = async (name) => {
        await button(name + "更多选项").click();
        const menu = p.getByRole("menu", { name, exact: true });
        await menu.waitFor();
        return menu;
      };
      for (const [name, width, count, height] of [
        ["形状", 180, 5, 165],
        ["文本", 192, 3, 115],
        ["连接线", 144, 8, 262],
      ]) {
        const menu = await open(name);
        const rows = menu.locator("button");
        assert.equal(await rows.count(), count);
        assert.equal((await rows.first().boundingBox()).height, 30);
        assert.equal(await menu.getByRole("separator").count(), 1);
        const box = await menu.boundingBox();
        assert.equal(box.height,height, name + " " + JSON.stringify(box));
        assert.equal(box.width, width, name + " " + JSON.stringify(box));
        const rule = await menu.getByRole("separator").boundingBox();
        assert.equal(rule.y-box.y,{"形状":125,"文本":70,"连接线":185}[name]);
        const mark = await menu.getByRole("menuitemcheckbox").first().locator("span").first().boundingBox();
        assert.equal(mark.x-box.x,name==="形状"?16:22);
        assert.equal(mark.width,name==="形状"?12:14);
        assert.equal(mark.y-box.y,{"形状":135,"文本":83,"连接线":200}[name]);
        if(name==="形状") await rows.first().hover();
        if(name==="文本") {
          assert.equal(await rows.nth(1).getAttribute("aria-checked"),"true");
          await rows.nth(1).hover();
        }
        if(name==="连接线") {
          assert.equal(await rows.last().getAttribute("aria-checked"),"true");
          assert.equal(await rows.nth(6).getAttribute("aria-checked"),"false");
        }
        if (process.env.EM_SHOTS)
          await menu.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
        await p.keyboard.press("End");
        assert(await rows.last().evaluate((el) => document.activeElement === el));
        await p.keyboard.press("Escape");
        assert(await button(name + "更多选项").evaluate((el) => el === document.activeElement));
      }
      {
        await button("形状").focus();
        await p.keyboard.press("ArrowUp");
        const shapes=p.getByRole("menu",{name:"形状",exact:true});
        await shapes.getByRole("menuitemcheckbox").and(p.locator(":focus")).waitFor();
        const rows=shapes.getByRole("menuitem",{exact:true});
        await rows.nth(1).hover();
        await p.keyboard.press("ArrowDown");
        assert(await rows.nth(2).evaluate(el=>el===document.activeElement));
        await p.keyboard.press("Escape");
        assert(await button("形状更多选项").evaluate(el=>el===document.activeElement));
        await p.keyboard.press("ArrowDown");
        await shapes.waitFor();
        await p.keyboard.press("Escape");
      }
      const connector = await open("连接线");
      await connector.getByText("曲线连接线", { exact: true }).click();
      await open("连接线");
      for (let i = 0; i < 2; i++) {
        if (i) await open("连接线");
        await connector.getByText("自由曲线连接线").click();
      }
      await open("连接线");
      assert.equal(
        await connector.getByText("自由曲线连接线").locator("..").getAttribute("aria-current"),
        "true",
      );
      await button("连接线").click();
      assert.equal(await connector.count(), 0);
      async function draw(x, y, dx, dy) {
        await p.mouse.move(x, y);
        const done = p.waitForResponse((r) => r.url().endsWith("/gesture_end"));
        await p.mouse.down();
        await p.mouse.move(x + dx, y + dy, { steps: 9 });
        await p.mouse.up();
        await done;
        return call("scene_get", { zoom: 1 });
      }
      const clearDrawing = async () => {
        await button("撤销").click();
        await paper.locator("g[data-element-id]").first().waitFor({ state: "detached" });
      };
      const revertStyle = () => editStyle(button("撤销"), "undo");
      const paletteMenu = async (name, hasConnector = false) => {
        await button(name + "：更多选项").click();
        const menu = p.getByRole("menu", { name, exact: true });
        await menu.waitFor();
        const box = await menu.boundingBox();
        console.log(name, box);
        assert.equal(box.width, 248);
        const trigger = await button(name + "：更多选项").boundingBox();
        assert(box.y>=trigger.y+trigger.height);
        // 选区含连接线时才多一行「线型」，普通图形的菜单高度保持不变。
        const route = menu.getByRole("menuitem", { name: "线型", exact: true });
        assert.equal(await route.count(), hasConnector ? 1 : 0);
        const height = name === "填充" ? 410 : hasConnector ? 533 : 505;
        assert.equal(box.height, Math.min(height, p.viewportSize().height - 8 - box.y));
        assert.equal(await menu.evaluate(el => el.scrollHeight), height);
        for (const name of ["最近使用颜色", "标准颜色"])
          assert.equal(await menu.getByRole("group", { name }).getByRole("button").count(), 10);
        assert.equal(await menu.locator("fieldset button[title^='#']").count(), 90);
        const chips = menu.locator("[data-palette-chip]");
        const bases = await chips.evaluateAll(nodes=>nodes.slice(10,20).map(el=>el.title));
        assert.deepEqual(bases,["#ffffff","#000000","#04d9c6","#337cff","#3953c8","#ff7474","#ffc933","#7dc3ff","#7694ff","#ff9900"]);
        const tones = await chips.evaluateAll(nodes=>nodes.slice(20,80).map(el=>el.title));
        for (const [row,amount] of [80,65,45,25,-10,-25].entries()) {
          for (let col=2; col<10; col++) {
            const expected = bases[col].replace(/[0-9a-f]{2}/g, pair=>{
              const v=parseInt(pair,16);
              return Math.round(v+((amount>0?255:0)-v)*(Math.abs(amount)/100)).toString(16).padStart(2,"0");
            });
            assert.equal(tones[row*10+col],expected);
          }
        }
        return menu;
      };
      const curve=(await draw(540, 360, 175, 60)).items[0];
      assert.equal(curve.connector_kind, "freehand");
      const endsMenu = await paletteMenu("线条", true);
      await endsMenu.getByRole("menuitem",{name:"箭头",exact:true}).hover();
      const sizeGroup=endsMenu.getByRole("group",{name:"箭头大小"});
      const twice = sizeGroup.getByRole("button",{name:"200%"});
      await twice.scrollIntoViewIfNeeded();
      await snap("line-arrows");
      const enlarged=await editStyle(twice);
      assert.equal(enlarged.arrow_scale,2);
      assert.notEqual(enlarged.marker_path,curve.marker_path);
      {
        const arrowSizes = async () => {
          const menu = await paletteMenu("线条", true);
          await menu.getByRole("menuitem", { name: "箭头", exact: true }).hover();
          const group = menu.getByRole("group", { name: "箭头大小" });
          await group.waitFor();
          return (name) => group.getByRole("button", { name, exact: true });
        };
        const single = await arrowSizes();
        await single("终点").click();
        assert.equal(await single("200%").getAttribute("aria-pressed"), "true");
        await snap("arrow-end");
        const resized = await editStyle(single("75%"));
        assert.equal(resized.begin_arrow_scale, 2);
        assert.equal(resized.end_arrow_scale, 0.75);
        assert.notEqual(resized.marker_path, enlarged.marker_path);
        const check = await arrowSizes();
        assert.equal(await check("两端").getAttribute("aria-pressed"), "true");
        assert.equal(await check("75%").getAttribute("aria-pressed"), "false");
        await check("起点").click();
        assert.equal(await check("200%").getAttribute("aria-pressed"), "true");
        await check("终点").click();
        assert.equal(await check("75%").getAttribute("aria-pressed"), "true");
        await p.keyboard.press("Escape");
        await p.keyboard.press("Escape");
        assert.equal((await revertStyle()).marker_path, enlarged.marker_path);
      }
      assert.equal((await revertStyle()).marker_path,curve.marker_path);
      await clearDrawing();
      const shapes = await open("形状");
      await shapes.getByText("贝塞尔曲线工具").click();
      const bezier = await draw(530, 410, 240, 15);
      assert.equal(bezier.items[0].connector_kind, "bezier");
      assert.equal(bezier.waypoints.length, 2);
      const handle = p.locator("[data-waypoint]").first();
      await handle.waitFor();
      const h = await handle.boundingBox();
      const changed = await draw(h.x + h.width / 2, h.y + h.height / 2, 12, 65);
      assert.notDeepEqual(bezier.waypoints[0], changed.waypoints[0]);
      assert.deepEqual(bezier.waypoints[1], changed.waypoints[1]);
      await snap("bezier");
      await button("撤销").click();
      await p.waitForFunction(
        (y) =>
          Math.abs(document.querySelector("[data-waypoint]").getBoundingClientRect().y - y) < 1,
        h.y,
      );
      await clearDrawing();
      {
        await p.getByRole("tab", { name: "符号", exact: true }).click();
        const tools = p.locator("[data-symbol-tools] button");
        assert.equal(await tools.count(), 8);
        assert(await button("保存符号").isDisabled());
        const contextual = ["文本工具","文本工具更多选项","连接点工具","连接点工具更多选项","符号数据"];
        for(const name of contextual) assert(await button(name).isDisabled(),name);
        const boundaries = await p.locator('[data-ribbon-tab="symbols"] > div').evaluateAll(groups=>groups.map(g=>Math.round(g.getBoundingClientRect().right)));
        if(p.viewportSize().width===1454){
          const baseline=[105,740,985,1295,1375];
          assert.equal(boundaries.length,baseline.length);
          boundaries.forEach((x,i)=>assert(Math.abs(x-baseline[i])<8,JSON.stringify(boundaries)));
        }
        console.log("符号分组右界",boundaries);
        await snap("symbol-tools");
        await button("铅笔工具").click();
        const stroke = (await draw(540, 360, 165, 60)).items[0];
        assert.equal(stroke.connector_kind, "freehand");
        assert.equal(stroke.begin_arrow, "none");
        assert.equal(stroke.end_arrow, "none");
        await clearDrawing();
        for (const [index, kind] of ["rectangle","pentagon","star5","line","rounded_rectangle","ellipse","quarter_arc","spiral"].entries()) {
          await tools.nth(index).click();
          if (kind === "line") {
            const straight = (await draw(545, 355, 140, 95)).items[0];
            assert.equal(straight.connector_kind, "straight");
            assert(await button("保存符号").isDisabled());
          } else {
            await p.mouse.move(730, 456);
            await p.mouse.down();
            await p.mouse.move(550, 350, { steps: 6 });
            const tag = kind === "rectangle" ? "rect" : kind === "ellipse" ? "ellipse" : "path";
            await p.locator("[data-canvas=draw-preview] " + tag).waitFor();
            await p.mouse.up();
            await figures.first().waitFor();
            const item = (await call("scene_get", { zoom: 1 })).items[0];
            assert.equal(item.shape, kind);
            if(kind==="ellipse"){
              const mode=async name=>{
                await button("文本工具更多选项").click();
                await p.getByRole("menuitem",{name,exact:true}).click();
              };
              const editor=p.getByRole("textbox",{name:"文字编辑"});
              const commit=async value=>{
                await editor.waitFor();
                await editor.fill(value);
                const saved=p.waitForResponse(r=>r.url().endsWith("/text_commit"));
                await p.keyboard.press("Escape");
                assert((await saved).ok());
                return (await call("scene_get",{zoom:1})).items[0];
              };
              const dragFrame=async (x,y,dx,dy)=>{
                const saved=p.waitForResponse(r=>r.url().endsWith("/gesture_end"));
                await p.mouse.move(x,y);
                await p.mouse.down();
                await p.mouse.move(x+dx,y+dy,{steps:5});
                await p.mouse.up();
                assert((await saved).ok());
                return (await call("scene_get",{zoom:1})).items[0];
              };
              await mode("在形状上添加文本框");
              await p.mouse.click(640,400);
              const label=await commit("First");
              assert.equal(label.raw_text,"First");
              await mode("添加带有控制点的文本框");
              const placed=await dragFrame(590,379,94,42);
              assert.equal(placed.raw_text,"First");
              const typed=await commit("Second");
              assert.equal(typed.raw_text,"Second");
              assert.notDeepEqual(typed.text_box,item.text_box);
              await mode("文本框调整工具");
              const handle=p.locator('[data-frame-handle=se]');
              await handle.waitFor();
              await snap("frame119");
              const h=await handle.boundingBox();
              const scaled=await dragFrame(h.x+h.width/2,h.y+h.height/2,12,9);
              assert(scaled.text_box.max_x>typed.text_box.max_x);
              assert.equal(scaled.width,item.width);
              const moved=await dragFrame(626,400,15,8);
              assert(moved.text_box.min_x>scaled.text_box.min_x);
              assert.equal(moved.x,item.x);
              await button("选择").click();
              for(const next of [scaled,typed,placed,label,item]){
                await revertStyle();
                const result=await call("scene_get",{zoom:1});
                assert.equal(result.items.length,1);
                assert.deepEqual(result.items[0].text_box,next.text_box);
                assert.equal(result.items[0].raw_text,next.raw_text);
              }
              console.log("图形文字输入、重绘、缩放、移动和五步撤销通过");
            }
            if(kind==="pentagon"){
              for(const name of contextual) assert(await button(name).isEnabled(),name);
              const arrow=button("连接点工具更多选项");
              await arrow.click();
              const auto=p.getByRole("menuitem",{name:"自动添加连接点"});
              await auto.focus();
              await auto.press("ArrowRight");
              const points=p.getByRole("menuitem",{name:"添加 8 等分连接点"});
              await points.waitFor();
              await snap("ports115");
              const portEdit=async control=>{
                const saved=p.waitForResponse(r=>r.url().endsWith("/ports_edit"));
                await control.click();
                assert((await saved).ok());
                return call("scene_get",{zoom:1});
              };
              const added=await portEdit(points);
              assert(added.custom_ports.length>=4);
              const settings=p.getByRole("dialog",{name:"设置连接点"});
              const configure=async()=>{
                await arrow.click();
                await p.getByRole("menuitem",{name:"设置连接点"}).click();
                await settings.waitFor();
              };
              await configure();
              await settings.getByLabel("名称（可选）").fill("CLK");
              await settings.getByLabel("水平位置 (%)").fill("18.75");
              await settings.getByLabel("垂直位置 (%)").fill("100");
              await snap("custom-port");
              const confirm=settings.getByRole("button",{name:"确定"});
              const defined=await portEdit(confirm);
              const last=defined.custom_ports.at(-1);
              assert.deepEqual(last.port,{name:"CLK",x:0.1875,y:1});
              await p.locator('[data-port] title').filter({hasText:"CLK"}).waitFor({state:"attached"});
              await configure();
              await settings.getByRole("combobox").selectOption(String(last.index));
              assert.equal(await settings.getByLabel("水平位置 (%)").inputValue(),"18.75");
              await settings.getByLabel("名称（可选）").fill("DATA");
              const renamed=await portEdit(confirm);
              assert.deepEqual(renamed.custom_ports.at(-1).port,{name:"DATA",x:0.1875,y:1});
              await revertStyle();
              await revertStyle();
              assert.deepEqual((await call("scene_get",{zoom:1})).custom_ports,added.custom_ports);
              await arrow.click();
              const cleared=await portEdit(p.getByRole("menuitem",{name:"删除全部连接点"}));
              assert.equal(cleared.custom_ports.length,0);
              await revertStyle();
              assert.deepEqual((await call("scene_get",{zoom:1})).custom_ports,added.custom_ports);
              await revertStyle();
              await button("选择").click();
            }
            if (kind === "rectangle") {
              const target = p.locator("[data-symbol-target]");
              const box = await target.boundingBox();
              const dialog = p.getByRole("dialog", { name: "存为符号" });
              const before = await call("scene_get", { zoom: 1 });
              for (const save of [false, true]) {
                await p.mouse.move(640, 402);
                await p.mouse.down();
                await p.mouse.move(box.x + 44, box.y + 54, { steps: 12 });
                await p.locator('[data-receiving="true"]').waitFor();
                await snap("save-drop");
                await p.mouse.up();
                await dialog.waitFor();
                const after = await call("scene_get", { zoom: 1 });
                assert.deepEqual(after.items, before.items);
                assert.deepEqual(after.history, before.history);
                assert.deepEqual(after.selection, before.selection);
                if (save) {
                  await dialog.getByRole("textbox").fill("拖入方框");
                  await dialog.getByRole("button", { name: "确定" }).click();
                  await button("拖入方框").waitFor();
                } else {
                  await dialog.getByRole("button", { name: "取消" }).click();
                }
                await dialog.waitFor({ state: "detached" });
                assert.equal(await target.getAttribute("data-receiving"), null);
              }
              // 暂缓返回开拖结果，确保松手比响应先到，且库中已有一项。
              let resume;
              const barrier = new Promise(resolve => { resume = resolve; });
              await p.route("**/gesture_begin", async route => {
                const response = await route.fetch();
                await barrier;
                await route.fulfill({ response });
              }, { times: 1 });
              const started = p.waitForRequest(r => r.url().endsWith("/gesture_begin"));
              await p.mouse.move(640, 402);
              await p.mouse.down();
              await p.mouse.move(587, 401);
              await started;
              await p.mouse.move(box.x + 44, box.y + 18);
              await p.mouse.up();
              resume();
              await dialog.waitFor();
              await dialog.getByRole("button", { name: "取消" }).click();
              const restored = await call("scene_get", { zoom: 1 });
              assert.deepEqual(restored.items, before.items);
              assert.deepEqual(restored.history, before.history);
              console.log("从画布拖入我的库，原位置、选择、历史保留及取消、保存、提前松手通过");
            }
            if (kind === "spiral") {
              await button("保存符号").click();
              const dialog = p.getByRole("dialog", { name: "存为符号" });
              await dialog.getByRole("textbox").fill("曲线样例");
              const saved = p.waitForResponse(r => r.url().endsWith("/symbol_save"));
              await dialog.getByRole("button", { name: "确定" }).click();
              assert.equal((await (await saved).json()).persisted, true);
              await dialog.waitFor({ state: "detached" });
            }
          }
          await clearDrawing();
        }
        await rail.getByRole("button", { name: "符号" }).click();
        await button("曲线样例").click();
        await figures.first().waitFor();
        assert((await call("scene_get", { zoom: 1 })).items[0].stencil);
        await clearDrawing();
        await p.getByRole("tab", { name: "开始", exact: true }).click();
        console.log("铅笔、八种绘图工具、保存符号与重新插入通过");
      }
      await button("选择").click();
      const initialText = await call("scene_get", {zoom: 1});
      const customSize = p.getByRole("textbox", { name: "自定义字号" });
      const originalSize = await customSize.inputValue();
      await customSize.fill("17.5");
      await customSize.press("Enter");
      await button("加粗").click();
      await p.keyboard.press("Control+i");
      for (const label of ["加粗", "斜体"])
        assert.equal(await button(label).getAttribute("aria-pressed"), "true");
      const textMenu = await open("文本");
      await textMenu.getByText("自动换行").click();
      await open("文本");
      await textMenu.getByText("不自动调整文本框大小").click();
      const beforeTextBox = await call("scene_get", {zoom:1});
      assert.deepEqual(beforeTextBox.history, initialText.history);
      await button("文本").click();
      await p.mouse.move(540, 370);
      await p.mouse.down();
      await p.mouse.move(715, 452, { steps: 6 });
      await p.mouse.up();
      await p.locator("[data-canvas-viewport] [contenteditable=true]").waitFor();
      const textScene = await call("scene_get", { zoom: 1 });
      const insertedStyle = textScene.items[0].text_style;
      assert.equal(insertedStyle.font_size, 17.5);
      assert.equal(insertedStyle.bold, true);
      assert.equal(insertedStyle.italic, true);
      assert.equal(textScene.items[0].text_wrap, false);
      assert.equal(textScene.items[0].auto_fit ?? "none", "none");
      assert.equal(textScene.history.undo.length, 1);
      const emptyCommit = p.waitForResponse((r) => r.url().endsWith("/text_commit"));
      await p.keyboard.press("Escape");
      await emptyCommit;
      await figures.first().waitFor({ state: "detached" });
      assert.equal((await call("scene_get", { zoom: 1 })).items.length, 0);
      // 未输入就退出，不让空框进入历史，也不丢掉原来的重做记录。
      const afterTextBox = await call("scene_get", {zoom:1});
      assert.deepEqual(afterTextBox.history, beforeTextBox.history);
      assert.deepEqual(afterTextBox.items, beforeTextBox.items);
      assert.equal(await customSize.inputValue(), "17.5");
      await customSize.fill(originalSize);
      await customSize.press("Enter");
      await button("加粗").click();
      await p.keyboard.press("Control+i");
      console.log("空选预设与快捷键同步，插入文本框一步生效，取消后保留预设和历史");
      await button("选择").click();
      const arrangement = async (name) => {
        await button(name).click();
        const menu = p.getByRole("menu", { name, exact: true });
        await menu.waitFor();
        console.log(name, await menu.boundingBox());
        await snap("arrange-" + name);
        assert(await menu.evaluate((el) => el.clientWidth === el.scrollWidth));
        return menu;
      };
      await button("矩形").click();
      await figures.first().waitFor();
      const selectPopup = await open("选择");
      const choiceRows=selectPopup.getByRole("menuitem");
      assert.deepEqual(await choiceRows.allTextContents(),["选择","套索选择","选中全部","选择所有连接线","选择所有形状","选择所有文本框","更多选择"]);
      assert.equal(await choiceRows.nth(3).getAttribute("aria-disabled"),"true");
      assert.equal(await choiceRows.nth(4).getAttribute("aria-disabled"),null);
      await snap("selection-menu");
      await choiceRows.last().click();
      const byType=p.getByRole("dialog",{name:"按类型选择"});
      await byType.waitFor();
      const dialogBox=await byType.boundingBox();
      console.log("选择弹窗",dialogBox);
      assert.equal(dialogBox.width,360);
      assert.equal(dialogBox.height,416);
      await snap("selection-dialog");
      await byType.getByRole("radio",{name:"层"}).click();
      assert(await byType.getByRole("checkbox",{name:"图片"}).isDisabled());
      await byType.getByRole("checkbox",{name:"默认图层"}).check();
      await snap("selection-layer");
      const selectedLayer=p.waitForResponse(r=>r.url().endsWith("/selection_by_kind"));
      await byType.getByRole("button",{name:"确定"}).click();
      assert.equal((await selectedLayer).status(),200);
      const originalShape=(await call("scene_get",{zoom:1})).items[0];
      assert.deepEqual((await call("scene_get",{zoom:1})).selection.ids,[originalShape.id]);
      await open("选择");
      await choiceRows.nth(1).click();
      const rect=await figures.first().boundingBox();
      const x1=rect.x-14, x2=rect.x+rect.width+14, y1=rect.y-14, y2=rect.y+rect.height+14;
      console.log("套索测试",rect);
      await p.mouse.move(x1,y1);
      await p.mouse.down();
      await p.mouse.move(x2,y1,{steps:5});
      await p.locator("[data-lasso]").waitFor({state:"attached"});
      await p.mouse.move(x2,y2,{steps:6});
      await p.mouse.move(x1,y2,{steps:6});
      await snap("selection-lasso");
      const doneLasso=p.waitForResponse(r=>r.url().endsWith("/gesture_end"));
      await p.mouse.up();
      await doneLasso;
      await p.locator("[data-lasso]").waitFor({state:"detached"});
      const afterLasso=await call("scene_get",{zoom:1});
      assert.deepEqual(afterLasso.selection?.ids,[originalShape.id]);
      assert.equal(afterLasso.history.undo.length,1);
      await button("选择").click();
      await open("选择");
      const pickedShape=p.waitForResponse(r=>r.url().endsWith("/selection_by_kind"));
      await choiceRows.nth(4).click();
      await pickedShape;
      const fontField = p.getByRole("textbox", { name: "自定义字号" });
      const initialFont = await fontField.inputValue();
      assert.equal(initialFont,"10.5");
      await fontField.fill("19.75");
      await fontField.press("Escape");
      assert.equal(await fontField.inputValue(), initialFont);
      await fontField.fill("19.75");
      const fontEdit = p.waitForResponse((r) => r.url().endsWith("/text_style_set"));
      await fontField.press("Enter");
      await fontEdit;
      assert.equal((await call("scene_get", { zoom: 1 })).items[0].text_style.font_size, 19.75);
      await button("字号").click();
      const sizes = p.getByRole("menu", { name: "字号" });
      await sizes.waitFor();
      const sizeBounds = await sizes.boundingBox();
      assert.equal(sizeBounds.width, 64);
      assert.equal(sizeBounds.height, 462);
      await snap("font-sizes");
      const chosen = sizes.getByRole("option", { name: "19.75", exact: true });
      assert(await chosen.evaluate((el) => el === document.activeElement));
      await p.keyboard.press("ArrowDown");
      const preset = p.waitForResponse((r) => r.url().endsWith("/text_style_set"));
      await p.keyboard.press("Enter");
      await preset;
      assert.equal((await call("scene_get", { zoom: 1 })).items[0].text_style.font_size, 20);
      for (let i = 0; i < 2; i++) {
        const undoFont = p.waitForResponse((r) => r.url().endsWith("/undo"));
        await button("撤销").click();
        await undoFont;
      }
      await button("字体").click();
      const family = p.getByRole("menu", { name: "字体" });
      const searchFonts = family.getByRole("textbox");
      await searchFonts.waitFor();
      assert.equal((await family.boundingBox()).width, 246);
      assert.equal((await family.boundingBox()).height, 526);
      await family.locator('[role="listbox"][aria-busy="false"]').waitFor();
      const installed=await call("font_families",{});
      const names=await family.getByRole("option").allTextContents();
      assert(installed.every(name=>names.includes(name)));
      console.log("系统字体目录加载完成",installed.length);
      await family.getByRole("option").first().waitFor();
      assert((await family.getByRole("option").first().boundingBox()).width>180);
      await snap("font-names");
      await searchFonts.press("ArrowDown");
      if (names.length > 1) {
        await p.keyboard.press("PageDown");
        assert(!(await family.getByRole("option").first().evaluate(el=>el===document.activeElement)));
      }
      await p.keyboard.press("a");
      assert.equal(await searchFonts.inputValue(),"a");
      await button("清空字体搜索").click();
      assert(await searchFonts.evaluate(el=>el===document.activeElement));
      assert.equal(await searchFonts.inputValue(),"");
      await searchFonts.press("ArrowDown");
      assert(
        await family
          .getByRole("option")
          .first()
          .evaluate((el) => el === document.activeElement),
      );
      await p.keyboard.press("Escape");
      assert(await button("字体").evaluate((el) => el === document.activeElement));
      assert.equal((await call("scene_get", { zoom: 1 })).history.undo.length, 1);
      {
        await p.setViewportSize({width:1100,height:440});
        const checkAnchor=async(trigger,popup)=>{
          const a=await trigger.boundingBox();
          const m=await popup.boundingBox();
          assert(m.y >= a.y+a.height && m.y+m.height<=432, JSON.stringify([a,m]));
        };
        await button("字体").click();
        await checkAnchor(button("字体"),family);
        await snap("short-font");
        await button("字号").click();
        await family.waitFor({state:"detached"});
        await checkAnchor(button("字号"),sizes);
        await p.keyboard.press("PageDown");
        const activeSize = () => p.locator(":focus").textContent();
        assert(Number(await activeSize())>20);
        await p.keyboard.press("PageUp");
        assert.equal(await activeSize(),"10.5");
        await p.keyboard.press("End");
        assert.equal(await activeSize(),"72");
        await snap("short-sizes");
        await button("字号").click();
        await sizes.waitFor({state:"detached"});
        await fontField.press("ArrowUp");
        await sizes.waitFor();
        await p.keyboard.press("Escape");
        assert(await button("字号").evaluate(el=>el===document.activeElement));
        await p.setViewportSize({width:1454,height:902});
      }
      console.log("字号输入、小数预设、字体键盘导航、短窗下拉和直接换菜单通过");
      {
        const openSettings = button("文本设置");
        const dialog = p.getByRole("dialog",{name:"文本设置"});
        await button("最小化功能区").click();
        await p.getByRole("tab",{name:"开始",exact:true}).click();
        await openSettings.click();
        await dialog.waitFor();
        await dialog.getByRole("tab",{name:"段落"}).click();
        await dialog.getByRole("button",{name:"取消"}).click();
        assert(await openSettings.isVisible());
        await button("展开功能区").click();
        await openSettings.click();
        await dialog.waitFor();
        const dims = async () => {const {width,height} = await dialog.boundingBox();return [width,height];};
        assert.deepEqual(await dims(),[512,502]);
        const face=dialog.getByRole("combobox",{name:"中文字体(F)"});
        await face.click();
        const fonts=dialog.getByRole("listbox",{name:"中文字体(F)"});
        const fontBox=await fonts.boundingBox();
        assert.equal(fontBox.width,(await face.boundingBox()).width);
        assert(fontBox.y+fontBox.height<=p.viewportSize().height);
        await face.press("End");
        assert.equal(await face.getAttribute("aria-activedescendant"),await fonts.getByRole("option").last().getAttribute("id"));
        await snap("typeset-families");
        await face.press("Escape");
        await fonts.waitFor({state:"detached"});
        await dialog.getByRole("listbox",{name:"可选风格"}).getByRole("option",{name:"Bold",exact:true}).click();
        await dialog.getByRole("checkbox",{name:"上划线"}).check();
        await dialog.getByRole("spinbutton",{name:"大小(S)"}).fill("13");
        await snap("typeset-font");
        await dialog.getByRole("tab",{name:"段落"}).click();
        assert.deepEqual(await dims(),[512,442]);
        const horizontal=dialog.getByRole("combobox",{name:"水平对齐"});
        await horizontal.click();
        await dialog.getByRole("option",{name:"右对齐",exact:true}).click();
        const vertical=dialog.getByRole("combobox",{name:"垂直对齐"});
        await vertical.press("ArrowDown");
        await vertical.press("End");
        await vertical.press("Escape");
        assert.equal(await vertical.getAttribute("aria-expanded"),"false");
        await dialog.getByRole("button",{name:"增加 左侧"}).click();
        assert.equal(await dialog.getByRole("textbox",{name:"左侧"}).inputValue(),"1.00");
        await dialog.getByRole("button",{name:"增加 行间距"}).click();
        assert.equal(await dialog.getByRole("textbox",{name:"行间距"}).inputValue(),"110");
        for(const [name,value] of [["左侧","1.27"],["段前","3"],["行间距","150"]]){
          await dialog.getByRole("textbox",{name,exact:true}).fill(value);
        }
        await snap("typeset-paragraph");
        const changed=await editStyle(dialog.getByRole("button",{name:"确定"}),"text_style_set");
        const style=changed.text_style;
        assert.equal(style.font_size,13);
        assert(style.bold && style.overline);
        assert.equal(style.align,"right");
        assert.equal(style.line_height,1.5);
        assert.equal(style.space_before,3);
        assert(Math.abs(style.indent_left-3.6)<1e-8);
        await openSettings.click();
        await dialog.getByRole("checkbox",{name:"上划线"}).uncheck();
        await p.keyboard.press("Escape");
        await dialog.waitFor({state:"detached"});
        assert(await openSettings.isEnabled());
        assert(await openSettings.evaluate(el => el===document.activeElement));
        assert.equal((await call("scene_get",{zoom:1})).history.undo.length,2);
        const restored=await editStyle(button("撤销"),"undo");
        assert(!restored.text_style?.overline);
        assert(!restored.text_style?.indent_left);
        console.log("文本设置尺寸、跨页草稿、组合提交、取消及一步撤销通过");
      }
      async function editStyle(target, action = "element_style_set") {
        const reply = p.waitForResponse((r) => r.url().endsWith("/" + action));
        await target.click();
        assert.equal((await reply).status(), 200);
        return (await call("scene_get", { zoom: 1 })).items[0];
      }
      for (const [label,group,color,key] of [
        ["字体颜色","标准颜色","#0070c0","color"],
        ["文本高光颜色","标准颜色","#ffff00","highlight"]
      ]) {
        await button(label+"：更多选项").click();
        const colors=p.getByRole("menu",{name:label,exact:true});
        assert.equal((await colors.boundingBox()).width,248);
        await snap("font-"+key);
        const themeGrid = colors.getByRole("group",{name:"主题颜色"}).getByRole("button");
        if (key==="color") {
          assert.equal(await themeGrid.count(),50);
          await themeGrid.nth(2).focus();
          await p.keyboard.press("ArrowDown");
          assert(await themeGrid.nth(12).evaluate(el=>el===document.activeElement));
        } else {
          await themeGrid.nth(0).focus();
          await p.keyboard.press("ArrowDown");
          assert(await colors.getByRole("group",{name:group}).getByRole("button").first().evaluate(el=>el===document.activeElement));
        }
        const chip=colors.getByRole("group",{name:group}).getByRole("button",{name:color,exact:true});
        assert.equal((await editStyle(chip,"text_style_set")).text_style[key],color);
        await colors.waitFor({state:"detached"});
        await revertStyle();
        await button(label+"：更多选项").click();
        await colors.waitFor();
        assert.equal((await editStyle(button(label),"text_style_set")).text_style[key],color);
        assert(!(await colors.isVisible()));
        await revertStyle();
      }
      console.log("字体颜色与高光选色、主按钮重用与撤销通过");
      {
        await button("文本对齐").click();
        const textGrid=p.getByRole("group",{name:"文本对齐"});
        const topLeft=textGrid.getByRole("menuitem",{name:"左上对齐"});
        await topLeft.focus();
        await p.keyboard.press("ArrowDown");
        await p.keyboard.press("ArrowRight");
        const middle=textGrid.getByRole("menuitem",{name:"居中",exact:true});
        assert(await middle.evaluate(el=>el===document.activeElement));
        await snap("text-align");
        assert.equal(await textGrid.getByRole("menuitem").count(),12);
        const justify=textGrid.getByRole("menuitem",{name:"中间两端对齐"});
        assert.equal((await editStyle(justify,"text_style_set")).text_style.align,"justify");
        await revertStyle();
        await button("文本对齐").click();
        await p.getByRole("menuitem",{name:"更多对齐方式"}).click();
        const paragraph=p.getByRole("tab",{name:"段落"});
        assert.equal(await paragraph.getAttribute("aria-selected"),"true");
        await p.keyboard.press("Escape");
        await paragraph.waitFor({state:"hidden"});
        await button("文本对齐").click();
        assert.equal((await editStyle(topLeft,"text_style_set")).text_style.v_align,"top");
        await revertStyle();
        await button("行间距").click();
        await snap("text-spacing");
        const customHeight=p.getByRole("menuitem",{name:"行间距选项…"});
        await customHeight.click();
        const factor=p.getByRole("spinbutton",{name:"行距倍数"});
        await factor.fill("1.38");
        await factor.press("Escape");
        await customHeight.waitFor();
        assert.equal((await call("scene_get",{zoom:1})).history.undo.length,1);
        await customHeight.click();
        await factor.fill("1.75");
        await snap("text-spacing-detail");
        const newSpacing=p.waitForResponse(r=>r.url().endsWith("/text_style_set"));
        await factor.press("Enter");
        await newSpacing;
        const spacedText=await call("scene_get",{zoom:1});
        assert.equal(spacedText.items[0].text_style.line_height,1.75);
        assert.equal(spacedText.history.undo.length,2);
        await revertStyle();
        await button("行间距").click();
        await p.getByRole("menuitem",{name:"自定义字间距…"}).click();
        const tracking=p.getByRole("spinbutton",{name:"字间距 (pt)"});
        await tracking.fill("1.5");
        const trackChange=p.waitForResponse(r=>r.url().endsWith("/text_style_set"));
        await tracking.press("Enter");
        await trackChange;
        assert.equal((await call("scene_get",{zoom:1})).items[0].text_style.letter_spacing,1.5);
        await revertStyle();
        const mainList = button("项目符号或编号");
        const listArrow = button("项目符号或编号选项");
        const lists=p.getByRole("menu",{name:"项目符号或编号选项"});
        const choices=lists.getByRole("menuitem");
        await mainList.press("ArrowUp");
        await lists.waitFor();
        assert(await choices.last().evaluate(el => el === document.activeElement));
        assert(Math.abs((await lists.boundingBox()).x - (await mainList.boundingBox()).x) < 1);
        await p.keyboard.press("Escape");
        assert(await listArrow.evaluate(el => el === document.activeElement));
        await listArrow.click();
        assert.equal((await editStyle(mainList,"text_style_set")).text_style.list_format,"dot");
        assert(await lists.isHidden());
        await revertStyle();
        await listArrow.click();
        assert.equal(await choices.count(),10);
        const cells=await choices.evaluateAll(items=>items.map(item=>{const {x,y,width}=item.getBoundingClientRect();return {x,y,width}}));
        assert(cells[1].width>65);
        assert.equal(cells[1].y,cells[3].y);
        assert.equal(cells[1].x,cells[4].x);
        assert(cells[4].y<cells[7].y);
        await choices.nth(1).focus();
        await p.keyboard.press("ArrowDown");
        assert(await choices.nth(4).evaluate(el=>el===document.activeElement));
        await snap("text-numbering");
        assert.equal((await editStyle(choices.last(),"text_style_set")).text_style.list_format,"cjk");
        await revertStyle();
        console.log("文本对齐方向键、自定义行距取消与提交、编号与撤销通过");
      }
      {
        await button("锁定：更多选项").click();
        const lock = p.getByRole("menu", { name: "锁定", exact: true });
        const check = name => lock.getByRole("menuitemcheckbox", { name, exact: true });
        const lockBounds = await lock.boundingBox();
        assert.equal(lockBounds.width, 290);
        assert(lockBounds.height < 540);
        assert(lockBounds.x + lockBounds.width <= p.viewportSize().width - 7);
        assert(await lock.evaluate(el => el.scrollWidth === el.clientWidth));
        await check("锁定宽度").focus();
        await p.keyboard.press("ArrowRight");
        assert(await check("锁定高度").evaluate(el => el === document.activeElement));
        await p.keyboard.press("ArrowDown");
        assert(await check("锁定水平位置").evaluate(el => el === document.activeElement));
        await lock.getByRole("button", { name:"固定菜单" }).click();
        const width = await editStyle(check("锁定宽度"), "arrange");
        assert(width.protection.width);
        const both = await editStyle(check("锁定高度"), "arrange");
        assert(both.protection.width && both.protection.height);
        assert.equal(await check("锁定高度").getAttribute("aria-checked"), "true");
        await snap("lock-options");
        const reset = await editStyle(lock.getByRole("menuitem", {name:"取消所有保护"}), "arrange");
        assert(!reset.protection);
        assert(await lock.isVisible());
        await lock.getByRole("button", { name:"取消固定" }).click();
        await lock.waitFor({ state:"detached" });
        assert.deepEqual((await revertStyle()).protection, both.protection);
        assert.deepEqual((await revertStyle()).protection, width.protection);
        assert(!(await revertStyle()).protection);
        console.log("锁定清单、键盘、固定、连续设置、清除与逐步撤销通过", lockBounds);
      }
      const flip = await arrangement("翻转");
      assert.equal((await flip.boundingBox()).width, 196);
      assert.equal((await flip.boundingBox()).height, 90);
      const flipped = p.waitForResponse((r) => r.url().endsWith("/arrange"));
      await flip.getByRole("menuitem", { name: "水平翻转" }).click();
      await flipped;
      assert((await call("scene_get", { zoom: 1 })).items[0].flip_h);
      const undoFlip = p.waitForResponse((r) => r.url().endsWith("/undo"));
      await button("撤销").click();
      await undoFlip;
      const rotation = await arrangement("旋转");
      assert.equal((await rotation.boundingBox()).width, 340);
      assert.equal((await rotation.boundingBox()).height, 90);
      const dial = await rotation.getByRole("slider", { name: "角度盘" }).boundingBox();
      const cx = dial.x + dial.width / 2,
        cy = dial.y + dial.height / 2;
      await p.mouse.move(cx, cy - 9);
      await p.mouse.down();
      await p.mouse.move(cx + 9, cy, { steps: 6 });
      const rot = p.waitForResponse((r) => r.url().endsWith("/arrange"));
      await p.mouse.up();
      await rot;
      const angled = await call("scene_get", { zoom: 1 });
      assert.equal(angled.items[0].rotation, 90);
      assert.equal(angled.history.undo.length, 2);
      await p.keyboard.press("Escape");
      const undoRot = p.waitForResponse((r) => r.url().endsWith("/undo"));
      await button("撤销").click();
      await undoRot;
      assert.equal((await call("scene_get", { zoom: 1 })).items[0].rotation, 0);
      const position = await arrangement("位置");
      const orderBox = await position.boundingBox();
      assert.deepEqual([orderBox.width,orderBox.height],[132,165]);
      assert.deepEqual(await position.getByRole("menuitem").allTextContents(),["置于顶层","置于底层","上移一层","下移一层"]);
      assert.equal(await position.locator("button[role=menuitem]:disabled").count(), 4);
      await p.keyboard.press("Escape");
      const size = await arrangement("大小");
      const sizeBox = await size.boundingBox();
      assert.equal(sizeBox.width, 290);
      assert.equal(sizeBox.height, 366);
      const unit = size.getByRole("combobox", { name: "单位" });
      const digits = size.getByRole("combobox", { name: "精确度" });
      assert.equal(await unit.inputValue(), "mm");
      await unit.selectOption("in");
      await digits.selectOption("3");
      await size.getByRole("checkbox", { name: "记住选择" }).check();
      const widthField = size.getByRole("textbox", { name: "宽度" });
      await widthField.fill("2.125");
      await widthField.press("Escape");
      await size.waitFor({ state: "detached" });
      assert.equal((await call("scene_get", { zoom: 1 })).history.undo.length, 1);
      await arrangement("大小");
      assert.equal(await unit.inputValue(), "in");
      assert.equal(await digits.inputValue(), "3");
      await widthField.fill("2.125");
      const resized = p.waitForResponse((r) => r.url().endsWith("/arrange"));
      await widthField.press("Enter");
      await resized;
      const measured = await call("scene_get", { zoom: 1 });
      assert.equal(measured.items[0].width, 153);
      assert.equal(measured.history.undo.length, 2);
      await button("矩形").click();
      await figures.nth(1).waitFor();
      await p.setViewportSize({width:1100,height:700});
      await arrangement("位置");
      assert.equal(await position.locator("button[role=menuitem]:disabled").count(), 2);
      for (const name of ["置于顶层","置于底层","上移一层","下移一层"]) {
        assert(await position.getByText(name,{exact:true}).isVisible(),name);
      }
      const beforeOrder = (await call("scene_get",{zoom:1})).items.map(it=>it.id);
      const sentBack = p.waitForResponse(r=>r.url().endsWith("/arrange"));
      await position.getByText("置于底层",{exact:true}).click();
      await sentBack;
      assert.deepEqual((await call("scene_get",{zoom:1})).items.map(it=>it.id),[...beforeOrder].reverse());
      const undoOrder = p.waitForResponse(r=>r.url().endsWith("/undo"));
      await button("撤销").click();
      await undoOrder;
      assert.deepEqual((await call("scene_get",{zoom:1})).items.map(it=>it.id),beforeOrder);
      await p.setViewportSize({width:1454,height:902});
      await p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
      await p.waitForFunction(
        () => document.querySelectorAll("[data-canvas=page] g[data-element-id]").length === 2,
      );
      const align = await arrangement("对齐");
      assert.equal((await align.boundingBox()).width, 184);
      assert.equal((await align.boundingBox()).height, 400);
      assert.equal(await align.getByRole("menuitem").count(), 14);
      const gap = align.getByRole("textbox", { name: "横向间距" });
      await gap.fill("12.7");
      const spaced = p.waitForResponse((r) => r.url().endsWith("/arrange"));
      await gap.press("Enter");
      await spaced;
      const changedGap = await call("scene_get", { zoom: 1 });
      assert(Math.abs(changedGap.selection.horizontal_gap - 36) < 0.000001);
      assert.equal(changedGap.history.undo.length, 4);
      await button("撤销").click();
      await button("撤销").click();
      await figures.nth(1).waitFor({ state: "detached" });
      const undoSize = p.waitForResponse((r) => r.url().endsWith("/undo"));
      await button("撤销").click();
      await undoSize;
      await clearDrawing();
      console.log("排列菜单、选区方向、单位与间距通过");
      await button("矩形").click();
      const item = paper.locator("g[data-element-id]").first();
      await item.waitFor();
      const orig = (await call("scene_get", { zoom: 1 })).items[0];
      {
        const gallery = p.locator(".gallery-track").first();
        const turn = async (label, offset) => {
          await button(label).click();
          await p.waitForFunction(x => Math.abs(document.querySelector(".gallery-track").scrollLeft - x) < 1, offset);
        };
        for (const width of [1100,1280,1320,1360,1400,1420,1454]) {
          await p.setViewportSize({width,height:800});
          const count = width < 1280 ? 3 : Math.min(7,4+Math.floor((width-1280)/40));
          const visible = await gallery.evaluate(el => {
            const box = el.getBoundingClientRect();
            return Array.from(el.children, child => child.getBoundingClientRect())
              .filter(r => r.right > box.left && r.left < box.right)
              .map(r => r.left >= box.left + 3 && r.right <= box.right - 3);
          });
          assert.deepEqual(visible,Array(count).fill(true), "缩略块和选中框要完整可见 " + width);
          if (width === 1280 || width === 1454) {
            await gallery.evaluate(el => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => {
              el.scrollLeft = 0;
              requestAnimationFrame(() => resolve());
            }))));
            const span = count*40;
            for (let x=span; x<27*40; x+=span) {
              await turn("下一组快速样式", Math.min(x,(27-count)*40));
              if (x >= (27-count)*40) break;
            }
            // WebKit 的滚动位置先更新，按钮在随后的 scroll 事件中同步。
            await button("下一组快速样式").and(p.locator(":disabled")).waitFor();
            assert(await button("下一组快速样式").isDisabled());
            for(let x=(27-2*count)*40;;x-=span){
              await turn("上一组快速样式",Math.max(0,x));
              if(x<=0) break;
            }
            await button("上一组快速样式").and(p.locator(":disabled")).waitFor();
            assert(await button("上一组快速样式").isDisabled());
          }
        }
        await p.setViewportSize({width:1454,height:902});
      }
      {
        const tip=p.getByRole("tooltip");
        await button("位置").hover();
        await tip.waitFor();
        assert.equal((await tip.boundingBox()).width,264);
        assert((await tip.innerText()).includes("上一层"));
        await snap("ribbon-hint");
        await p.keyboard.press("Escape");
        await tip.waitFor({state:"detached"});
        assert(await button("填充").isEnabled());
        await button("替换形状").hover();
        await tip.waitFor();
        const edge=await tip.boundingBox();
        assert(edge.x+edge.width<=1454-8);
        await button("填充：更多选项").hover();
        await tip.waitFor();
        await button("填充：更多选项").click();
        await tip.waitFor({state:"detached"});
        await p.keyboard.press("Escape");
      }
      const expandStyles = button("更多快速样式");
      const libraryMenu = p.getByRole("menu",{ name:"更多快速样式" });
      await expandStyles.click();
      await libraryMenu.waitFor();
      assert.equal(await libraryMenu.getByRole("group",{name:"推荐样式"}).getByRole("button").count(),27);
      await button("推荐样式 1").focus();
      await p.keyboard.press("ArrowDown");
      assert(await button("推荐样式 8").evaluate(el=>el===document.activeElement));
      await p.keyboard.press("Escape");
      assert(await expandStyles.evaluate(el=>el===document.activeElement));
      await expandStyles.click();
      const pastel = await editStyle(button("推荐样式 2"));
      assert.equal(pastel.fill_tone.percent,80);
      await libraryMenu.waitFor({state:"detached"});
      await expandStyles.click();
      await button("保存当前样式").click();
      const firstSaved = button("我的样式 1");
      await firstSaved.waitFor();
      assert.equal(await firstSaved.getAttribute("aria-pressed"),"true");
      await snap("expanded-styles");
      await p.keyboard.press("Escape");
      assert.equal((await revertStyle()).fill,orig.fill);
      await p.setViewportSize({width:1100,height:420});
      await expandStyles.click();
      await firstSaved.waitFor();
      await p.waitForFunction(()=>{
        const box=document.querySelector('[role="menu"][aria-label="更多快速样式"]')?.getBoundingClientRect();
        return box && box.bottom<=window.innerHeight-8;
      },null,{timeout:2000});
      const libBox=await libraryMenu.boundingBox();
      console.log("小窗样式库",libBox);
      assert(libBox.x>=8 && libBox.y>=8 && libBox.x+libBox.width<=1092 && libBox.y+libBox.height<=412);
      const applied = await editStyle(firstSaved);
      assert.equal(applied.fill,pastel.fill);
      assert.deepEqual(applied.fill_tone,pastel.fill_tone);
      await p.setViewportSize({width:1454,height:902});
      await expandStyles.click();
      await button("管理样式").click();
      await button("移除样式 1").click();
      await button("管理样式").waitFor({state:"detached"});
      assert.equal((await call("saved_styles",{kind:"list"})).shape.length,0);
      await p.keyboard.press("Escape");
      assert.equal((await revertStyle()).fill,orig.fill);
      console.log("展开快速样式、亮度、保存、重开、应用、移除和撤销通过");
      const shadowPopup=p.getByRole("menu",{name:"阴影",exact:true});
      await button("阴影：更多选项").click();
      assert.equal((await shadowPopup.boundingBox()).width,248);
      await button("固定菜单").click();
      await button("内阴影 · 右下阴影").focus();
      await p.keyboard.press("ArrowRight");
      assert(await button("内阴影 · 左下阴影").evaluate(el=>el===document.activeElement));
      const inner=await editStyle(button("内阴影 · 左下阴影"));
      assert.equal(inner.shadow.shadow_kind,"inner");
      assert.equal(inner.shadow.offset_x,-3);
      await snap("shadow-menu");
      const cast=await editStyle(button("透视阴影 · 大阴影"));
      assert.equal(cast.shadow.shadow_kind,"perspective");
      assert.equal((await revertStyle()).shadow.shadow_kind,"inner");
      assert.equal((await revertStyle()).shadow,null);
      await button("取消固定").click();
      const fill = await paletteMenu("填充");
      await snap("palette");
      {
        const orange = fill.locator("[data-palette-chip]").nth(29);
        const result = await editStyle(orange);
        assert.deepEqual(result.fill_tone, {base:"#ff9900",percent:80});
        assert.equal(result.fill,"#ffebcc");
        await paletteMenu("填充");
        assert.equal(await orange.getAttribute("aria-pressed"),"true");
        await snap("orange-tone");
        await p.keyboard.press("Escape");
        assert.equal((await revertStyle()).fill,orig.fill);
        await paletteMenu("填充");
      }
      await button("固定菜单").click();
      const initialBox = await fill.boundingBox();
      await p.mouse.move(initialBox.x + 18, initialBox.y + 16);
      await p.mouse.down();
      await p.mouse.move(initialBox.x - 82, initialBox.y + 66, { steps: 4 });
      await p.mouse.up();
      assert.equal((await fill.boundingBox()).x, initialBox.x - 100);
      assert.equal((await fill.boundingBox()).y, initialBox.y + 50);
      {
        const tab = name=>p.getByRole("tab",{name,exact:true}).click();
        const fixed=await fill.boundingBox();
        assert.equal(await p.evaluate(()=>window.getSelection()?.toString()),"");
        await tab("设计");
        assert(await fill.isVisible());
        assert.deepEqual(await fill.boundingBox(),fixed);
        await snap("pin-design");
        await button("最小化功能区").click();
        assert(await fill.isVisible());
        assert.equal(await p.getByRole("tabpanel").count(),0);
        await button("展开功能区").click();
        await tab("开始");
        const pinnedLine=await paletteMenu("线条");
        await pinnedLine.getByRole("button",{name:"固定菜单"}).click();
        const isInFront=async(a,b)=>Number(await a.evaluate(el=>getComputedStyle(el).zIndex))>Number(await b.evaluate(el=>getComputedStyle(el).zIndex));
        assert(await isInFront(pinnedLine,fill));
        await fill.click({position:{x:12,y:15}});
        assert(await isInFront(fill,pinnedLine));
        await snap("pin-overlap");
        const red=fill.getByRole("group",{name:"标准颜色"}).getByRole("button",{name:"#c00000",exact:true});
        assert.equal((await editStyle(red)).fill,"#c00000");
        assert.equal(await pinnedLine.getByRole("group",{name:"最近使用颜色"}).getByRole("button").first().getAttribute("title"),"#c00000");
        await revertStyle();
        await pinnedLine.getByRole("button",{name:"取消固定"}).click();
        await pinnedLine.waitFor({state:"detached"});
        await tab("视图");
        assert(await fill.isVisible());
        await fill.getByText("更多颜色",{exact:true}).click();
        const picker=p.getByRole("dialog",{name:"更多颜色"});
        await picker.waitFor();
        await picker.getByRole("button",{name:"取消"}).click();
        await p.setViewportSize({width:1100,height:440});
        await p.waitForFunction(()=>{
          const box=document.querySelector("[data-pinned]")?.getBoundingClientRect();
          return box && box.right<=window.innerWidth-8 && box.bottom<=window.innerHeight-8;
        });
        const resized=await fill.boundingBox();
        assert(resized.x+resized.width<=1092 && resized.y+resized.height<=432);
        await p.setViewportSize({width:1454,height:902});
        await p.waitForFunction(initial=>{
          const box=document.querySelector("[data-pinned]")?.getBoundingClientRect();
          return box && box.x===initial.x && box.y===initial.y;
        },fixed,{timeout:2000});
        assert.deepEqual(await fill.boundingBox(),fixed);
      }
      const standard = fill.getByRole("group", { name: "标准颜色" });
      const blue = standard.getByRole("button", { name: "#0070c0" });
      assert.equal((await editStyle(blue)).fill, "#0070c0");
      assert.equal((await revertStyle()).fill, orig.fill);
      assert(await fill.isVisible());
      await button("取消固定").click();
      await fill.waitFor({ state: "detached" });
      await p.getByRole("tab",{name:"开始",exact:true}).click();
      await p.setViewportSize({ width: 1100, height: 540 });
      const line = await paletteMenu("线条");
      const lineBounds=await line.boundingBox();
      assert(lineBounds.y>=110 && lineBounds.y+lineBounds.height<=532);
      const branch = (name) => line.getByRole("menuitem", { name, exact: true });
      await branch("粗细").focus();
      await p.keyboard.press("Enter");
      await p.waitForFunction(() => document.activeElement?.closest("[data-cascade]") != null);
      assert.equal(await p.locator(":focus").getAttribute("aria-pressed"), "true");
      const widthInput = line.locator("[data-cascade] input");
      await widthInput.focus();
      await branch("虚线").hover();
      await widthInput.waitFor({state:"detached"});
      assert(await branch("虚线").evaluate(el => el === document.activeElement));
      const unavailable = branch("箭头");
      assert(await unavailable.isDisabled());
      const disabledRect=await unavailable.boundingBox();
      await p.mouse.move(disabledRect.x+16,disabledRect.y+12);
      await line.locator("[data-cascade]").waitFor({state:"detached"});
      await branch("粗细").hover();
      await widthInput.focus();
      await p.mouse.move(8,8);
      await p.waitForTimeout(225);
      assert(await widthInput.evaluate(el => el === document.activeElement));
      await p.keyboard.press("ArrowLeft");
      assert(await widthInput.evaluate(el => el === document.activeElement));
      await p.keyboard.press("Escape");
      assert(await branch("粗细").evaluate(el => el === document.activeElement));
      await branch("粗细").hover();
      const weight = button("3 pt");
      await weight.waitFor();
      const sub = await line.locator("[data-cascade]").boundingBox();
      assert(sub.x < (await line.boundingBox()).x);
      await snap("palette-line");
      {
        const start=await branch("粗细").boundingBox();
        const aim=await weight.boundingBox();
        const targetX=aim.x+aim.width-10;
        const targetY=aim.y+aim.height/2;
        await p.mouse.move(targetX,targetY,{steps:14});
        assert(await weight.isVisible(),"向左移动到线宽子菜单时保留粗细列表");
        await p.mouse.move(start.x+start.width/2,start.y+start.height/2);
        const crossX=start.x+start.width/2+(targetX-start.x-start.width/2)*0.8;
        // 矮窗的 3pt 位于父行上方。第二次明确朝子层底部走，并确认确实经过虚线行。
        const crossY=start.y+start.height/2+(sub.y+sub.height-10-start.y-start.height/2)*0.8;
        const dashRow=await branch("虚线").boundingBox();
        assert(crossY>dashRow.y && crossY<dashRow.y+dashRow.height);
        await p.mouse.move(crossX,crossY);
        assert(await weight.isVisible(),"朝左下子层经过虚线行时保持父项");
        await weight.waitFor({state:"hidden"});
        assert.equal(await branch("虚线").getAttribute("aria-expanded"),"true");
        await branch("粗细").hover();
      }
      await weight.hover();
      assert.equal((await editStyle(weight)).stroke_width, 3);
      assert.equal((await revertStyle()).stroke_width, orig.stroke_width);
      await p.setViewportSize({ width: 1454, height: 902 });
      await paletteMenu("线条");
      const dash = branch("虚线");
      await dash.focus();
      await p.keyboard.press("ArrowRight");
      const subItems = line.locator("[data-cascade] button");
      await p.waitForFunction(() => document.activeElement?.closest("[data-cascade]") != null);
      await p.keyboard.press("ArrowUp");
      assert(await subItems.last().evaluate((el) => el === document.activeElement));
      await p.keyboard.press("Escape");
      assert(await dash.evaluate((el) => el === document.activeElement));
      await p.keyboard.press("ArrowRight");
      assert.equal((await editStyle(subItems.nth(1))).dash, "dash");
      assert.equal((await revertStyle()).dash, orig.dash);
      const rightStrip = p.locator("nav.w-right-strip");
      const rightButton = (name) => rightStrip.getByRole("button", { name, exact: true });
      for (const [name, id, width] of [["样式","style",238],["属性","properties",361],["幻灯片","slides",238],["操作指南","guide",399]]) {
        const entry = rightButton(name);
        if (await entry.getAttribute("aria-pressed") !== "true") await entry.click();
        const pane = p.locator('[data-editor-panel="' + id + '"]');
        await pane.waitFor();
        assert.equal((await pane.boundingBox()).width, width);
        assert.equal(await rightStrip.locator('[aria-pressed="true"]').count(), 1);
        await entry.click();
        await pane.waitFor({state:"hidden"});
        assert.equal(await rightStrip.locator('[aria-pressed="true"]').count(), 0);
        await rightButton("展开面板").click();
        await pane.waitFor();
      }
      await paletteMenu("填充");
      await fill.getByText("填充选项…").click();
      await rightButton("收起面板").click();
      await rightButton("展开面板").click();
      await p.locator('[data-editor-panel="style"] [data-style-tab="fill"]').waitFor();
      const stylePanel = p
        .locator("aside")
        .filter({ has: p.getByRole("group", { name: "填充类型" }) });
      await stylePanel.waitFor();
      assert.equal((await stylePanel.boundingBox()).width, 238);
      assert.equal(
        await stylePanel.getByRole("group", { name: "填充类型" }).getByRole("button").count(),
        6,
      );
      const colorButton = stylePanel.getByRole("button", { name: "颜色", exact: true });
      assert.equal((await colorButton.boundingBox()).width,64);
      await snap("panel-solid");
      const grid = p.getByRole("menu",{name:"颜色",exact:true});
      await colorButton.click();
      await grid.waitFor();
      await p.keyboard.press("Escape");
      assert(await colorButton.evaluate(el=>el===document.activeElement));
      await colorButton.click();
      {
        const shade = grid.locator("[data-palette-chip]").nth(29);
        assert.deepEqual((await editStyle(shade)).fill_tone,{base:"#ff9900",percent:80});
        assert.equal(await stylePanel.getByRole("slider",{name:"亮度"}).inputValue(),"80");
        await revertStyle();
        await colorButton.click();
      }
      const chosenColor = grid.getByRole("group",{name:"标准颜色"}).getByRole("button",{name:"#0070c0"});
      assert.equal((await editStyle(chosenColor)).fill,"#0070c0");
      await grid.waitFor({state:"detached"});
      for (const label of ["亮度","透明度"]) {
        const range = stylePanel.getByRole("slider",{name:label});
        const box = await range.boundingBox();
        assert.equal(box.width,110);
        await p.mouse.move(box.x+box.width/2,box.y+2);
        await p.mouse.down();
        await p.mouse.move(box.x+box.width*0.8,box.y+2,{steps:10});
        const reply = p.waitForResponse(r=>r.url().endsWith("/element_style_set"));
        await p.mouse.up();
        assert.equal((await reply).status(),200);
        const item = (await call("scene_get",{zoom:1})).items[0];
        if(label==="亮度") {
          assert.notEqual(item.fill,"#0070c0");
          assert.equal(item.fill_tone.base,"#0070c0");
          assert(item.fill_tone.percent>50);
          await p.waitForFunction(amount=>document.querySelector('input[type="range"][aria-label="亮度"]')?.value===String(amount),item.fill_tone.percent);
        }
        else assert(item.fill_opacity<0.3);
        const restored=await revertStyle();
        assert.equal(restored.fill,"#0070c0");
        assert.equal(restored.fill_opacity,orig.fill_opacity);
      }
      assert.equal((await revertStyle()).fill, orig.fill);
      assert((await editStyle(button("单色渐变填充"))).gradient);
      await snap("style-panel");
      assert.deepEqual(
        await stylePanel.evaluate((el) =>
          [el, ...el.querySelectorAll("*")]
            .filter(
              (c) =>
                c.clientWidth > 0 &&
                c.scrollWidth > c.clientWidth + 2 &&
                getComputedStyle(c).overflowX === "auto",
            )
            .map((c) => [c.className, c.clientWidth, c.scrollWidth]),
        ),
        [],
      );
      assert.equal((await revertStyle()).gradient, null);
      await stylePanel.getByRole("tab",{name:"线条",exact:true}).click();
      const linePanel=p.locator("aside").filter({has:p.getByRole("group",{name:"线头样式"})});
      assert.equal((await editStyle(linePanel.getByRole("button",{name:"方头"}))).line_cap,"square");
      await item.locator('path[stroke-linecap="square"]').first().waitFor();
      await snap("panel-line");
      assert.equal((await revertStyle()).line_cap,undefined);
      const doubled=await editStyle(linePanel.getByRole("button",{name:"双线",exact:true}));
      assert.equal(doubled.compound,"double");
      assert(doubled.stroke_outline);
      const shaded=await editStyle(linePanel.getByRole("button",{name:"渐变线",exact:true}));
      assert.equal(shaded.stroke_gradient.angle,0);
      await item.locator('path[fill-rule="evenodd"][fill^="url(#canvas-ink-"]').first().waitFor();
      assert.equal((await revertStyle()).stroke_gradient,undefined);
      assert.equal((await revertStyle()).compound,undefined);
      const lineKinds = linePanel.getByRole("group", {name: "线条", exact: true});
      assert.deepEqual(await lineKinds.getByRole("button").allTextContents(),
        ["无线条","实线","渐变线","单色渐变线"]);
      const mono = await editStyle(lineKinds.getByRole("button",{name:"单色渐变线"}));
      assert.equal(mono.stroke_width, orig.stroke_width);
      assert(mono.stroke_gradient);
      const indicator = p.locator(".style-tools [data-split]").nth(1).locator("[data-color-bar]");
      const bar = await indicator.boundingBox();
      const body = await paints.nth(1).boundingBox();
      assert.equal(bar.height, 3);
      assert(bar.y >= body.y && bar.y + bar.height <= body.y + body.height);
      const solid = await editStyle(lineKinds.getByRole("button",{name:"实线",exact:true}));
      assert.equal(solid.stroke_gradient, undefined);
      assert.deepEqual((await revertStyle()).stroke_gradient, mono.stroke_gradient);
      assert.equal((await revertStyle()).stroke_gradient, undefined);
      const transparency=linePanel.getByRole("slider",{name:"透明度"});
      for (const [key,opacity] of [["End",0],["Home",1]]) {
        const reply=p.waitForResponse(r=>r.url().endsWith("/element_style_set"));
        await transparency.press(key);
        await reply;
        assert.equal((await call("scene_get",{zoom:1})).items[0].stroke_opacity,opacity);
      }
      await revertStyle();
      await revertStyle();
      await linePanel.getByRole("tab",{name:"阴影",exact:true}).click();
      const shadowPanel=p.locator('[data-style-tab="shadow"]');
      const xOffset=shadowPanel.getByRole("slider",{name:"X 偏移"});
      assert(await xOffset.isDisabled());
      const presetShadow = await editStyle(shadowPanel.getByRole("button",{name:"右下阴影",exact:true}));
      const shadowChange=p.waitForResponse(r=>r.url().endsWith("/element_style_set"));
      await xOffset.press("Home");
      assert.equal((await (await shadowChange).json()).items[0].shadow.offset_x,-200);
      assert.deepEqual((await revertStyle()).shadow,presetShadow.shadow);
      assert.deepEqual((await revertStyle()).shadow,orig.shadow);
      await p.locator('[data-editor-panel="style"]').getByRole("tab",{name:"填充",exact:true}).click();
      console.log("色板、图钉、线条二级菜单、面板与撤销通过");

      for (const [width, height] of [
        [1100, 700],
        [1280, 800],
        [1390, 900],
        [1420, 900],
        [1440, 900],
        [1454, 902],
      ]) {
        await p.setViewportSize({ width, height });
        const dims = await p
          .getByRole("tabpanel")
          .first()
          .evaluate((el) => [
            el.clientWidth,
            el.scrollWidth,
            ...Array.from(el.children, (c) => c.clientWidth),
          ]);
        console.log(width, dims);
        await snap("editor" + width);
        assert.equal(dims[0], dims[1], "开始区应完整显示");
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width);
        for (const tab of await p
          .getByRole("tablist")
          .filter({ has: p.getByRole("tab", { name: "开始", exact: true }) })
          .getByRole("tab")
          .all()) {
          assert(await tab.evaluate((el) => getComputedStyle(el).whiteSpace === "nowrap"));
        }
      }
      await p.evaluate(
        () =>
          new Promise((resolve) =>
            requestAnimationFrame(() =>
              requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
            ),
          ),
      );
      await p.waitForFunction(
        () => document.querySelector("[data-canvas-viewport]").clientWidth > 700,
      );
      const start = await item.boundingBox();
      const before = (await call("scene_get", { zoom: 1 })).items[0].x;
      const x = start.x + start.width / 2,
        y = start.y + start.height / 2;
      const end = p.waitForResponse((r) => r.url().endsWith("/gesture_end"));
      await p.mouse.move(x, y);
      await p.mouse.down();
      await p.mouse.move(x + 92, y + 42, { steps: 8 });
      await p.mouse.up();
      await p.waitForFunction(
        (x) =>
          document.querySelector("[data-canvas=page] g[data-element-id]").getBoundingClientRect()
            .x >
          x + 70,
        start.x,
      );
      await end;
      await button("撤销").click();
      assert.equal((await call("scene_get", { zoom: 1 })).items[0].x, before);
      await p.waitForFunction(
        (x) =>
          Math.abs(
            document.querySelector("[data-canvas=page] g[data-element-id]").getBoundingClientRect()
              .x - x,
          ) < 2,
        start.x,
      );
      await p.getByRole("tab", { name: "设计", exact: true }).click();
      await button("背景图片").click();
      const choices = p.getByRole("menu").locator("button");
      assert.deepEqual(await choices.allTextContents(), [
        "选择图片…",
        "拉伸铺满",
        "平铺",
        "居中",
        "移除背景图",
      ]);
      assert.deepEqual(
        await choices.evaluateAll((nodes) =>
          nodes.map((b) => b.disabled || b.getAttribute("aria-disabled") === "true"),
        ),
        [false, true, true, true, true],
      );
      await p.keyboard.press("Escape");
      assert(await button("背景图片").evaluate((el) => el === document.activeElement));
      await button("背景图片").click();
      const choose = p.waitForEvent("filechooser");
      await choices.first().click();
      await (
        await choose
      ).setFiles({
        name: "background.png",
        mimeType: "image/png",
        buffer: Buffer.from(
          "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
          "base64",
        ),
      });
      const bg = paper.locator("[data-page-background]");
      await bg.waitFor();
      await button("背景图片").click();
      assert.equal(await choices.filter({ visible: true }).count(), 5);
      await choices.nth(2).click();
      await bg.locator("pattern image").waitFor({ state: "attached" });
      await button("背景图片").click();
      await choices.last().click();
      await bg.waitFor({ state: "detached" });
      await snap("design");
      {
        const startScene = await call("scene_get",{zoom:1});
        const designMenu = async (name) => {
          await button(name).click();
          const m=p.getByRole("menu",{name,exact:true});
          assert.equal((await m.boundingBox()).width,248);
          return m;
        };
        const lineMenu = await designMenu("连接线");
        const presets = lineMenu.getByRole("menuitemradio");
        assert.equal(await presets.count(),12);
        assert.equal(await presets.first().getAttribute("aria-checked"),"true");
        await snap("design-lines");
        await lineMenu.getByRole("button",{name:"固定菜单"}).click();
        const dashed=presets.nth(10);
        await dashed.click();
        await p.waitForFunction(()=>document.querySelectorAll("[data-pinned] [role=menuitemradio]")[10]?.getAttribute("aria-checked")==="true");
        await button("取消固定").click();
        const fontMenu = await designMenu("文本");
        const options=fontMenu.getByRole("menuitemradio");
        await options.nth(1).waitFor();
        const nextFont=await options.nth(1).getAttribute("aria-label");
        await snap("design-fonts");
        await fontMenu.getByRole("searchbox").fill(nextFont);
        await p.keyboard.press("Enter");
        await fontMenu.waitFor({state:"detached"});
        const refreshed = await call("scene_get",{zoom:1});
        assert.deepEqual(refreshed.items,startScene.items);
        assert.deepEqual(refreshed.selection,startScene.selection);
        assert.deepEqual(refreshed.history,startScene.history);
        assert.equal(refreshed.text_defaults.font_family,nextFont);
        assert.deepEqual(refreshed.connector_defaults,{kind:"curved",width:1.5,dash:"dash",end_arrow:"open"});
        await p.reload();
        await button("订单处理流程").waitFor();
        await button("新建").click();
        await paper.waitFor();
        await button("连接线").click();
        const line=(await draw(550,350,140,60)).items.at(-1);
        assert.deepEqual([line.connector_kind,line.stroke_width,line.dash,line.end_arrow],["curved",1.5,"dash","open"]);
        await p.keyboard.press("Enter");
        await p.locator("[data-canvas-viewport] [contenteditable=true]").waitFor();
        await p.keyboard.insertText("沿线标注");
        const labelCommit=p.waitForResponse(r=>r.url().endsWith("/text_commit"));
        await p.keyboard.press("Escape");
        await labelCommit;
        await button("文本在路径上").click();
        const labelOption = p.getByRole("menuitemradio",{name:"路径上方"});
        const applyLabel=p.waitForResponse(r=>r.url().endsWith("/text_style_set"));
        await labelOption.click();
        await applyLabel;
        await figures.first().locator("g[transform*=rotate] text").nth(3).waitFor();
        const glyphs=(await call("scene_get",{zoom:1})).items[0].text;
        assert.equal(glyphs.map(g=>g.content).join(""),"沿线标注");
        assert(glyphs.some(g=>Math.abs(g.rotation)>1));
        // 在屏幕坐标里核对每个字在线段的上方，防止把位移和局部旋转的顺序颠倒。
        const offsets=await figures.first().locator("text").evaluateAll(nodes=>nodes.map(node=>{
          const box=node.getBoundingClientRect();
          const x=box.x+box.width/2, y=box.y+box.height/2;
          return (y-350)-(x-550)*60/140;
        }));
        assert(offsets.length===4 && offsets.every(d=>d<0 && d>-24),JSON.stringify(offsets));
        assert((await call("export_svg",{})).includes('<g transform="rotate('));
        await button("文本在路径上").click();
        assert.equal(await labelOption.getAttribute("aria-checked"),"true");
        await snap("path111");
        await p.keyboard.press("Escape");
        await button("撤销").click();
        await figures.first().locator("g[transform*=rotate] text").first().waitFor({state:"detached"});
        await (await open("连接线")).getByText("连接线",{exact:true}).click();
        assert.equal((await draw(550,460,140,60)).items.at(-1).connector_kind,"orthogonal");
        await button("文本").click();
        await p.mouse.move(540,360);
        await p.mouse.down();
        await p.mouse.move(715,420,{steps:6});
        await p.mouse.up();
        await p.locator("[data-canvas-viewport] [contenteditable=true]").waitFor();
        await p.keyboard.insertText("字体样例");
        const commit=p.waitForResponse(r=>r.url().endsWith("/text_commit"));
        await p.keyboard.press("Escape");
        await commit;
        await figures.nth(2).waitFor();
        assert.equal((await call("scene_get",{zoom:1})).items.at(-1).text_style.font_family,nextFont);
        console.log("设计默认样式、重载、画线和新建文字验证通过");
      }
      assert.deepEqual(errors, []);
      console.log("浏览器验证通过");
    } finally {
      await browser.close();
    }
  }, join(dir, "stencils"));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
