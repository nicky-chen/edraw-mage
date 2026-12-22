import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { chromium } from "playwright-core";
import { useSvgFixture, withBridge } from "./bridge.mjs";

const browser = await chromium.launch({ channel: process.env.EM_BROWSER ?? "chrome" });
try {
  await withBridge(":memory:", async (call, url) => {
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1454, height: 902 } });
    p.setDefaultTimeout(6000);
    const b = (name, parent = p) => parent.getByRole("button", { name, exact: true }).first();
    const secret = "临时-" + randomUUID();
    let sent = false;
    p.on("request", (req) => {
      if (req.postData()?.includes(secret)) sent = true;
    });
    await useSvgFixture(call);
    await p.goto(url);
    await b("订单处理流程").click();
    await p.locator("[data-element-id]").first().waitFor();
    const before = await call("scene_get", { zoom: 1 });
    await p.getByRole("tab", { name: "高级" }).click();
    const dialog = p.getByRole("dialog");
    const input = dialog.getByLabel("密码", { exact: true });
    async function save(check) {
      await b("文件加密").click();
      await input.fill(secret);
      const confirm = dialog.getByLabel("确认密码");
      if (check) {
        await confirm.fill("wrong");
        await b("保存加密副本").click();
        await dialog.getByText("两次输入的密码不一致。").waitFor();
      }
      await confirm.fill(secret);
      const download = p.waitForEvent("download");
      await b("保存加密副本").click();
      const file = await download;
      await dialog.waitFor({ state: "detached" });
      assert(file.suggestedFilename().endsWith("-protected.emage"));
      return readFileSync(await file.path());
    }
    const first = await save(true);
    const second = await save(false);
    assert.notDeepEqual(first, second);
    assert.equal(first.subarray(0, 8).toString(), "EMAGE01!");
    const damaged = Buffer.from(first);
    damaged[damaged.length - 1] ^= 1;
    for (const [buffer, password] of [
      [damaged, secret],
      [first, randomUUID()],
      [second, secret],
    ]) {
      await p
        .locator('input[accept=".emage,.drawio,.xml"]')
        .setInputFiles({ name: "private.emage", mimeType: "application/octet-stream", buffer });
      await input.fill(password);
      await b("打开加密副本", dialog).click();
      if (buffer !== second) {
        await dialog.getByText("密码错误或文件已损坏。").waitFor();
        assert.equal((await call("scene_get", { zoom: 1 })).doc.id, before.doc.id);
        await b("取消", dialog).click();
      }
      await dialog.waitFor({ state: "detached" });
    }
    const copy = await call("scene_get", { zoom: 1 });
    assert.notEqual(before.doc.id, copy.doc.id);
    assert.deepEqual(
      before.items.map((i) => i.raw_text),
      copy.items.map((i) => i.raw_text),
    );
    assert(!sent);
    console.log("加密副本、密文差异、密码确认、错误密码、文件损坏、重新打开和原文保留通过");
  });
} finally {
  await browser.close();
}
