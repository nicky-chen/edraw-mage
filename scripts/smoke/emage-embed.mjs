// .emage 补齐与导出互通：导出的 SVG 内嵌源数据、经「导入」还原成新文档；没嵌的说清楚；
// PNG 的 tEXt 块也认；浏览器里把 .emage 拖进画布打开成文档，拖图片仍插成图片元素。
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launchSmokeBrowser } from "./browser.mjs";
import { withBridge } from "./bridge.mjs";

const root = mkdtempSync(join(tmpdir(), "em-emage-embed-"));
const db = join(root, "test.db");
const browser = await launchSmokeBrowser();
const zoom = 1;
/** 1×1 的 PNG。 */
const DOT =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

// 一个只有 IHDR、tEXt、IEND 的 PNG：前端导出 PNG 时补的就是这种块
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let k = 0; k < 8; k++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, "latin1"), Buffer.from(data)]);
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  body.copy(out, 4);
  out.writeUInt32BE(crc32(body), 8 + data.length);
  return out;
}
function pngWith(keyword, text) {
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0])),
    chunk(
      "tEXt",
      Buffer.concat([
        Buffer.from(keyword, "latin1"),
        Buffer.from([0]),
        Buffer.from(text, "latin1"),
      ]),
    ),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

try {
  await withBridge(db, async (call, url) => {
    // IPC：导出的 SVG 内嵌源数据，经「导入」还原。桥的 call(command, body) 已经把入参包成 { req }
    const doc = await call("doc_new_from_template", {
      template: "mind_plan",
      title: "拖放源",
      zoom,
    });
    const id = doc.doc.id;
    const archive = await call("project", { kind: "export", id });
    assert.equal(archive.kind, "file");
    assert.equal(Buffer.from(archive.data, "base64").subarray(0, 2).toString(), "PK", "工程是 ZIP");
    const plain = await call("export_svg", {});
    assert.ok(!plain.includes(Buffer.from("<metadata")), "缺省不嵌");
    const embedded = await call("export_svg", { embed_source: true });
    assert.ok(embedded.includes(Buffer.from('<metadata id="edraw-mage" encoding="base64">')));
    const before = await call("scene_get", { zoom });
    const opened = await call("project", {
      kind: "import",
      data: embedded.toString("base64"),
    });
    assert.equal(opened.kind, "opened");
    const after = await call("scene_get", { zoom });
    assert.notEqual(after.doc.id, id);
    assert.equal(after.doc.title, "拖放源");
    assert.equal(after.items.length, before.items.length);
    // 没嵌源数据的 SVG / PNG：说清楚里面没有可还原的文档，不报「工程文件无效」
    await assert.rejects(
      call("project", { kind: "import", data: plain.toString("base64") }),
      /没有可还原/,
    );
    await assert.rejects(
      call("project", { kind: "import", data: pngWith("other", "x").toString("base64") }),
      /没有可还原/,
    );
    const fromPng = await call("project", {
      kind: "import",
      data: pngWith("edraw-mage", archive.data).toString("base64"),
    });
    assert.equal(fromPng.kind, "opened");
    assert.equal((await call("scene_get", { zoom })).doc.title, "拖放源");
    // 桌面端拖放的路径分支在联调桥里回「已取消」
    assert.equal(
      (await call("project", { kind: "open_path", path: "/nope.emage" })).kind,
      "cancelled",
    );

    // 浏览器：把 .emage 拖进画布 → 打开成新文档；拖图片 → 插成图片元素
    const p = await browser.newPage({ locale: "zh-CN", viewport: { width: 1600, height: 960 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.message));
    await p.goto(url);
    // 打开时停在首页：点开当前文档的标签进编辑器
    await p.getByRole("tab", { name: "拖放源", exact: true }).first().click();
    const viewport = p.locator("[data-canvas-viewport]");
    await viewport.waitFor();
    const accept = await p.locator('input[type="file"][accept*=".emage"]').getAttribute("accept");
    assert.ok(accept.includes(".png") && accept.includes(".svg"), accept);
    const docs = async () => (await call("doc_list")).filter((d) => d.title === "拖放源");
    const drop = async (name, type, base64) => {
      const transfer = await p.evaluateHandle(
        ({ name, type, bytes }) => {
          const data = Uint8Array.from(atob(bytes), (c) => c.charCodeAt(0));
          const transfer = new DataTransfer();
          transfer.items.add(new File([data], name, { type }));
          return transfer;
        },
        { name, type, bytes: base64 },
      );
      await viewport.dispatchEvent("drop", { dataTransfer: transfer });
      await transfer.dispose();
    };
    const count = (await docs()).length;
    await drop("副本.emage", "application/octet-stream", archive.data);
    for (let i = 0; i < 40 && (await docs()).length === count; i++) await sleep(150);
    assert.equal((await docs()).length, count + 1, "拖进来的 .emage 打开成新文档");
    assert.equal((await call("scene_get", { zoom })).doc.title, "拖放源");
    // 拖图片：仍插成图片元素，不当文档打开
    await drop("dot.png", "image/png", DOT);
    const images = async () =>
      (await call("scene_get", { zoom })).items.filter((item) => item.kind === "image").length;
    for (let i = 0; i < 40 && !(await images()); i++) await sleep(150);
    assert.equal(await images(), 1);
    assert.equal((await docs()).length, count + 1, "图片不新开文档");
    assert.deepEqual(errors, []);
  });
  console.log(
    ".emage 互通：导出 SVG 内嵌源数据并还原、没嵌的说清楚、PNG 的 tEXt 也认、拖进窗口打开、拖图片仍插图片通过",
  );
} finally {
  await browser.close();
  rmSync(root, { recursive: true, force: true });
}
