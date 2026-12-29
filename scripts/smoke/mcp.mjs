// 第 9 批「内置 MCP」：起联调桥后直接 POST /mcp 走 JSON-RPC 2.0（initialize / tools/list / tools/call），
// 确认工具能落文档与导出 SVG、通知得到 202、未知方法/工具按协议报错，别的路径仍 404。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-mcp-"));
const db = join(root, "test.db");

async function rpc(url, payload) {
  const res = await fetch(url + "/mcp", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

try {
  await withBridge(db, async (call, url) => {
    // initialize
    const init = await rpc(url, {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2024-11-05",
        capabilities: {},
        clientInfo: { name: "smoke", version: "1" },
      },
    });
    assert.equal(init.status, 200);
    assert.equal(init.body.result.protocolVersion, "2024-11-05");
    assert.equal(init.body.result.serverInfo.name, "edraw-mage");
    assert.ok(init.body.result.capabilities.tools);
    // 通知（没有 id）：202 空体
    const notified = await rpc(url, { jsonrpc: "2.0", method: "notifications/initialized" });
    assert.equal(notified.status, 202);
    assert.equal(notified.body, null);
    // tools/list
    const list = await rpc(url, { jsonrpc: "2.0", id: 2, method: "tools/list" });
    const names = list.body.result.tools.map((tool) => tool.name);
    for (const name of [
      "doc_new",
      "doc_list",
      "mermaid_insert",
      "outline_insert",
      "page_switch",
      "scene_get",
      "export_svg",
    ]) {
      assert.ok(names.includes(name), "缺少工具 " + name);
    }
    // 新建文档 → 插入 Mermaid → 读场景 → 导出 SVG
    const created = await rpc(url, {
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "doc_new", arguments: { title: "MCP 冒烟" } },
    });
    assert.equal(created.body.result.isError, false);
    const doc = JSON.parse(created.body.result.content[0].text);
    assert.equal(doc.doc.title, "MCP 冒烟");
    const inserted = await rpc(url, {
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "mermaid_insert",
        arguments: { code: "flowchart TD\n  a[开始] --> b[结束]" },
      },
    });
    assert.equal(inserted.body.result.isError, false, inserted.body.result.content[0].text);
    const report = JSON.parse(inserted.body.result.content[0].text);
    assert.ok(report.item_count >= 3, "图落到了当前页");
    const scene = await rpc(url, {
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "scene_get", arguments: {} },
    });
    assert.equal(scene.body.result.isError, false);
    const full = JSON.parse(scene.body.result.content[0].text);
    assert.ok(full.items.length >= 3);
    assert.ok(full.items.some((item) => item.raw_text === "开始"));
    const outline = await rpc(url, {
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "outline_insert", arguments: { text: "项目\n  需求\n  设计" } },
    });
    assert.equal(outline.body.result.isError, false);
    await call("page", { action: { kind: "add" }, zoom: 1 });
    const switched = await rpc(url, {
      jsonrpc: "2.0",
      id: 7,
      method: "tools/call",
      params: { name: "page_switch", arguments: { index: 1 } },
    });
    assert.equal(switched.body.result.isError, false);
    assert.equal(JSON.parse(switched.body.result.content[0].text).page.index, 1);
    const svg = await rpc(url, {
      jsonrpc: "2.0",
      id: 8,
      method: "tools/call",
      params: { name: "export_svg", arguments: { page: 0 } },
    });
    assert.equal(svg.body.result.isError, false);
    assert.ok(svg.body.result.content[0].text.includes("<svg"));
    // 工具执行错误是 isError:true 的结果；未知方法 / 工具是 JSON-RPC 错误
    const bad = await rpc(url, {
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: { name: "mermaid_insert", arguments: { code: "flowchart TD\n  a -> b" } },
    });
    assert.equal(bad.body.result.isError, true);
    const unknownTool = await rpc(url, {
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: { name: "nope", arguments: {} },
    });
    assert.equal(unknownTool.body.error.code, -32602);
    const unknownMethod = await rpc(url, { jsonrpc: "2.0", id: 11, method: "nope" });
    assert.equal(unknownMethod.body.error.code, -32601);
    // 其它路径仍是 404（/ipc 还活着）
    const missing = await fetch(url + "/mcp/nope");
    assert.equal(missing.status, 404);
    const listDocs = await call("doc_list", {});
    assert.ok(Array.isArray(listDocs) && listDocs.some((entry) => entry.title === "MCP 冒烟"));
    console.log(
      "mcp 通过：JSON-RPC initialize / tools/list / tools/call、错误分类、202 通知与其它路径 404",
    );
  });
} finally {
  rmSync(root, { recursive: true, force: true });
}
