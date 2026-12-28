import assert from "node:assert/strict";
import { createServer } from "node:http";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { withBridge } from "./bridge.mjs";
const dir = mkdtempSync(join(tmpdir(), "em-ai-"));
const db = join(dir, "ai.db");
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
let lastPicture;
const chatAttempts = [];
let requests = 0;
let redirects = 0;
let attempts = 0;
let retryBody;
let connectionClosed = false;
const server = createServer(async (req, res) => {
  const bytes = [];
  for await (const piece of req) bytes.push(piece);
  const body = Buffer.concat(bytes).toString();
  requests++;
  if (req.url === "/redirect-target") redirects++;
  if (body.includes("redirect-local")) return res.writeHead(307, { Location: "/redirect-target" }).end();
  if (body.includes("retry-timeout")) {
    if (++attempts === 1) {
      retryBody = body;
      res.once("close", () => { connectionClosed = !res.writableEnded; });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write('data: {"choices":[{"delta":{"content":"unfinished"}}]}\n\n');
      await delay(4100);
      if (!res.destroyed) res.end("data: [DONE]\n\n");
      return;
    }
    assert.deepEqual(JSON.parse(body), JSON.parse(retryBody));
  }
  if (req.url.includes("/images/")) lastPicture = { path: req.url, body };
  if (body.includes("json-only")) {
    const msg = JSON.parse(body);
    chatAttempts.push([msg.stream, req.headers.authorization === "Bearer temporary-test-token"]);
    if (body.includes("unrelated")) return res.writeHead(400).end("upstream model unavailable");
    if (body.includes("unauthorized"))
      return res.writeHead(401).end("streaming requires authorization");
    if (body.includes("cut-short"))
      return res.end(
        JSON.stringify({
          choices: [{ finish_reason: "length", message: { content: "flowchart TD\n A-->B" } }],
        }),
      );
    if (msg.stream)
      return res.writeHead(422).end('{"error":{"param":"stream","message":"unsupported"}}');
  }
  const json = (out) => res.setHeader("Content-Type", "application/json").end(JSON.stringify(out));
  // 被长度上限截断：第一段写到一半就停，续写（带 assistant 消息的第 4 条）接着写完
  if (body.includes("continue-me"))
    return json(
      JSON.parse(body).messages.length === 4
        ? { choices: [{ finish_reason: "stop", message: { content: "> B[确认]" } }] }
        : { choices: [{ finish_reason: "length", message: { content: "flowchart TD\n A[申请] --" } }] },
    );
  // 回修也改不好：还是那条悬着箭头的代码
  if (body.includes("could not be drawn") && JSON.parse(body).messages[1].content.includes("Code:\nflowchart TD\nA -->"))
    return json({ choices: [{ message: { content: "flowchart TD\nA -->" } }] });
  // 回修：第一次给的代码末尾悬着一截箭头，把问题列回去才改好
  if (body.includes("could not be drawn") && body.includes("B[确认] -->"))
    return json({ choices: [{ message: { content: "flowchart TD\n A[申请] --> B[确认] --> C[归档]" } }] });
  if (body.includes("fix-me"))
    return json({ choices: [{ message: { content: "flowchart TD\n A[申请] --> B[确认] -->" } }] });
  // 带着围栏、说明、指令、end 节点与新式写法的回答
  if (body.includes("tidy-me")) {
    const answer =
      "好的，流程图如下：\n\n```mermaid\n%%{init: {'theme':'base'}}%% flowchart LR\n  start[Start] --> end@{ shape: diamond, label: \"Done?\" }\n```\n\n希望有帮助！";
    return json({ choices: [{ message: { content: answer } }] });
  }
  // Agent：选区在一张 Mermaid 图里，请求里带着它的原文
  if (body.includes("regen-me")) {
    const user = JSON.parse(body).messages[1].content;
    assert(user.includes("Current diagram source (Mermaid)"), "应带上所选图的原文");
    assert(user.includes("flowchart TD\n  a[Start] --> b[Finish]"));
    return json({ choices: [{ message: { content: "flowchart TD\n  a[Start] --> b[Finish] --> c[Review]" } }] });
  }
  if (body.includes("stream-test")) {
    if (!JSON.parse(body).stream) return res.writeHead(400).end();
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    const chunk = (content) =>
      "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\r\n\r\n";
    res.write(chunk("flowchart TD\n A[申请]"));
    if (body.includes("truncated")) return res.end();
    await delay(600);
    res.end(chunk(" --> B[确认]") + "data: [DONE]\n\n");
    return;
  }
  if (body.includes("slow")) await delay(350);
  const answer =
    body.includes("LaTeX") && body.includes("image_url") && body.includes("vision")
      ? "$x^2+y^2$"
      : body.includes("invalid")
        ? "flowchart TD\nA -->"
        : body.includes("Rewrite")
          ? "修订版"
          : body.includes("Transcribe")
            ? "识别文字"
            : "flowchart TD\n A[审核] --> B[通过]";
  const out =
    req.url === "/v1/models"
      ? { data: [{ id: "local-test" }] }
      : req.url.includes("/images/")
        ? { data: [{ b64_json: png }] }
        : { choices: [{ message: { content: answer } }] };
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(out));
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const url = "http://127.0.0.1:" + server.address().port;
try {
  await withBridge(db, async (call, origin) => {
    const ai = (req) => call("local_ai", req);
    const cfg = await ai({ kind: "preferences" });
    const config = {
      ...cfg.config,
      timeout: 3,
      url,
      image_url: url,
      model: "local-test",
      edit_model: "edit",
      image_model: "img",
      vision_model: "vision",
    };
    assert.equal(
      (await ai({ kind: "configure", config: { ...config, url: "http://example.org" } })).reason,
      "address",
    );
    assert.equal((await ai({ kind: "configure", config: { ...config, timeout: 2 } })).reason, "timeout");
    assert.equal((await ai({ kind: "configure", config: { ...config, image_url: "https://example.org" } })).reason, "address");
    assert.equal((await ai({ kind: "start", task: "generate", prompt: "none", home: true })).reason, "model");
    assert.equal(requests, 0);
    assert.equal(
      (await ai({ kind: "configure", config, key: "temporary-test-token" })).has_key,
      true,
    );
    const start = async (task, prompt = "sample", home = false) => {
      const r = await ai({ kind: "start", task, prompt, home });
      assert.equal(r.kind, "pending");
      return r.id;
    };
    const poll = async (id) => {
      for (let i = 0; i < 250; i++) {
        const r = await ai({ kind: "poll", id });
        if (r.kind !== "pending") return r;
        await delay(20);
      }
      throw Error("AI timeout");
    };
    const apply = (id, new_document = false) => ai({ kind: "apply", id, new_document, zoom: 1 });
    const missing = { ...config, model: "", vision_model: "", edit_model: "" };
    await ai({ kind: "configure", config: missing });
    assert.equal((await poll(await start("agent", "none", true))).reason, "model");
    const picture = { kind: "start", prompt: "sample", home: true, attachment: "data:image/png;base64," + png };
    assert.equal((await ai({ ...picture, task: "generate" })).reason, "model");
    const noVision = await ai({ ...picture, task: "ocr" });
    assert.equal((await poll(noVision.id)).reason, "model");
    assert.equal(requests, 0);
    await ai({ kind: "configure", config });
    assert.equal((await poll(await start("probe"))).answer, "local-test");
    const redirect = await start("agent", "redirect-local", true);
    assert.equal((await poll(redirect)).kind, "failed");
    assert.equal(redirects, 0);
    assert.equal((await apply(redirect, true)).kind, "stopped");
    assert.deepEqual(await call("doc_list"), []);
    assert.deepEqual((await ai({ kind: "history" })).entries, []);
    const attached = {
      kind: "start",
      task: "generate",
      home: true,
      prompt: "garden",
      attachment: "data:image/png;base64," + png,
      size: "1152x2048",
    };
    assert.equal((await ai({ ...attached, size: "1153x2048" })).reason, "size");
    assert.equal((await ai({ ...attached, attachment: "broken" })).reason, "image");
    const edited = await ai(attached);
    assert.equal(edited.kind, "pending");
    assert.equal((await poll(edited.id)).kind, "ready");
    assert.equal(lastPicture.path, "/v1/images/edits");
    for (const [name, value] of [
      ["model", "edit"],
      ["size", attached.size],
    ]) {
      assert(lastPicture.body.includes('name="' + name + '"\r\n\r\n' + value));
    }
    assert(lastPicture.body.includes('name="image"') && lastPicture.body.includes("garden"));
    const generated = await ai({ ...attached, attachment: null });
    assert.equal((await poll(generated.id)).kind, "ready");
    assert.equal(lastPicture.path, "/v1/images/generations");
    assert.equal(JSON.parse(lastPicture.body).model, "img");
    assert.equal(JSON.parse(lastPicture.body).size, attached.size);
    const fallback = await start("diagram", "json-only", true);
    assert.equal((await poll(fallback)).diagram.preview.items.length, 3);
    assert.deepEqual(chatAttempts, [
      [true, true],
      [undefined, true],
    ]);
    for (const reason of ["unrelated", "unauthorized"]) {
      const count = chatAttempts.length;
      const denied = await start("diagram", "json-only " + reason, true);
      assert.equal((await poll(denied)).kind, "failed");
      assert.equal(chatAttempts.length, count + 1);
      assert.equal((await apply(denied, true)).kind, "stopped");
    }
    // 被长度上限截断：续写一次，模型又从头写了一遍（带着图类型声明）——不要
    {
      const count = chatAttempts.length;
      const denied = await start("diagram", "json-only cut-short", true);
      assert.equal((await poll(denied)).kind, "failed");
      assert.equal(chatAttempts.length, count + 2, "多发了一次续写");
      assert.equal((await apply(denied, true)).kind, "stopped");
    }
    // 续写接上了：两段拼成一张完整的图
    const joined = await start("diagram", "continue-me", true);
    assert.equal((await poll(joined)).diagram.preview.items.length, 3, "截断的续写接上了");
    // 解析出错：把问题交回模型回修一次，改好了就能预览
    const fixed = await start("diagram", "fix-me", true);
    assert.equal((await poll(fixed)).diagram.preview.items.length, 5, "回修之后能画了");
    // 围栏、说明、指令、end 节点、新式写法：进解析器之前自动整理好，并告诉界面整理了什么
    const tidied = await poll(await start("diagram", "tidy-me", true));
    assert.equal(tidied.diagram.issues.length, 0, JSON.stringify(tidied.diagram.issues));
    assert.equal(tidied.diagram.preview.items.length, 3);
    assert.equal(tidied.fixes.length, 4, JSON.stringify(tidied.fixes));
    assert(tidied.fixes.some((fix) => fix.includes("end → end_")), JSON.stringify(tidied.fixes));
    assert.equal(tidied.answer, "flowchart LR\n  start[Start] --> end_{\"Done?\"}");
    const draft = await start("diagram", "stream-test", true);
    let partial;
    for (let i = 0; i < 20 && !partial; i++) {
      await delay(15);
      partial = (await ai({ kind: "poll", id: draft })).partial;
    }
    assert.equal(partial, "flowchart TD\n A[申请]");
    assert.equal((await apply(draft, true)).kind, "stopped");
    assert.equal((await poll(draft)).diagram.preview.items.length, 3);
    const broken = await start("diagram", "stream-test truncated", true);
    assert.equal((await poll(broken)).kind, "failed");
    assert.equal((await apply(broken, true)).kind, "stopped");
    const id = await start("diagram", "order", true);
    assert.equal((await poll(id)).diagram.preview.items.length, 3);
    const corrected = (id, corrected_text, new_document = false) =>
      ai({ kind: "apply", id, new_document, zoom: 1, corrected_text });
    assert.equal((await corrected(id, "invalid override", true)).reason, "response");
    assert.equal((await apply(id, true)).scene.items.length, 3);
    assert.equal((await apply(id, true)).kind, "stopped");
    assert.equal((await call("undo", { zoom: 1 })).items.length, 0);
    await call("redo", { zoom: 1 });
    const late = await start("agent", "slow");
    const next = await call("doc_new", {});
    await poll(late);
    assert.equal((await apply(late)).reason, "conflict");
    const ocr = await ai({ ...attached, task: "ocr", home: false });
    assert.equal((await poll(ocr.id)).answer, "识别文字");
    assert.equal((await corrected(ocr.id, "   ", true)).reason, "response");
    assert.equal((await call("scene_get", { zoom: 1 })).doc.id, next.doc.id);
    await call("doc_new", {});
    assert.equal((await corrected(ocr.id, "late")).reason, "conflict");
    await call("doc_open", { id: next.doc.id, zoom: 1 });
    const canceled = await start("diagram", "slow");
    await ai({ kind: "stop", id: canceled });
    await delay(450);
    assert.equal((await poll(canceled)).kind, "stopped");
    // 回修一次还是坏的：问题给用户看，不入文档
    const bad = await start("diagram", "invalid");
    assert.equal((await poll(bad)).diagram.preview, null);
    assert.equal((await apply(bad)).kind, "stopped");
    assert.equal((await call("scene_get", { zoom: 1 })).items.length, 0);
    // Agent：选区在一张 Mermaid 图里，原文交给模型，结果原位重生成；两步撤销回到空页
    await call("mermaid_insert", { code: "flowchart TD\n  a[Start] --> b[Finish]", zoom: 1, replace: null, at: null });
    const agent = await poll(await start("agent", "regen-me"));
    assert.equal(agent.kind, "ready", JSON.stringify(agent).slice(0, 200));
    assert.equal((await apply(agent.id)).scene.items.length, 5, "三个节点两条线，原位重生成");
    assert.equal((await call("undo", { zoom: 1 })).items.length, 3);
    assert.equal((await call("undo", { zoom: 1 })).items.length, 0);
    const text = await call("clipboard_import", { text: "原文", zoom: 1 });
    assert(text.selection);
    const write = await start("rewrite");
    assert.equal((await poll(write)).original, "原文");
    assert.equal((await apply(write)).scene.doc.id, next.doc.id);
    assert(JSON.stringify(await call("undo", { zoom: 1 })).includes("原文"));
    for (const task of ["generate", "cutout", "erase", "enhance", "ocr", "help", "analyze"]) {
      const job = await start(task);
      const answer = await poll(job);
      assert.equal(answer.kind, "ready", task + JSON.stringify(answer).slice(0, 130));
      if (!["help", "analyze"].includes(task)) assert.equal((await apply(job)).kind, "applied");
    }
    const beforeTimeout = await call("scene_get", { zoom: 1 });
    const history = (await ai({ kind: "history" })).entries;
    const old = await start("agent", "slow");
    await ai({ kind: "configure", config });
    assert.equal((await poll(old)).kind, "stopped");
    assert.equal((await apply(old)).kind, "stopped");
    if (process.env.EM_AI_UI === "0") {
      const expired = await start("diagram", "retry-timeout");
      assert.equal((await poll(expired)).reason, "timeout");
      assert.equal((await apply(expired)).kind, "stopped");
      assert.deepEqual((await ai({ kind: "history" })).entries, history);
      assert.equal((await poll(await start("diagram", "retry-timeout"))).kind, "ready");
      assert.deepEqual((await call("scene_get", { zoom: 1 })).items, beforeTimeout.items);
      assert.deepEqual((await call("scene_get", { zoom: 1 })).history, beforeTimeout.history);
    }
    if (process.env.EM_AI_UI !== "0") {
      const { exercise } = await import("./ai-ui.mjs");
      await exercise(origin, url, call, png);
    }
    assert.equal(attempts, 2);
    assert(connectionClosed, "超时后应终止旧请求");
    assert.equal(redirects, 0);
  });
  assert(
    !execFileSync("sqlite3", [db, ".dump"], { encoding: "utf8" }).includes("temporary-test-token"),
  );
  await withBridge(db, async (call) => {
    const cfg = await call("local_ai", { kind: "preferences" });
    assert.equal(cfg.has_key, false);
    assert.equal(cfg.config.model, "local-test");
    assert((await call("local_ai", { kind: "history" })).entries.length > 0);
    assert.equal((await call("local_ai", { kind: "clear" })).entries.length, 0);
  });
  console.log("模拟本机模型、缺少能力、拒绝重定向、超时重试、取消、跨文档冲突、非法结果、十种模型任务、撤销、重启和凭据隔离通过");
} finally {
  server.closeAllConnections();
  server.close();
  rmSync(dir, { recursive: true, force: true });
}
