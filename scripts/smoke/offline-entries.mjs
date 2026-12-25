// 独立走主按钮、同名下拉和文件菜单，避免把快捷访问栏的成功算作文件菜单的证据。
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { launchSmokeBrowser } from "./browser.mjs";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await launchSmokeBrowser();
try {
  await withBridge(
    ":memory:",
    async (call, url) => {
      await useSvgFixture(call);
      const run = (cmd, req = {}) => call(cmd, { ...req, zoom: 1 });
      const doc = await run("doc_new", { title: "入口复查" });
      const x = doc.page.width / 2,
        y = doc.page.height / 2;
      await run("element_insert", {
        x: x - 40,
        y: y - 20,
        width: 80,
        height: 40,
        shape: "rectangle",
        exact: true,
      });
      await run("selection_set", { ids: [] });
      const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
      p.setDefaultTimeout(6500);
      const errors = [];
      p.on("pageerror", (e) => errors.push(e.message));
      await p.goto(url);
      await p.locator('[data-doc-id="' + doc.doc.id + '"]').click();
      const paper = p.locator("[data-canvas=page]");
      await paper.waitFor();
      const role = (type, name, root = p) => root.getByRole(type, { name, exact: true }).first();
      const click = (name, root) => role("button", name, root).click();
      const choose = (name) => role("menuitem", name).click();
      const act = async (cmd, fn) => {
        const [r] = await Promise.all([
          p.waitForResponse((r) => r.url().endsWith("/ipc/" + cmd)),
          fn(),
        ]);
        assert(r.ok(), await r.text());
        await p.evaluate(
          () =>
            new Promise((done) =>
              requestAnimationFrame(() => requestAnimationFrame(() => done(true))),
            ),
        );
        return r.json();
      };
      const original = await run("scene_get");
      const readonly = async (fn) => {
        const before = await run("scene_get");
        await fn();
        const after = await run("scene_get");
        for (const k of ["page", "items", "selection", "history"])
          assert.deepEqual(after[k], before[k], k);
      };
      const undo = async (changed) => {
        assert.equal(changed.history.undo.length, original.history.undo.length + 1);
        const restored = await act("undo", () => click("撤销"));
        assert.deepEqual(restored.items, original.items);
        assert.deepEqual(restored.page, original.page);
      };
      const closeDialog = async (name) => {
        const dialog = role("dialog", name);
        await dialog.waitFor();
        await p.waitForFunction(() => document.activeElement.closest("[role=dialog]") !== null);
        await dialog.focus();
        await p.keyboard.press("Shift+Tab");
        const last = await p.evaluate(() => document.activeElement.outerHTML.slice(0, 120));
        assert(
          await dialog.evaluate(
            (el) => el.contains(document.activeElement) && el !== document.activeElement,
          ),
        );
        await p.keyboard.press("Tab");
        assert(
          await role("button", "关闭", dialog).evaluate((el) => el === document.activeElement),
          last,
        );
        await p.keyboard.press("Escape");
        await dialog.waitFor({ state: "hidden" });
        await p.waitForFunction(
          () =>
            document.activeElement !== document.body &&
            !document.activeElement.closest("[role=dialog]"),
        );
      };
      const select = async () => {
        await p.locator("[data-canvas-viewport]").focus();
        await p.keyboard.press(process.platform === "darwin" ? "Meta+a" : "Control+a");
        await p
          .locator(
            "[data-ribbon-tab] [aria-label=替换形状]:enabled, [data-ribbon-tab] [aria-label=连接点工具]:enabled",
          )
          .first()
          .waitFor();
      };
      await select();
      await click("替换形状");
      const changed = await act("arrange", () => click("椭圆", role("menu", "替换形状")));
      assert.equal(changed.items[0].shape, "ellipse");
      await undo(changed);
      console.log("60 换形 OK");
      await role("tab", "插入").click();
      const insert = p.locator("[data-ribbon-tab=insert]");
      const glyph = async (char) => {
        await click("字体符号", insert);
        await click(char, role("menu", "字体符号"));
      };
      const tick = await act("text_insert", () => glyph("✓"));
      assert.equal(tick.items.at(-1).raw_text, "✓");
      await undo(tick);
      const restored = await act("redo", () => click("重做"));
      assert.deepEqual(restored.items, tick.items);
      await undo(restored);
      console.log("80 独立字符 OK");
      for (const menu of [false, true]) {
        if (menu) await click("图片更多选项", insert);
        const [picker] = await Promise.all([
          p.waitForEvent("filechooser"),
          menu ? choose("本地图片") : click("图片", insert),
        ]);
        const image = await act("image_insert", () => picker.setFiles("src-tauri/icons/32x32.png"));
        assert.equal(image.items.at(-1).kind, "image");
        await undo(image);
        console.log(menu ? 66 : 65, "本地图片 OK");
      }
      await readonly(async () => {
        await click("图片更多选项", insert);
        await choose("AI 图片生成");
        const panel = p.locator("[data-local-ai]");
        await panel.locator("strong").first().waitFor();
        assert.equal(await panel.locator("strong").first().textContent(), "图片生成");
        await click("关闭", panel);
        await panel.waitFor({ state: "hidden" });
        for (const [name, pane] of [
          ["模板", "template"],
          ["图表", "chart"],
        ]) {
          await click(name, insert);
          await p.locator("[data-pane=" + pane + "]").waitFor();
          await p.keyboard.press("Tab");
          assert(await p.evaluate(() => document.activeElement !== document.body));
        }
      });
      console.log("68–70 生成任务、模板和图表 OK");
      for (const [name, label, kind] of [
        ["容器", "容器", "container"],
        ["形状", "椭圆", "ellipse"],
      ]) {
        await click(name, insert);
        const s = await act("element_insert", () => click(label, role("menu", name)));
        assert.equal(s.items.at(-1).shape, kind);
        await undo(s);
        console.log(name, "OK");
      }
      await role("tab", "符号").click();
      await readonly(async () => {
        await click("预定义库");
        await closeDialog("添加符号库");
      });
      console.log("127 预定义库 OK");
      await select();
      const center = await paper.evaluate(
        (el, coords) => {
          const pt = new DOMPoint(...coords).matrixTransform(el.getScreenCTM());
          return [pt.x, pt.y];
        },
        [x, y],
      );
      await click("文本工具");
      await p.mouse.click(...center);
      const edit = role("textbox", "文字编辑");
      await edit.fill("Text");
      for (let i = 0; i < 4; i++) await p.keyboard.press("ArrowLeft");
      await p.keyboard.press("Shift+ArrowRight");
      assert.equal(await p.evaluate(() => getSelection().toString()), "T");
      await role("tab", "插入").click();
      await glyph("✓");
      assert.equal(await edit.innerText(), "✓ext");
      const label = await act("text_commit", () => p.keyboard.press("Escape"));
      assert.equal(label.items.at(-1).raw_text, "✓ext");
      assert.equal(label.items.at(-1).kind, "text");
      const blank = await act("undo", () => click("撤销"));
      assert(!blank.items.at(-1).raw_text);
      await undo(blank);
      console.log("140 文本工具 OK");
      await role("tab", "符号").click();
      for (const menu of [false, true]) {
        await select();
        if (menu) {
          await click("连接点工具更多选项");
          await choose("连接点工具");
        } else await click("连接点工具");
        const point = await paper.evaluate(
          (el, coords) => {
            const pt = new DOMPoint(...coords).matrixTransform(el.getScreenCTM());
            return [pt.x, pt.y];
          },
          [x, y],
        );
        const s = await act("ports_edit", () => p.mouse.click(...point));
        assert.equal(s.custom_ports.length, 1);
        await undo(s);
        await click("选择", p.locator("[data-ribbon-tab=symbols]"));
        console.log(menu ? 147 : 144, "连接点 OK");
      }
      await readonly(async () => {
        await click("文件");
        await choose("打开");
        await role("dialog", "打开").getByTitle("入口复查").waitFor();
        await closeDialog("打开");
      });
      console.log("165 打开 OK");
      for (const name of ["保存", "另存为"]) {
        await readonly(async () => {
          await click("文件");
          const [dl] = await Promise.all([p.waitForEvent("download"), choose(name)]);
          assert(dl.suggestedFilename().endsWith(".emage"));
          assert.equal(readFileSync(await dl.path()).readUInt32LE(0), 0x04034b50);
        });
        console.log(name, "OK");
      }
      await readonly(async () => {
        await click("文件");
        await choose("Mermaid绘图");
        await closeDialog("Mermaid绘图");
      });
      console.log("167 代码绘图 OK");
      for (const [name, ext] of [
        ["导出为图片", "png"],
        ["导出为PDF", "pdf"],
        ["导出为更多格式", "svg"],
      ]) {
        await readonly(async () => {
          await click("文件");
          if (ext !== "pdf") {
            await choose(name);
            if (ext === "svg") await choose("SVG/EMF");
          }
          const [file] = await Promise.all([
            p.waitForEvent("download"),
            ext === "pdf" ? choose(name) : click("导出", p.getByRole("dialog")),
          ]);
          assert(file.suggestedFilename().endsWith("." + ext));
          const data = readFileSync(await file.path());
          if (ext === "png") assert.equal(data.readUInt32BE(), 0x89504e47);
          else if (ext === "pdf") assert.equal(data.toString("ascii", 0, 5), "%PDF-");
          else assert.match(data.toString(), /<svg /);
        });
        console.log(name, "OK");
      }
      await readonly(async () => {
        await p.evaluate(() => {
          window.print = () => {
            window.printed = document.querySelectorAll("[data-print-page]").length;
            window.dispatchEvent(new Event("afterprint"));
          };
        });
        await click("文件");
        await choose("打印");
        await click("打印", p.getByRole("dialog", {name:"打印"}));
        await p.waitForFunction(() => window.printed === 1);
      });
      console.log("173 打印 OK");
      assert.deepEqual(errors, []);
      await p.close();
    },
    undefined,
    90000,
  );
} finally {
  await browser.close();
}
