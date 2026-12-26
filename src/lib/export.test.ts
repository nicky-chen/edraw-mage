import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { isTauriMock, exportSvgMock, exportPdfMock, fileSaveMock, assetGetMock } = vi.hoisted(
  () => ({
    isTauriMock: vi.fn(() => false),
    exportSvgMock: vi.fn(),
    exportPdfMock: vi.fn(),
    fileSaveMock: vi.fn(),
    assetGetMock: vi.fn(),
  }),
);

vi.mock("@tauri-apps/api/core", () => ({ isTauri: isTauriMock }));
vi.mock("@/lib/ipc", () => ({
  exportSvg: exportSvgMock,
  exportPdf: exportPdfMock,
  fileSave: fileSaveMock,
  assetGet: assetGetMock,
}));

import {
  ExportError,
  createFileSink,
  saveOriginalImage,
  exportErrorMessage,
  exportImages,
  exportPdfFile,
  exportSvgFile,
  fileStem,
  inlineAssetImages,
  pixelSize,
  rasterizePage,
  siblingPath,
  svgAtPixelSize,
  svgPageSize,
  type ExportContext,
} from "@/lib/export";

/** 一页 A4 横向的 SVG（与引擎 `export_svg` 的输出同形：根上带 width / height / viewBox）。 */
const PAGE_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="842" height="595" viewBox="0 0 842 595">' +
  '<rect width="842" height="595" fill="#ffffff"/><text x="40" y="28">流程</text></svg>';
const svgBytes = (svg: string) => new TextEncoder().encode(svg).buffer as ArrayBuffer;

/** file_save 的调用入参（mock 换掉了 lib/ipc，拿到的是直接的请求对象）。 */
const saveRequest = (calls: unknown[][], index: number) =>
  calls[index]?.[0] as Record<string, unknown>;

/** 栅格化的替身产物：几百字节的假 PNG（测试不关心内容，只认它原样落盘）。 */
const PNG = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 0, 0, 0, 0, 73, 72, 68, 82]);

const context = (overrides: Partial<ExportContext> = {}): ExportContext => ({
  title: "订单处理流程",
  pageCount: 1,
  labels: { untitled: "未命名文档", filterName: (extension) => `${extension.toUpperCase()} 文件` },
  ...overrides,
});

/** 浏览器侧用到的几个宿主能力 jsdom 没有：图片加载、Blob 地址、canvas。 */
function stubHost() {
  const state = {
    /** 交给 `<img>` 的 SVG 源码（从 Blob 地址登记里取）。 */
    sources: [] as string[],
    canvasSizes: [] as Array<{ width: number; height: number }>,
    downloads: [] as Array<{ name: string; type: string }>,
  };
  let nextUrl = 0;
  const blobs = new Map<string, Blob>();
  URL.createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:test/${nextUrl++}`;
    blobs.set(url, blob);
    return url;
  });
  URL.revokeObjectURL = vi.fn();
  class FakeImage {
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;
    width = 0;
    height = 0;
    set src(url: string) {
      // 读一遍 Blob 里的源码，确认给 `<img>` 的确实是改过尺寸的 SVG；下一帧报告加载完成
      blobs
        .get(url)
        ?.text()
        .then((text) => {
          state.sources.push(text);
          this.onload?.();
        });
    }
  }
  vi.stubGlobal("Image", FakeImage);
  const drawImage = vi.fn();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    // 只用到 drawImage
    { drawImage } as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation(function (
    this: HTMLCanvasElement,
    callback: BlobCallback | null,
    type?: string,
  ) {
    expect(type).toBe("image/png");
    state.canvasSizes.push({ width: this.width, height: this.height });
    callback?.(new Blob([PNG]));
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    const blob = blobs.get(this.href);
    state.downloads.push({ name: this.download, type: blob?.type ?? "" });
  });
  return { state, drawImage };
}

describe("export · 文件名", () => {
  it("文档标题去掉文件名里不能有的字符；空标题回退", () => {
    expect(fileStem("订单/处理:流程?", "未命名文档")).toBe("订单_处理_流程_");
    expect(fileStem("  ..流程图..  ", "未命名文档")).toBe("流程图");
    expect(fileStem("   ", "未命名文档")).toBe("未命名文档");
    expect(fileStem("", "")).toBe("export");
    // 连续空白压成一个；超长截断
    expect(fileStem("a   b", "x")).toBe("a b");
    expect(fileStem("流".repeat(100), "x")).toHaveLength(80);
  });
});

describe("export · SVG 的尺寸", () => {
  it("取根元素的 width / height；没有就取 viewBox；都不是合法 SVG 就报栅格化失败", () => {
    expect(svgPageSize(PAGE_SVG)).toEqual({ width: 842, height: 595 });
    expect(svgPageSize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50"/>')).toEqual({
      width: 100,
      height: 50,
    });
    expect(() => svgPageSize("<not-svg/>")).toThrow(ExportError);
    expect(() => svgPageSize('<svg width="842"><broken')).toThrow(ExportError);
  });

  it("像素尺寸 = 页面尺寸 × 清晰度；大页面降到 canvas 上限以内", () => {
    expect(pixelSize({ width: 842, height: 595 }, 2)).toEqual({ width: 1684, height: 1190 });
    expect(pixelSize({ width: 595, height: 842 }, 3)).toEqual({ width: 1785, height: 2526 });
    // A0（2384×3370）× 3 是 7152×10110：超过 6700 万像素，倍数降到刚好装下
    const big = pixelSize({ width: 2384, height: 3370 }, 3);
    expect(big.width * big.height).toBeLessThanOrEqual(67_108_864);
    expect(big.width / big.height).toBeCloseTo(2384 / 3370, 3);
    expect(big.height).toBeGreaterThan(3370 * 2);
  });

  it("根元素换成目标像素尺寸，viewBox 与内容不动", () => {
    const sized = svgAtPixelSize(PAGE_SVG, { width: 1684, height: 1190 });
    expect(sized).toContain('width="1684" height="1190" viewBox="0 0 842 595"');
    expect(sized).toContain("<text");
    expect(sized.startsWith("<svg")).toBe(true);
  });
});

describe("export · 图片：逐页取 SVG、栅格化", () => {
  let host: ReturnType<typeof stubHost>;

  beforeEach(() => {
    host = stubHost();
    isTauriMock.mockReturnValue(false);
    exportSvgMock.mockReset().mockResolvedValue(new Uint8Array(svgBytes(PAGE_SVG)));
    exportPdfMock.mockReset();
    fileSaveMock.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("多页 EPS、超页数 TIFF 和空选区不生成或保存部分文件", async () => {
    isTauriMock.mockReturnValue(true);
    const opts = { scale: 2, transparent: false } as const;
    await expect(exportImages(
      { ...opts, scope: "all", format: "eps" }, context({ pageCount: 2 }),
    )).rejects.toThrow(ExportError);
    await expect(exportImages(
      { ...opts, scope: "all", format: "tiff" }, context({ pageCount: 513 }),
    )).rejects.toMatchObject({ code: "packageLimit" });
    await expect(exportImages(
      { ...opts, scope: "selection", format: "ps" }, context(),
    )).rejects.toThrow(ExportError);
    expect(exportSvgMock).not.toHaveBeenCalled();
    expect(fileSaveMock).not.toHaveBeenCalled();
  });

  it("多页 TIFF 编码失败时不写盘，取消另存只询问一次", async () => {
    isTauriMock.mockReturnValue(true);
    const opts = { format: "tiff", scale: 1, transparent: true, scope: "all" } as const;
    const two = context({ pageCount: 2 });
    const encoder = await import("./printRaster");
    const frame = {
      width: 1, height: 1, points: { width: 1, height: 1 }, bytes: Uint8Array.of(1, 2, 3),
    };
    vi.spyOn(encoder, "compressPrintPage")
      .mockResolvedValueOnce(frame)
      .mockRejectedValueOnce(Error("interrupted"))
      .mockResolvedValue(frame);
    await expect(exportImages(opts, two)).rejects.toMatchObject({ code: "encode" });
    expect(fileSaveMock).not.toHaveBeenCalled();
    fileSaveMock.mockResolvedValueOnce({ saved: false, path: null });
    expect(await exportImages(opts, two)).toBe(0);
    expect(fileSaveMock).toHaveBeenCalledTimes(1);
    expect(fileSaveMock).toHaveBeenCalledWith(expect.objectContaining({
      file_name: "订单处理流程.tiff", extension: "tiff", path: null,
    }));
  });

  it("当前页：按清晰度把 SVG 放大成位图再编码成 PNG", async () => {
    const bytes = await rasterizePage(PAGE_SVG, 3);
    expect(Array.from(bytes)).toEqual(Array.from(PNG));
    expect(host.state.canvasSizes).toEqual([{ width: 2526, height: 1785 }]);
    expect(host.state.sources[0]).toContain('width="2526" height="1785"');
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it("图片加载不了就报栅格化失败，Blob 地址照样收回", async () => {
    class BrokenImage {
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_url: string) {
        queueMicrotask(() => this.onerror?.());
      }
    }
    vi.stubGlobal("Image", BrokenImage);
    await expect(rasterizePage(PAGE_SVG, 1)).rejects.toThrow(ExportError);
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(1);
  });

  it("canvas 编不出 PNG 就报编码失败", async () => {
    vi.mocked(HTMLCanvasElement.prototype.toBlob).mockImplementation((callback) =>
      callback?.(null),
    );
    const error = await rasterizePage(PAGE_SVG, 1).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ExportError);
    expect(exportErrorMessage(error, (key) => key)).toBe("export.error.encode");
  });

  it("当前页只取一次 SVG（不指定页），透明背景带进去", async () => {
    const progress = vi.fn();
    const saved = await exportImages(
      { scope: "current", scale: 1, transparent: true },
      context(),
      progress,
    );
    expect(exportSvgMock).toHaveBeenCalledTimes(1);
    expect(exportSvgMock).toHaveBeenCalledWith({ transparent: true });
    expect(saved).toBe(1);
    expect(progress).toHaveBeenCalledWith(1, 1);
  });

  it("全部页：逐页取 SVG（page 从 0 起），每页一个文件，进度按页报", async () => {
    const progress = vi.fn();
    const saved = await exportImages(
      { scope: "all", scale: 1, transparent: false },
      context({ pageCount: 3 }),
      progress,
    );
    expect(exportSvgMock.mock.calls).toEqual([
      [{ transparent: false, page: 0 }],
      [{ transparent: false, page: 1 }],
      [{ transparent: false, page: 2 }],
    ]);
    expect(saved).toBe(3);
    expect(progress.mock.calls).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
  });
});

describe("export · 保存的分流", () => {
  let host: ReturnType<typeof stubHost>;

  beforeEach(() => {
    host = stubHost();
    exportSvgMock.mockReset().mockResolvedValue(new Uint8Array(svgBytes(PAGE_SVG)));
    exportPdfMock.mockReset().mockResolvedValue(Uint8Array.from([37, 80, 68, 70]));
    fileSaveMock.mockReset();
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it.each([
    ["image/png", "png"], ["image/jpeg", "jpg"], ["image/gif", "gif"],
    ["image/webp", "webp"], ["image/svg+xml", "svg"],
  ])("原图 %s 使用库内字节，桌面另存取消不重试", async (mime, extension) => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock.mockResolvedValue({ saved: false });
    const asset = { id: "img", mime, width: 10, height: 10, data_url: `data:${mime};base64,AP8B` };
    expect(await saveOriginalImage(asset, context({ title: "图/例" }))).toBe(false);
    expect(fileSaveMock).toHaveBeenCalledTimes(1);
    expect(fileSaveMock).toHaveBeenCalledWith(expect.objectContaining({
      extension, file_name: `图_例.${extension}`, data: [0, 255, 1], path: null,
    }));
    await expect(saveOriginalImage({ ...asset, data_url: "data:text/html;base64,AP8B" }, context()))
      .rejects.toThrow("asset");
    expect(fileSaveMock).toHaveBeenCalledTimes(1);
  });

  it("浏览器：Blob + <a download>，多页加序号，不调 file_save", async () => {
    isTauriMock.mockReturnValue(false);
    const saved = await exportImages(
      { scope: "all", scale: 1, transparent: true },
      context({ title: "订单/处理", pageCount: 2 }),
    );
    expect(saved).toBe(2);
    expect(host.state.downloads).toEqual([
      { name: "订单_处理-1.png", type: "image/png" },
      { name: "订单_处理-2.png", type: "image/png" },
    ]);
    expect(fileSaveMock).not.toHaveBeenCalled();
    expect(host.drawImage).toHaveBeenCalledTimes(2);
  });

  it("桌面：第一个文件弹「另存为」；取消就停，后面的页不再做", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock.mockResolvedValue({ saved: false, path: null });
    const saved = await exportImages(
      { scope: "all", scale: 1, transparent: false },
      context({ pageCount: 3 }),
    );
    expect(saved).toBe(0);
    // 只取了、画了第一页
    expect(exportSvgMock).toHaveBeenCalledTimes(1);
    expect(fileSaveMock).toHaveBeenCalledTimes(1);
    expect(saveRequest(fileSaveMock.mock.calls, 0)).toEqual({
      file_name: "订单处理流程-1.png",
      extension: "png",
      filter_name: "PNG 文件",
      data: Array.from(PNG),
      path: null,
    });
    expect(host.state.downloads).toEqual([]);
  });

  it("桌面：保存后其余各页挨着第一个文件直接写盘，不逐页弹框", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock.mockResolvedValue({ saved: true, path: "/Users/me/图纸/订单处理流程-1.png" });
    const saved = await exportImages(
      { scope: "all", scale: 1, transparent: false },
      context({ pageCount: 3 }),
    );
    expect(saved).toBe(3);
    expect(fileSaveMock).toHaveBeenCalledTimes(3);
    const first = saveRequest(fileSaveMock.mock.calls, 0);
    expect(first["path"]).toBeNull();
    expect(first["filter_name"]).toBe("PNG 文件");
    // 后续文件：同一个目录、序号接着排
    expect(saveRequest(fileSaveMock.mock.calls, 1)).toMatchObject({
      file_name: "订单处理流程-2.png",
      path: "/Users/me/图纸/订单处理流程-2.png",
      data: Array.from(PNG),
    });
    expect(saveRequest(fileSaveMock.mock.calls, 2)).toMatchObject({
      file_name: "订单处理流程-3.png",
      path: "/Users/me/图纸/订单处理流程-3.png",
    });
  });

  it("桌面：用户在对话框里改了名字，后续文件跟着新名字续编号", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock.mockResolvedValue({ saved: true, path: "C:\\导出\\报告.png" });
    await exportImages({ scope: "all", scale: 1, transparent: false }, context({ pageCount: 3 }));
    expect(saveRequest(fileSaveMock.mock.calls, 1)["path"]).toBe("C:\\导出\\报告-2.png");
    expect(saveRequest(fileSaveMock.mock.calls, 2)["path"]).toBe("C:\\导出\\报告-3.png");
  });

  it("桌面：后续重名取消后保留已完成进度，停止生成剩余页面", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock
      .mockResolvedValueOnce({ saved: true, path: "/tmp/a-1.png" })
      .mockResolvedValueOnce({ saved: false, path: null });
    const progress = vi.fn();
    const saved = await exportImages(
      { scope: "all", scale: 1, transparent: false },
      context({ pageCount: 3 }),
      progress,
    );
    expect(saved).toBe(0);
    expect(progress.mock.calls).toEqual([[1, 3]]);
    expect(fileSaveMock).toHaveBeenCalledTimes(2);
    expect(exportSvgMock).toHaveBeenCalledTimes(2);
  });

  it("桌面：后续文件没写进去就报写入失败", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock
      .mockResolvedValueOnce({ saved: true, path: "/tmp/a-1.png" })
      .mockRejectedValueOnce(new ExportError("write"));
    const error = await exportImages(
      { scope: "all", scale: 1, transparent: false },
      context({ pageCount: 2 }),
    ).catch((err: unknown) => err);
    expect(exportErrorMessage(error, (key) => key)).toBe("export.error.write");
  });

  it("PDF / SVG：一个文件、文件名取文档标题，分流同图片", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock.mockResolvedValue({ saved: true, path: "/tmp/订单处理流程.pdf" });
    await expect(exportPdfFile(context())).resolves.toBe(true);
    expect(saveRequest(fileSaveMock.mock.calls, 0)).toEqual({
      file_name: "订单处理流程.pdf",
      extension: "pdf",
      filter_name: "PDF 文件",
      data: [37, 80, 68, 70],
      path: null,
    });

    fileSaveMock.mockResolvedValue({ saved: false, path: null });
    await expect(exportSvgFile(context())).resolves.toBe(false);
    expect(exportSvgMock).toHaveBeenCalledWith({ transparent: false });
    expect(saveRequest(fileSaveMock.mock.calls, 1)).toMatchObject({
      file_name: "订单处理流程.svg",
      extension: "svg",
      filter_name: "SVG 文件",
      data: Array.from(new TextEncoder().encode(PAGE_SVG.replace('width="842" height="595"', 'width="842pt" height="595pt"'))),
    });

    isTauriMock.mockReturnValue(false);
    await expect(exportPdfFile(context({ title: "", pageCount: 1 }))).resolves.toBe(true);
    expect(host.state.downloads).toEqual([{ name: "未命名文档.pdf", type: "application/pdf" }]);
  });

  it("独立 SVG 沿用小数纸面，保留 viewBox 原点和内部长度", async () => {
    isTauriMock.mockReturnValue(true);
    fileSaveMock.mockResolvedValue({ saved: true });
    const source = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="-4 3 90.25 42.5"><rect width="8"/></svg>';
    exportSvgMock.mockResolvedValue(new Uint8Array(svgBytes(source)));
    await exportSvgFile(context());
    const bytes = saveRequest(fileSaveMock.mock.calls, 0).data as number[];
    const saved = new TextDecoder().decode(new Uint8Array(bytes));
    const root = new DOMParser().parseFromString(saved, "image/svg+xml").documentElement;
    expect(root.getAttribute("width")).toBe("90.25pt");
    expect(root.getAttribute("height")).toBe("42.5pt");
    expect(root.getAttribute("viewBox")).toBe("-4 3 90.25 42.5");
    expect(root.firstElementChild?.getAttribute("width")).toBe("8");
  });

  it("后端取文件失败：原样抛出，不写任何文件", async () => {
    isTauriMock.mockReturnValue(true);
    exportPdfMock.mockRejectedValue(new Error("尚未打开文档"));
    await expect(exportPdfFile(context())).rejects.toThrow("尚未打开文档");
    expect(fileSaveMock).not.toHaveBeenCalled();
  });
});

describe("export · 落点与提示", () => {
  it("siblingPath：去掉第一份的序号再换上新的；没有序号就在后面加", () => {
    expect(siblingPath({ directory: "/tmp/", stem: "标题", extension: "png", number: 1 }, 2)).toBe(
      "/tmp/标题-2.png",
    );
    expect(siblingPath({ directory: "/tmp/", stem: "报告", extension: "png", number: 1 }, 3)).toBe(
      "/tmp/报告-3.png",
    );
    expect(siblingPath({ directory: "", stem: "报告-v1", extension: "png", number: null }, 2)).toBe(
      "报告-v1-2.png",
    );
  });

  it("浏览器的落点：第一个文件与后续文件都是下载", async () => {
    isTauriMock.mockReturnValue(false);
    const host = stubHost();
    try {
      const sink = createFileSink({ untitled: "未命名文档", filterName: (ext) => ext });
      const file = (stem: string, number: number | null) => ({
        stem,
        extension: "svg",
        number,
        data: new Uint8Array(svgBytes(PAGE_SVG)),
      });
      await expect(sink.open(file("a", null))).resolves.toBe(true);
      await sink.write(file("b", 2));
      expect(host.state.downloads).toEqual([
        { name: "a.svg", type: "image/svg+xml;charset=utf-8" },
        { name: "b.svg", type: "image/svg+xml;charset=utf-8" },
      ]);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("提示文案：界面这边的失败按 code 翻译，其余直接用 message", () => {
    const t = (key: string) => `(${key})`;
    expect(exportErrorMessage(new ExportError("rasterize"), t)).toBe("(export.error.rasterize)");
    expect(exportErrorMessage(new Error("后端出错"), t)).toBe("后端出错");
    expect(exportErrorMessage("裸字符串", t)).toBe("裸字符串");
  });
});

describe("inlineAssetImages", () => {
  beforeEach(() => {
    assetGetMock.mockReset();
  });

  afterEach(() => vi.unstubAllGlobals());

  it("相同的图片只读取与解码一次，正文中的资源字符串保持原样", async () => {
    const decode = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("Image", class { decode = decode; });
    assetGetMock.mockResolvedValue({ data_url: "data:image/png;base64,AAAA" });
    const ref = '<image href="asset:a1"/>';
    const text = '<text>href="asset:other"</text>';
    const out = await inlineAssetImages(ref + ref + text);
    expect(out).toEqual('<image href="data:image/png;base64,AAAA"/>'.repeat(2) + text);
    expect(assetGetMock).toHaveBeenCalledTimes(1);
    expect(decode).toHaveBeenCalledTimes(1);
  });

  it("读不到或无法解码时标明实际页号和资源，不写残缺文件", async () => {
    vi.stubGlobal("Image", class { decode() { return Promise.reject(new Error("corrupt")); } });
    assetGetMock.mockRejectedValueOnce(new Error("missing"))
      .mockResolvedValue({ data_url: "data:image/png;base64,AAAA" });
    const svg = PAGE_SVG.replace("</svg>", '<image href="asset:photo"/></svg>');
    exportSvgMock.mockReset().mockResolvedValue(new Uint8Array(svgBytes(svg)));
    fileSaveMock.mockClear();
    isTauriMock.mockReturnValue(true);
    const opts = { scope: "pages", pages: [2], scale: 1, transparent: false } as const;
    for (const reason of ["missing", "corrupt"]) {
      const error = await exportImages({ ...opts, pages: [2] }, context({ pageCount: 3 })).catch(e => e);
      expect(exportErrorMessage(error, key => key), reason).toBe("export.error.asset · #3 · photo");
      expect(fileSaveMock).not.toHaveBeenCalled();
    }
  });

  it("没有图片引用时不取资源", async () => {
    const svg = "<svg><rect/></svg>";
    expect(await inlineAssetImages(svg)).toBe(svg);
    expect(assetGetMock).not.toHaveBeenCalled();
  });
});

describe("选区与指定页的导出保护", () => {
  it("选区和指定页为空时不会退回当前页", async () => {
    exportSvgMock.mockClear();
    const options = { scale: 1, transparent: true } as const;
    await expect(exportImages({ ...options, scope: "selection" }, context())).rejects.toThrow();
    expect(await exportImages({ ...options, scope: "pages", pages: [] }, context())).toBe(0);
    expect(exportSvgMock).not.toHaveBeenCalled();
  });

  it("越界页码在导出第一张图片前拒绝", async () => {
    exportSvgMock.mockClear();
    await expect(exportImages({scope:"pages", pages:[0,1], scale:1, transparent:false}, context())).rejects.toThrow();
    expect(exportSvgMock).not.toHaveBeenCalled();
  });
});
