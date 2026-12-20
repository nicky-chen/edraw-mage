import type { PageSize } from "./export";

// MS-EMF，单幅 StretchDIBits。保留原始纸张物理尺寸，位图按导出分辨率绘制。
export function encodeEmf(image: Pick<ImageData, "width" | "height" | "data">, page: PageSize) {
  const { width: w, height: h, data } = image;
  const header = 108,
    bitmap = 80 + 40,
    bytes = w * h * 4,
    end = header + bitmap + bytes;
  const file = new Uint8Array(end + 20);
  const view = new DataView(file.buffer);
  const write = (at: number, ...values: number[]) =>
    values.forEach((v, i) => view.setUint32(at + 4 * i, v, true));
  const units = (pt: number, perInch: number) => Math.max(1, Math.round((pt * perInch) / 72));
  // EMR_HEADER，rclBounds 右下角在界内，rclFrame 单位为 0.01 mm。
  write(0, 1, header, 0, 0, w - 1, h - 1);
  write(24, 0, 0, units(page.width, 2540), units(page.height, 2540));
  write(40, 0x464d4520, 0x10000, file.length, 3, 1);
  write(72, w, h, units(page.width, 25.4), units(page.height, 25.4));
  write(100, units(page.width, 25400), units(page.height, 25400));
  // EMR_STRETCHDIBITS，偏移量相对于本记录开头，直接复制 RGB。
  write(header, 81, bitmap + bytes, 0, 0, w - 1, h - 1);
  write(header + 40, w, h, 80, 40, bitmap, bytes, 0, 0x00cc0020, w, h);
  write(header + 80, 40, w, h, (32 << 16) | 1, 0, bytes);
  // 正高度 DIB 从底行开始，BGRX 的透明像素按白色合成。
  let dst = header + bitmap;
  for (let row = h - 1; row >= 0; row--) {
    for (let i = row * w * 4; i < (row + 1) * w * 4; i += 4) {
      const alpha = data[i + 3]! / 255;
      for (let channel = 2; channel >= 0; channel--)
        file[dst++] = Math.round(255 + (data[i + channel]! - 255) * alpha);
      dst++;
    }
  }
  write(end, 14, 20, 0, 0, 20);
  return file;
}
