// PNG 的 tEXt 块：导出 PNG 时把整份文档（.emage，base64）写进去，打开这个文件就能还原。
// 浏览器的 canvas 编不出自定义块，`toBlob` 出来的字节在这里按 PNG 的块结构补一块。
// 只认、也只写不压缩的 tEXt；引擎那边读的是同一种（engine/file_format.rs 的 `png_text`）。

/** 关键字：与 SVG 里 `<metadata id="edraw-mage">` 共用，两边按它找。 */
export const SOURCE_KEYWORD = "edraw-mage";
/** PNG 规范：关键字 1–79 个 Latin-1 字符。 */
const KEYWORD_MAX = 79;
const SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const TYPE = new TextEncoder().encode("tEXt");

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

/** PNG 块用的 CRC-32（多项式 0xEDB88320，初值与结果都取反）。 */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function isPng(bytes: Uint8Array): boolean {
  return SIGNATURE.every((byte, index) => bytes[index] === byte);
}

/** 文字的 Latin-1 字节（不经过普通数组：二十几 MB 的 base64 展开成数组会把内存翻好几倍）。 */
function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i) & 0xff;
  return out;
}

/** Latin-1 字节回成文字：分段展开，一次 `fromCharCode(...)` 塞不下几十万个参数。 */
function latin1String(bytes: Uint8Array): string {
  let out = "";
  for (let at = 0; at < bytes.length; at += 0x8000)
    out += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  return out;
}

function u32(bytes: Uint8Array, at: number): number {
  return ((bytes[at] << 24) >>> 0) + ((bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]);
}

function put32(target: Uint8Array, at: number, value: number) {
  target[at] = (value >>> 24) & 0xff;
  target[at + 1] = (value >>> 16) & 0xff;
  target[at + 2] = (value >>> 8) & 0xff;
  target[at + 3] = value & 0xff;
}

/** 文件里各块的位置（从 8 起，到 IEND 止）；半截文件读到哪算哪。 */
function chunks(bytes: Uint8Array): { type: string; start: number; end: number }[] {
  const found: { type: string; end: number; start: number }[] = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const end = at + 12 + u32(bytes, at);
    if (end > bytes.length) break;
    found.push({
      type: String.fromCharCode(...bytes.subarray(at + 4, at + 8)),
      start: at,
      end,
    });
    at = end;
  }
  return found;
}

/**
 * 在 IHDR 之后插一个 tEXt 块（关键字 + `\0` + 文字）。不是 PNG、关键字不合法都抛错：
 * 调用方只对我们自己编出来的 PNG 用它。
 */
export function pngInsertText<B extends ArrayBufferLike>(
  bytes: Uint8Array<B>,
  keyword: string,
  text: string,
): Uint8Array<B> {
  if (!isPng(bytes)) throw new Error("不是 PNG 文件");
  if (!keyword || keyword.length > KEYWORD_MAX || /[\x80-\uffff]/.test(keyword))
    throw new Error("tEXt 关键字不合法");
  const header = chunks(bytes)[0];
  if (!header || header.type !== "IHDR") throw new Error("PNG 缺少 IHDR");
  const key = latin1Bytes(keyword);
  const body = latin1Bytes(text);
  const payload = new Uint8Array(key.length + 1 + body.length);
  payload.set(key, 0);
  payload.set(body, key.length + 1);
  const block = new Uint8Array(12 + payload.length);
  put32(block, 0, payload.length);
  block.set(TYPE, 4);
  block.set(payload, 8);
  put32(block, 8 + payload.length, crc32(block.subarray(4, 8 + payload.length)));
  const out = new Uint8Array(bytes.length + block.length);
  out.set(bytes.subarray(0, header.end));
  out.set(block, header.end);
  out.set(bytes.subarray(header.end), header.end + block.length);
  return out as Uint8Array<B>;
}

/** 读关键字对应的第一个 tEXt 的文字；没有这个块就回 `null`。不校验 CRC。 */
export function pngReadText(bytes: Uint8Array, keyword: string): string | null {
  if (!isPng(bytes)) return null;
  for (const { type, start, end } of chunks(bytes)) {
    if (type === "IEND") return null;
    if (type !== "tEXt") continue;
    const data = bytes.subarray(start + 8, end - 4);
    const sep = data.indexOf(0);
    if (sep < 0) continue;
    const key = latin1String(data.subarray(0, sep));
    if (key !== keyword) continue;
    return latin1String(data.subarray(sep + 1));
  }
  return null;
}

/** 给 PNG 补上源数据；不是 PNG 或已经有同名的块就原样返回。 */
export function withSource<B extends ArrayBufferLike>(
  bytes: Uint8Array<B>,
  base64: string,
): Uint8Array<B> {
  if (!isPng(bytes) || !base64 || pngReadText(bytes, SOURCE_KEYWORD) !== null) return bytes;
  return pngInsertText(bytes, SOURCE_KEYWORD, base64);
}
