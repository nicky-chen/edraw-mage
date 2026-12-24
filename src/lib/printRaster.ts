// 图片导出只封装画布已有的像素，不重复计算引擎的页面布局。
interface RasterPage {
  width: number;
  height: number;
  points: { width: number; height: number };
  bytes: Uint8Array;
}

export async function compressPrintPage(
  canvas: HTMLCanvasElement,
  points: RasterPage["points"],
  alpha: boolean,
): Promise<RasterPage> {
  const { width, height } = canvas;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw Error("canvas");
  if (!alpha) {
    ctx.globalCompositeOperation = "destination-over";
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, width, height);
  }
  const pixels = ctx.getImageData(0, 0, width, height).data;
  if (!alpha) {
    // 原地压紧为 RGB，写入位置不会超过当前读取位置。
    for (let i = 0, j = 0; i < pixels.length; i += 4) {
      pixels[j++] = pixels[i];
      pixels[j++] = pixels[i + 1];
      pixels[j++] = pixels[i + 2];
    }
  }
  const raw = new Blob([pixels.subarray(0, width * height * (alpha ? 4 : 3))]);
  const compressed = raw.stream().pipeThrough(new CompressionStream("deflate"));
  return {
    width,
    height,
    points,
    bytes: new Uint8Array(await new Response(compressed).arrayBuffer()),
  };
}

// 小端 classic TIFF。每页一个独立的目录和压缩条带，偏移相对整个文件。
export function tiffBook(pages: RasterPage[]) {
  const tags = 15;
  const directory = 2 + tags * 12 + 4;
  const prefix = directory + 8 + 16; // BitsPerSample、XResolution、YResolution
  const total = pages.reduce((size, p) => size + prefix + p.bytes.length + (p.bytes.length % 2), 8);
  const out = new Uint8Array(total);
  const view = new DataView(out.buffer);
  const word = (offset: number, value: number) => view.setUint16(offset, value, true);
  const long = (offset: number, value: number) => view.setUint32(offset, value, true);
  out.set([73, 73, 42, 0, 8, 0, 0, 0]);
  let start = 8;
  for (const [index, page] of pages.entries()) {
    const { width, height, bytes, points } = page;
    const bits = start + directory,
      strip = start + prefix;
    const next = strip + bytes.length + (bytes.length % 2);
    word(start, tags);
    let pos = start + 2;
    const tag = (key: number, type: number, value: number, count = 1) => {
      word(pos, key);
      word(pos + 2, type);
      long(pos + 4, count);
      long(pos + 8, value);
      pos += 12;
    };
    tag(254, 4, pages.length > 1 ? 2 : 0);
    tag(256, 4, width);
    tag(257, 4, height);
    tag(258, 3, bits, 4);
    tag(259, 3, 8); // Adobe Deflate
    tag(262, 3, 2);
    tag(273, 4, strip);
    tag(277, 3, 4);
    tag(278, 4, height);
    tag(279, 4, bytes.length);
    tag(282, 5, bits + 8);
    tag(283, 5, bits + 16);
    tag(284, 3, 1);
    tag(296, 3, 2);
    tag(338, 3, 2); // Canvas readback is unassociated RGBA.
    long(pos, index + 1 < pages.length ? next : 0);
    for (let c = 0; c < 4; c++) word(bits + c * 2, 8);
    for (const [offset, pixels, pt] of [
      [bits + 8, width, points.width],
      [bits + 16, height, points.height],
    ]) {
      long(offset, Math.max(1, Math.round((pixels * 72000) / pt)));
      long(offset + 4, 1000);
    }
    out.set(bytes, strip);
    start = next;
  }
  return out;
}

const encode = new TextEncoder();
function hexStream(bytes: Uint8Array) {
  const digits = encode.encode("0123456789ABCDEF");
  const out = new Uint8Array(bytes.length * 2 + Math.floor(bytes.length / 40) + 2);
  let i = 0,
    column = 0;
  for (const byte of bytes) {
    out[i++] = digits[byte >> 4];
    out[i++] = digits[byte & 15];
    if (++column === 40) {
      out[i++] = 10;
      column = 0;
    }
  }
  out[i++] = 62;
  out[i] = 10;
  return out;
}

// Level 3。EPS 不改变宿主纸张或发出 showpage；PS 逐页指定介质。
export function postScriptBook(pages: RasterPage[], eps: boolean) {
  const w = Math.ceil(Math.max(...pages.map((p) => p.points.width)));
  const h = Math.ceil(Math.max(...pages.map((p) => p.points.height)));
  const parts = [
    encode.encode(`%!PS-Adobe-3.0${eps ? " EPSF-3.0" : ""}
%%BoundingBox: 0 0 ${w} ${h}
%%LanguageLevel: 3
%%Pages: ${pages.length}
%%EndComments
`),
  ];
  for (const [i, { width, height, points, bytes }] of pages.entries()) {
    const pw = points.width.toFixed(4),
      ph = points.height.toFixed(4);
    parts.push(
      encode.encode(`%%Page: ${i + 1} ${i + 1}
%%PageBoundingBox: 0 0 ${Math.ceil(points.width)} ${Math.ceil(points.height)}
${eps ? "" : `<< /PageSize [${pw} ${ph}] >> setpagedevice\n`}gsave
${pw} ${ph} scale
/DeviceRGB setcolorspace
<< /ImageType 1 /Width ${width} /Height ${height} /BitsPerComponent 8
/ImageMatrix [${width} 0 0 -${height} 0 ${height}]
/Decode [0 1 0 1 0 1]
/DataSource currentfile /ASCIIHexDecode filter /FlateDecode filter >> image
`),
      hexStream(bytes),
      encode.encode(eps ? "grestore\n" : "grestore\nshowpage\n"),
    );
  }
  parts.push(encode.encode("%%Trailer\n%%EOF\n"));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const chunk of parts) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return out;
}
