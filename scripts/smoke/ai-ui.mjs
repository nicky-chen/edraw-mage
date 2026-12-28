import { useSvgFixture } from "./bridge.mjs";
import { launchSmokeBrowser } from "./browser.mjs";
import { join } from "node:path";
import assert from "node:assert/strict";
export async function exercise(origin, url, call, png) {
  const browser = await launchSmokeBrowser();
  const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.setDefaultTimeout(5000);
  const b = (name) => p.getByRole("button", { name, exact: true }).first();
  const ai = p.locator("[data-local-ai]");
  const snap = async (name) => {
    if (process.env.EM_SHOTS)
      await p.screenshot({ path: join(process.env.EM_SHOTS, name + ".png") });
  };
  try {
    await useSvgFixture(call);
    await p.goto(origin);
    await p.getByRole("tab", { name: "首页", exact: true }).click();
    await p.getByRole("navigation").getByRole("button", { name: "AI", exact: true }).click();
    await ai.getByRole("heading", { name: "智能模板推荐" }).waitFor();
    assert.equal(await p.getByRole("search").count(), 0);
    assert.equal(await ai.getByRole("button", { name: "发送", exact: true }).isDisabled(), true);
    const composer = ai.locator(".ai-composer");
    const frame = await composer.boundingBox();
    console.log("AI 主区", frame);
    assert.equal(frame.width, 860);
    assert.equal(frame.height, 183);
    assert(Math.abs(frame.y - 270) < 4);
    await ai.getByRole("button", { name: "电商系统架构图", exact: true }).waitFor();
    await snap("ai-landing130");
    await b("流程图").click();
    await b("移除流程图").waitFor();
    assert.match(await ai.locator("textarea").getAttribute("placeholder"), /葡萄酒/);
    assert(await ai.locator("textarea").evaluate((el) => el === document.activeElement));
    await ai.locator("textarea").fill("stream-test");
    await b("发送").click();
    await ai.locator("[data-ai-stream]").waitFor();
    assert.match(await ai.locator("[data-ai-stream]").innerText(), /申请/);
    await ai.locator("[data-ai-stream]").waitFor({ state: "detached" });
    await ai.getByRole("img", { name: "生成预览" }).waitFor();
    // 自动整理过的回答：结果下面一条提示，悬停能看到整理了什么
    await b("新对话").click();
    await b("流程图").click();
    await b("移除流程图").waitFor();
    await ai.locator("textarea").fill("tidy-me");
    await b("发送").click();
    const note = ai.getByText(/已自动整理/);
    await note.waitFor();
    assert.match(await note.getAttribute("title"), /end → end_/);
    await ai.getByRole("img", { name: "生成预览" }).waitFor();
    await b("新对话").click();
    await b("流程图").click();
    await b("移除流程图").waitFor();
    await ai.locator("textarea").fill("draft");
    await b("流程图").click();
    await b("移除流程图").waitFor({ state: "detached" });
    assert.equal(await ai.locator("textarea").inputValue(), "draft");
    await b("更多图示制作").click();
    await snap("ai-more130");
    await p.getByRole("menuitem", { name: "时间线" }).click();
    await b("移除时间线").waitFor();
    await b("房屋平面图").click();
    await b("图片比例").click();
    const menu = ai.getByRole("menu", { name: "图片比例" });
    await menu.getByRole("menuitemradio", { name: "16:9" }).click();
    await menu.getByRole("menuitemradio", { name: /^高清/ }).click();
    assert(await menu.getByRole("menuitemradio", { name: /^高清/ })
      .evaluate(el => document.activeElement === el));
    await snap("ai-ratios130");
    await p.keyboard.press("Escape");
    await menu.waitFor({ state: "hidden" });
    assert(await b("图片比例").evaluate(el => document.activeElement === el));
    await b("科研绘图").click();
    assert.match(await b("图片比例").innerText(), /16:9/);
    await b("流程图").click();
    await b("房屋平面图").click();
    assert.match(await b("图片比例").innerText(), /智能比例/);
    await b("图片比例").click();
    await menu.getByRole("menuitemradio", { name: "16:9" }).click();
    await menu.getByRole("menuitemradio", { name: /^高清/ }).click();
    await p.keyboard.press("Escape");
    await ai.locator("textarea").fill("garden");
    const sent = p.waitForRequest(
      (r) => r.url().includes("local_ai") && r.postData()?.includes("garden"),
    );
    await b("发送").click();
    const payload = (await sent).postData();
    assert(payload.includes("1536x864") && payload.includes("房屋平面图"));
    await ai.getByRole("img", { name: "生成预览" }).waitFor();
    await b("新对话").click();
    await ai.getByRole("searchbox").fill("xyz-unknown");
    await ai.getByText("没有匹配的模板").waitFor();
    await p.getByRole("navigation").getByRole("button", { name: "首页", exact: true }).click();
    await p.getByRole("search").waitFor();
    await p.getByRole("main").getByRole("button", { name: "AI", exact: true }).click();
    await ai.locator("textarea").waitFor();
    await p.setViewportSize({ width: 1280, height: 720 });
    await b("UML时序图").waitFor();
    await b("生物医疗图").waitFor();
    assert((await ai.getByRole("heading", { name: "智能模板推荐" }).boundingBox()).y < 670);
    await snap("ai-1280");
    await p.setViewportSize({ width: 975, height: 720 });
    await b("UML时序图").waitFor({ state: "hidden" });
    await b("更多图示制作").click();
    await ai.getByRole("menuitem", { name: "UML时序图" }).click();
    await b("移除UML时序图").click();
    await snap("ai-narrow130");
    assert(await p.getByRole("main").evaluate((el) => el.scrollWidth <= el.clientWidth));
    await b("房屋平面图").click();
    await p.getByRole("main").evaluate((el) => (el.scrollTop = 320));
    await b("图片比例").click();
    const popup = await menu.boundingBox();
    const bounds = await p.getByRole("main").boundingBox();
    assert(popup.y >= bounds.y && popup.y + popup.height <= bounds.y + bounds.height);
    assert(popup.x >= bounds.x && popup.x + popup.width <= bounds.x + bounds.width);
    await p.keyboard.press("Escape");
    await b("移除房屋平面图").click();
    await p.getByRole("main").evaluate((el) => (el.scrollTop = 0));
    await p.setViewportSize({ width: 1454, height: 902 });
    await b("UML时序图").waitFor();
    await ai.locator("textarea").fill("order review");
    await b("local-test").click();
    const dialog = p.getByRole("dialog");
    assert.equal(await dialog.getByLabel("文字服务地址").inputValue(), url);
    await b("保存并测试连接").click();
    await p.getByText("已连接，可在模型栏选择").waitFor();
    await snap("ai-config");
    await dialog.getByRole("button", { name: "关闭" }).click();
    await snap("ai-home");
    assert.equal((await composer.boundingBox()).y, frame.y);
    assert.equal(await ai.locator("textarea").inputValue(), "order review");
    await ai.getByRole("button", { name: "发送", exact: true }).click();
    await b("新建文档并插入").click();
    await p.locator("[data-canvas=page] g[data-element-id]").nth(2).waitFor();
    await p.getByRole("tab", { name: "AI", exact: true }).click();
    await b("图示制作").click();
    assert.equal((await ai.boundingBox()).width, 399);
    await ai.locator("textarea").fill("slow");
    await ai.getByRole("button", { name: "发送", exact: true }).click();
    await b("停止生成").click();
    const stable = await call("scene_get", { zoom: 1 });
    await ai.locator("textarea").fill("retry-timeout");
    await ai.getByRole("button", { name: "发送", exact: true }).click();
    await ai.locator("[data-ai-stream]").getByText("unfinished").waitFor();
    await ai.getByText(/本地模型响应超时/).waitFor();
    assert.equal(await ai.locator("textarea").inputValue(), "retry-timeout");
    assert.equal(await ai.locator("[data-ai-stream]").count(), 0);
    await ai.getByRole("button", { name: "重试", exact: true }).click();
    await b("应用到当前页").waitFor();
    const preview = await call("scene_get", { zoom: 1 });
    assert.deepEqual(preview.items, stable.items);
    assert.deepEqual(preview.history, stable.history);
    await ai.locator("textarea").fill("order review");
    await ai.getByRole("button", { name: "发送", exact: true }).click();
    await b("应用到当前页").waitFor();
    await snap("ai-editor");
    await b("应用到当前页").click();
    await p.locator("[data-canvas=page] g[data-element-id]").nth(5).waitFor();
    await b("撤销").click();
    await p.locator("[data-canvas=page] g[data-element-id]").nth(5).waitFor({ state: "detached" });
    assert.equal((await call("scene_get", { zoom: 1 })).items.length, 3);
    const before = await call("scene_get", { zoom: 1 });
    await b("一键整理").click();
    const layout = p.getByRole("dialog", { name: "自动布局" });
    await layout.getByRole("button", { name: "横向树形" }).click();
    await layout.getByRole("img").waitFor();
    await snap("layout");
    const coords = (s) => s.items.filter((i) => i.kind !== "connector").map((i) => [i.x, i.y]);
    assert.deepEqual(coords(await call("scene_get", { zoom: 1 })), coords(before));
    const arranged = p.waitForResponse((r) => r.url().endsWith("/arrange"));
    await layout.getByRole("button", { name: "应用" }).click();
    await arranged;
    const after = await call("scene_get", { zoom: 1 });
    assert.notDeepEqual(coords(after), coords(before));
    const undo = p.waitForResponse((r) => r.url().endsWith("/undo"));
    await b("撤销").click();
    await undo;
    assert.deepEqual(coords(await call("scene_get", { zoom: 1 })), coords(before));
    await p.getByRole("tab", { name: "插入", exact: true }).click();
    await b("图片更多选项").click();
    await snap("image-menu");
    await p.getByRole("menuitem", { name: "AI 图片生成" }).click();
    await ai.getByLabel("图片尺寸").selectOption("1536x1024");
    await ai.locator("textarea").fill("garden");
    await ai.getByRole("button", { name: "发送", exact: true }).click();
    await ai.locator("img").waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).items.length, before.items.length);
    await snap("image-preview");
    await b("应用到当前页").click();
    const generated = p.locator("[data-canvas=page] g[data-element-id]").nth(before.items.length);
    await generated.waitFor();
    assert.equal((await call("scene_get", { zoom: 1 })).items.at(-1).kind, "image");
    await b("撤销").click();
    await generated.waitFor({ state: "detached" });
    console.log("图片下拉、本机模型生成、预览、应用与撤销通过");
    await b("公式").click();
    const formula = p.getByRole("dialog", { name: "公式编辑器" });
    const editor = formula.getByRole("textbox", { name: "公式输入" });
    await editor.fill("a+b");
    const pick = p.waitForEvent("filechooser");
    await b("图片公式提取").click();
    await (
      await pick
    ).setFiles({ name: "formula.png", mimeType: "image/png", buffer: Buffer.from(png, "base64") });
    await b("使用识别结果").waitFor();
    assert.equal(await editor.inputValue(), "a+b");
    await b("使用识别结果").click();
    assert.equal(await editor.inputValue(), "x^2+y^2");
    await formula.getByRole("img", { name: "公式预览" }).waitFor();
    await formula.getByRole("button", { name: "取消" }).click();
    assert.deepEqual(coords(await call("scene_get", { zoom: 1 })), coords(before));
    console.log("本机视觉模型提取公式、确认前保留输入、预览与取消通过");
    await p.getByRole("tab", { name: "AI", exact: true }).click();
    await b("图片文字提取").click();
    const sendOcr = ai.getByRole("button", { name: "发送", exact: true });
    assert(await sendOcr.isDisabled());
    const supply = async (button) => {
      const picking = p.waitForEvent("filechooser");
      await b(button).click();
      await (
        await picking
      ).setFiles({
        name: "ocr.png",
        mimeType: "image/png",
        buffer: Buffer.from(png, "base64"),
      });
      await ai.getByRole("img", { name: "待识别图片" }).waitFor();
    };
    await supply("选择待识别图片");
    await b("放大图片").click();
    await ai.getByText("125%").waitFor();
    await b("适应窗口").click();
    await ai.getByText("100%").waitFor();
    await supply("替换图片");
    await b("移除附件").click();
    await b("选择待识别图片").waitFor();
    await supply("选择待识别图片");
    await sendOcr.click();
    const review = ai.getByRole("textbox", { name: "校订识别文字" });
    assert.equal(await review.inputValue(), "识别文字");
    await review.fill("  ");
    assert.equal(await ai.getByRole("button", { name: "应用到当前页" }).count(), 0);
    await b("恢复识别原文").click();
    assert.equal(await review.inputValue(), "识别文字");
    await review.fill("校订第一行\n第二行");
    const actionBounds = await b("应用到当前页").boundingBox();
    assert(actionBounds.y + actionBounds.height <= 870);
    await snap("ai-review133");
    assert.deepEqual(coords(await call("scene_get", { zoom: 1 })), coords(before));
    const pasted = p.waitForResponse(
      (r) => r.url().endsWith("/local_ai") && r.request().postData().includes("corrected_text"),
    );
    await b("应用到当前页").click();
    await pasted;
    const lines = await call("scene_get", { zoom: 1 });
    assert.deepEqual(
      lines.items.slice(-2).map((it) => it.raw_text),
      ["校订第一行", "第二行"],
    );
    const undoText = p.waitForResponse((r) => r.url().endsWith("/undo"));
    await b("撤销").click();
    await undoText;
    assert.deepEqual(coords(await call("scene_get", { zoom: 1 })), coords(before));
    console.log("独立选图、缩放、替换、校订、恢复、写回和一步撤销通过");
    assert.deepEqual(errors, []);
  } catch (e) {
    await snap("ai-failure");
    console.log(
      errors,
      await p
        .locator("body")
        .innerText()
        .then((s) => s.slice(-340)),
    );
    throw e;
  } finally {
    await browser.close();
  }
}
