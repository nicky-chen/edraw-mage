import { afterEach, describe, expect, it, vi } from "vitest";

const { exportMock } = vi.hoisted(() => ({ exportMock: vi.fn() }));

vi.mock("@/lib/ipc", () => ({ clipboardExport: exportMock }));

import {
  CLIPBOARD_MIME,
  CLIPBOARD_SIGNATURE,
  copyEngineClipboardToSystem,
  copyPlainText,
  describeClipboard,
  readSystemClipboard,
  pastedContent,
  unwrapEnvelope,
  writeSystemClipboard,
  wrapInEnvelope,
} from "@/lib/systemClipboard";

/** 两个带文字的元素（图形里的文字、文本框）和一个不带文字的连接线。 */
const JSON_WITH_TEXT = JSON.stringify([
  { id: "e1", kind: "shape", text: { content: "开始" } },
  { id: "e2", kind: "connector", text: null },
  { id: "e3", kind: "text", text: { content: "第二行\n换行" } },
]);

/** 假的异步剪贴板：四个方法都是替身（默认都成功 / 读到空）。 */
function stubClipboard(overrides: Record<string, unknown> = {}) {
  return {
    write: vi.fn().mockResolvedValue(undefined),
    writeText: vi.fn().mockResolvedValue(undefined),
    readText: vi.fn().mockResolvedValue(null),
    read: vi.fn().mockResolvedValue([]),
    ...overrides,
  };
}

type StubClipboard = ReturnType<typeof stubClipboard>;

/** 给 navigator 装一个假的异步剪贴板。 */
function installClipboard(overrides: Record<string, unknown> = {}): StubClipboard {
  const api = stubClipboard(overrides);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: api });
  return api;
}

type WrittenItem = { items: Record<string, Blob> };

/** 假的 ClipboardItem：`supports` 按给定的一组 MIME 回答。 */
function installClipboardItem(supported: string[] | null) {
  class FakeItem {
    static supports = supported ? async (type: string) => supported.includes(type) : undefined;
    constructor(public items: Record<string, Blob>) {}
  }
  vi.stubGlobal("ClipboardItem", FakeItem);
}

/** 假的剪贴板条目：带这几个 MIME，取出来都是同一段文本。 */
function clipboardItem(types: string[], text: string): ClipboardItem {
  return {
    types,
    getType: async () => new Blob([text], { type: types[0] }),
  } as unknown as ClipboardItem;
}

describe("系统粘贴事件", () => {
  const read = (plain: string, files: File[] = [], json = "") =>
    pastedContent({
      getData: (type: string) =>
        type === "text/plain" ? plain : type === CLIPBOARD_MIME ? json : "",
      files,
    } as unknown as DataTransfer);

  it("优先识别图形信封和自定义格式，不粘贴签名摘要", () => {
    const expected = { kind: "elements", json: JSON_WITH_TEXT };
    expect(read(wrapInEnvelope(JSON_WITH_TEXT))).toEqual(expected);
    expect(read(describeClipboard(JSON_WITH_TEXT), [], JSON_WITH_TEXT)).toEqual(expected);
    expect(read(describeClipboard(JSON_WITH_TEXT))).toBeNull();
  });

  it("保留外部文本的换行和系统图片文件，忽略不支持的附件", () => {
    const file = new File(["abc"], "photo.png", { type: "image/png" });
    expect(read("甲\r\n乙", [file])).toEqual({ kind: "text", text: "甲\n乙" });
    expect(read("", [file])).toEqual({ kind: "image", file });
    expect(read("", [new File(["abc"], "other.txt")])).toBeNull();
  });
});

describe("systemClipboard · 信封与摘要", () => {
  it("信封往返保留原文；不是信封、坏掉的 Base64 都认不出来", () => {
    expect(unwrapEnvelope(wrapInEnvelope(JSON_WITH_TEXT))).toBe(JSON_WITH_TEXT);
    expect(wrapInEnvelope("{}")).toBe(`${CLIPBOARD_SIGNATURE}:e30=`);
    expect(unwrapEnvelope("别的应用复制的文字")).toBeNull();
    expect(unwrapEnvelope(`${CLIPBOARD_SIGNATURE}:不是 Base64`)).toBeNull();
  });

  it("摘要以签名行开头，每个带文字的元素一行；解析不了就只有签名行", () => {
    expect(describeClipboard(JSON_WITH_TEXT)).toBe(`${CLIPBOARD_SIGNATURE}\n开始\n第二行\n换行`);
    expect(describeClipboard("[]")).toBe(CLIPBOARD_SIGNATURE);
    expect(describeClipboard("不是元素数组")).toBe(CLIPBOARD_SIGNATURE);
  });
});

describe("systemClipboard · 写", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("环境认自定格式：图形数据（自定格式）与摘要（纯文本）一起写", async () => {
    const clipboard = installClipboard();
    installClipboardItem([CLIPBOARD_MIME]);

    await expect(writeSystemClipboard(JSON_WITH_TEXT)).resolves.toBe(true);

    expect(clipboard.write).toHaveBeenCalledTimes(1);
    // write 收的是条目数组：第一条就是我们的图形数据
    const [[item]] = clipboard.write.mock.calls[0] as unknown as [[WrittenItem]];
    expect(Object.keys(item.items).sort()).toEqual([CLIPBOARD_MIME, "text/plain"]);
    await expect(item.items[CLIPBOARD_MIME].text()).resolves.toBe(JSON_WITH_TEXT);
    await expect(item.items["text/plain"].text()).resolves.toBe(describeClipboard(JSON_WITH_TEXT));
    expect(clipboard.writeText).not.toHaveBeenCalled();
  });

  it("Chromium 系只认带 web 前缀的自定格式", async () => {
    const clipboard = installClipboard();
    installClipboardItem([`web ${CLIPBOARD_MIME}`]);

    await expect(writeSystemClipboard(JSON_WITH_TEXT)).resolves.toBe(true);

    const [[item]] = clipboard.write.mock.calls[0] as unknown as [[WrittenItem]];
    expect(Object.keys(item.items)).toEqual([`web ${CLIPBOARD_MIME}`, "text/plain"]);
  });

  it("问不出自定格式（旧内核没有 supports）：自定格式写不进去就退回信封", async () => {
    const clipboard = installClipboard({ write: vi.fn().mockRejectedValue(new Error("不支持")) });
    installClipboardItem(null);

    await expect(writeSystemClipboard(JSON_WITH_TEXT)).resolves.toBe(true);

    expect(clipboard.write).toHaveBeenCalledTimes(1);
    expect(clipboard.writeText).toHaveBeenCalledWith(wrapInEnvelope(JSON_WITH_TEXT));
  });

  it("两种写法都不行、或根本没有异步剪贴板 API：返回 false", async () => {
    const clipboard = installClipboard({
      write: vi.fn().mockRejectedValue(new Error("不支持")),
      writeText: vi.fn().mockRejectedValue(new Error("没有权限")),
    });
    installClipboardItem([]);
    await expect(writeSystemClipboard(JSON_WITH_TEXT)).resolves.toBe(false);
    expect(clipboard.write).not.toHaveBeenCalled();
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);

    Reflect.deleteProperty(navigator, "clipboard");
    await expect(writeSystemClipboard(JSON_WITH_TEXT)).resolves.toBe(false);
  });
});

describe("systemClipboard · 读", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it("纯文本是信封：取出图形数据", async () => {
    installClipboard({ readText: vi.fn().mockResolvedValue(wrapInEnvelope(JSON_WITH_TEXT)) });

    await expect(readSystemClipboard()).resolves.toEqual({
      kind: "elements",
      json: JSON_WITH_TEXT,
    });
  });

  it("纯文本是摘要（签名行开头）：去取自定格式里的图形数据", async () => {
    const clipboard = installClipboard({
      readText: vi.fn().mockResolvedValue(describeClipboard(JSON_WITH_TEXT)),
      read: vi
        .fn()
        .mockResolvedValue([
          clipboardItem(["text/plain", `web ${CLIPBOARD_MIME}`], JSON_WITH_TEXT),
        ]),
    });

    await expect(readSystemClipboard()).resolves.toEqual({
      kind: "elements",
      json: JSON_WITH_TEXT,
    });
    expect(clipboard.read).toHaveBeenCalledTimes(1);
  });

  it("自定格式取不到（没有权限 / 没有 read）：当作读不到——摘要不能当纯文本粘", async () => {
    const summary = describeClipboard(JSON_WITH_TEXT);
    installClipboard({ readText: vi.fn().mockResolvedValue(summary), read: undefined });
    await expect(readSystemClipboard()).resolves.toBeNull();

    installClipboard({
      readText: vi.fn().mockResolvedValue(summary),
      read: vi.fn().mockRejectedValue(new Error("没有权限")),
    });
    await expect(readSystemClipboard()).resolves.toBeNull();
  });

  it("纯文本读不到但自定格式读得到：照样认出图形数据", async () => {
    installClipboard({
      readText: vi.fn().mockRejectedValue(new Error("没有权限")),
      read: vi.fn().mockResolvedValue([clipboardItem([CLIPBOARD_MIME], JSON_WITH_TEXT)]),
    });

    await expect(readSystemClipboard()).resolves.toEqual({
      kind: "elements",
      json: JSON_WITH_TEXT,
    });
  });

  it("别的应用的纯文本原样交出去，换行统一成 \\n", async () => {
    const clipboard = installClipboard({
      readText: vi.fn().mockResolvedValue("第一行\r\n第二行\r第三行"),
      read: vi.fn(),
    });

    await expect(readSystemClipboard()).resolves.toEqual({
      kind: "text",
      text: "第一行\n第二行\n第三行",
    });
    // 没有签名行就不去取自定格式（那可能弹权限）
    expect(clipboard.read).not.toHaveBeenCalled();
  });

  it("空白、读不到、没有异步剪贴板 API：一律 null", async () => {
    installClipboard({ readText: vi.fn().mockResolvedValue("  \n") });
    await expect(readSystemClipboard()).resolves.toBeNull();

    installClipboard({ readText: vi.fn().mockRejectedValue(new Error("没有权限")) });
    await expect(readSystemClipboard()).resolves.toBeNull();

    installClipboard({
      readText: vi.fn().mockResolvedValue(null),
      read: vi.fn().mockRejectedValue(new Error("没有权限")),
    });
    await expect(readSystemClipboard()).resolves.toBeNull();

    Reflect.deleteProperty(navigator, "clipboard");
    await expect(readSystemClipboard()).resolves.toBeNull();
  });
});

describe("systemClipboard · 同步引擎剪贴板", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
    exportMock.mockReset();
  });

  function webKitClipboard() {
    let written: string | undefined;
    installClipboardItem([]);
    const clipboard = installClipboard({
      write: vi.fn(async ([item]: { items: Record<string, Promise<Blob>> }[]) => {
        const blob = await item.items["text/plain"];
        written = await blob.text();
      }),
    });
    return { clipboard, contents: () => written };
  }

  it("桌面 WebKit 先请求写入，旧内容等本次复制成功后才被替换", async () => {
    const { clipboard, contents } = webKitClipboard();
    exportMock.mockResolvedValue(JSON_WITH_TEXT);
    let confirm!: (ok: boolean) => void;
    const pending = new Promise<boolean>((resolve) => { confirm = resolve; });
    const writing = copyEngineClipboardToSystem(pending, true);
    expect(clipboard.write).toHaveBeenCalledOnce();
    expect(exportMock).not.toHaveBeenCalled();
    expect(contents()).toBeUndefined();
    confirm(true);
    await expect(writing).resolves.toBe(true);
    expect(contents()).toBe(wrapInEnvelope(JSON_WITH_TEXT));
  });

  it("剪切失败或导出为空时不提供旧图形信封", async () => {
    const { contents } = webKitClipboard();
    exportMock.mockResolvedValue(JSON_WITH_TEXT);
    await expect(copyEngineClipboardToSystem(Promise.resolve(null), true)).resolves.toBe(false);
    expect(exportMock).not.toHaveBeenCalled();
    exportMock.mockResolvedValue("[]");
    await expect(copyEngineClipboardToSystem(Promise.resolve(true), true)).resolves.toBe(false);
    expect(contents()).toBeUndefined();
  });

  it("系统写入超时后迟到的图形不能覆盖剪贴板", async () => {
    vi.useFakeTimers();
    try {
      const { contents } = webKitClipboard();
      let finish!: (json: string) => void;
      exportMock.mockReturnValue(new Promise<string>((resolve) => { finish = resolve; }));
      const writing = copyEngineClipboardToSystem(Promise.resolve(true), true);
      await vi.advanceTimersByTimeAsync(1000);
      expect(await writing).toBe(false);
      finish(JSON_WITH_TEXT);
      await vi.runAllTimersAsync();
      expect(contents()).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });

  it("引擎剪贴板有内容：导出后写进系统剪贴板", async () => {
    const clipboard = installClipboard();
    installClipboardItem([]);
    exportMock.mockResolvedValue(JSON_WITH_TEXT);

    await expect(copyEngineClipboardToSystem()).resolves.toBe(true);

    expect(exportMock).toHaveBeenCalledTimes(1);
    expect(clipboard.writeText).toHaveBeenCalledWith(wrapInEnvelope(JSON_WITH_TEXT));
  });

  it("引擎剪贴板是空的、或导出失败：不写，返回 false", async () => {
    const clipboard = installClipboard();
    exportMock.mockResolvedValue("[]");
    await expect(copyEngineClipboardToSystem()).resolves.toBe(false);

    exportMock.mockRejectedValue(new Error("尚未打开文档"));
    await expect(copyEngineClipboardToSystem()).resolves.toBe(false);

    expect(clipboard.writeText).not.toHaveBeenCalled();
    expect(clipboard.write).not.toHaveBeenCalled();
  });
});

describe("systemClipboard · 调用一直不返回时的时限", () => {
  it("读：到时间就当作读不到——粘贴与「选择性粘贴」不会卡在等剪贴板上", async () => {
    vi.useFakeTimers();
    try {
      // 有的内核在窗口不是键盘焦点时既不返回也不报错（联调桥的内嵌浏览器就是这样）
      installClipboard({
        readText: vi.fn(() => new Promise<string>(() => {})),
        read: vi.fn(() => new Promise<ClipboardItem[]>(() => {})),
      });
      const pending = readSystemClipboard();
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      // 纯文本读一次、自定格式再读一次，共用一个时限：总共只等一个时限的时间
      await vi.advanceTimersByTimeAsync(799);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    Reflect.deleteProperty(navigator, "clipboard");
  });

  it.each(["探测", "信封", "写入被拒后退回信封"])("%s超时返回失败，整个写入只等 800ms", async mode => {
    vi.useFakeTimers();
    const api = installClipboard({
      write: vi.fn(() => new Promise((_, reject) => setTimeout(() => reject(new Error()), 550))),
      writeText: vi.fn(() => new Promise(() => {})),
    });
    installClipboardItem(mode === "信封" ? [] : [CLIPBOARD_MIME]);
    if (mode === "探测") vi.stubGlobal("ClipboardItem", { supports: () => new Promise(() => {}) });
    let result: boolean | undefined;
    void writeSystemClipboard(JSON_WITH_TEXT).then(value => { result = value; });
    await vi.advanceTimersByTimeAsync(799);
    expect(result).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(result).toBe(false);
    expect(api.writeText).toHaveBeenCalledTimes(mode === "探测" ? 0 : 1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("只有图片时不误用应用内图形，有自定义数据时优先保留可编辑图形", async () => {
    const picture = clipboardItem(["image/png"], "123");
    const api = installClipboard({
      readText: vi.fn().mockResolvedValue(""),
      read: vi.fn().mockResolvedValue([picture]),
    });
    const content = await readSystemClipboard();
    expect(content?.kind).toBe("image");
    if (content?.kind === "image") {
      expect(content.file.type).toBe("image/png");
      expect(content.file.size).toBe(3);
    }
    api.read.mockResolvedValue([picture, clipboardItem([CLIPBOARD_MIME], JSON_WITH_TEXT)]);
    await expect(readSystemClipboard()).resolves.toEqual({ kind: "elements", json: JSON_WITH_TEXT });
  });

  it("写：自定格式写不返回也照样结束，复制不会被挡住", async () => {
    vi.useFakeTimers();
    try {
      const api = installClipboard({
        write: vi.fn(() => new Promise<void>(() => {})),
      });
      installClipboardItem([CLIPBOARD_MIME]);
      const pending = writeSystemClipboard(JSON_WITH_TEXT);
      let settled = false;
      void pending.then(() => {
        settled = true;
      });
      await vi.advanceTimersByTimeAsync(799);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await expect(pending).resolves.toBe(false);
      expect(api.writeText).not.toHaveBeenCalled();
      expect(api.write).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

it("复制校订结果只写入原文，失败时返回 false", async () => {
  const clipboard = installClipboard();
  expect(await copyPlainText("第一行\n第二行")).toBe(true);
  expect(clipboard.writeText).toHaveBeenCalledWith("第一行\n第二行");
  expect(clipboard.write).not.toHaveBeenCalled();
  clipboard.writeText.mockRejectedValueOnce(new Error("denied"));
  expect(await copyPlainText("重试")).toBe(false);
});
