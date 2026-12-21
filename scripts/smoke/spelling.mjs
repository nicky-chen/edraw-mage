import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { withBridge } from "./bridge.mjs";
const root = mkdtempSync(join(tmpdir(), "em-spell-"));
const db = join(root, "spell.db");
const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(db, async (call, url) => {
    await call("doc_new", {});
    const page = await call("text_insert", { x: 180, y: 170, width: 480, height: 55, zoom: 1 });
    const id = page.selection.ids[0];
    const content = "✅ 中文 helo zxqterm zxqterm zxqtail";
    await call("text_commit", { id, content, zoom: 1 });
    const p = await browser.newPage({ locale: "zh-CN" });
    p.setDefaultTimeout(10000);
    const outside = [];
    p.on("request", (r) => {
      if (!r.url().startsWith(url) && /^https?:/.test(r.url())) outside.push(r.url());
    });
    await p.goto(url);
    await p.getByRole("tab", { name: "未命名文档", exact: true }).click();
    await p.getByRole("tab", { name: "高级", exact: true }).click();
    await p.getByRole("button", { name: "拼写检查", exact: true }).click();
    const dialog = p.getByRole("dialog", { name: "拼写检查" });
    const click = (name) => dialog.getByRole("button", { name, exact: true }).click();
    const word = dialog.locator("strong");
    const done = dialog.getByText("检查完成，没有待处理的词。");
    const verify = async (expected) => {
      await word.or(dialog.getByRole("alert")).waitFor();
      assert.equal(await word.or(dialog.getByRole("alert")).innerText(), expected);
    };
    for (const lang of ["en-gb", "de", "es", "fr", "it", "en"]) {
      await dialog.getByRole("combobox").selectOption(lang);
      await click("开始");
      await word.or(dialog.getByRole("alert")).waitFor();
      assert.ok(await word.isVisible(), lang);
      if (lang !== "en") await click("停止");
    }
    await verify("helo");
    await click("hello");
    if (process.env.EM_SHOTS)
      await p.screenshot({ path: join(process.env.EM_SHOTS, "workspace-spell.png") });
    await click("接受");
    await dialog.getByText("剩余 3 处").waitFor();
    await verify("zxqterm");
    await click("忽略一次");
    await dialog.getByText("剩余 2 处").waitFor();
    await click("添加到词典");
    await dialog.getByText("剩余 1 处").waitFor();
    await verify("zxqtail");
    await dialog.getByLabel("编辑文本").fill("world");
    await click("接受");
    await done.waitFor();
    await click("开始");
    await done.waitFor();
    const find = async (query) =>
      (await call("text_find", { query, case_sensitive: true, whole_word: false })).length;
    assert.equal(await find("✅ 中文 hello zxqterm zxqterm world"), 1);
    await click("关闭");
    for (let i = 0; i < 2; i++) {
      const undone = p.waitForResponse((r) => r.url().endsWith("/undo"));
      await p.getByRole("button", { name: "撤销", exact: true }).click();
      await undone;
    }
    assert.equal(await find(content), 1);
    assert.deepEqual(outside, []);
    await p.close();
  });
  await withBridge(db, async (call) => {
    assert.deepEqual((await call("app_settings_get", {})).dictionary, [["en", "zxqterm"]]);
  });
  console.log("六种离线词典、建议、跳过、词条跨重启、Unicode 定位、连续替换与撤销通过");
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
