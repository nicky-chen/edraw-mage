// 与系统剪贴板互通：把引擎剪贴板里的图形写出去、把外面的内容读进来。
//
// 引擎不碰系统剪贴板（纯 Rust，不依赖桌面壳）：这里经 `clipboard_export` / `clipboard_import`
// 与引擎交换内容，系统剪贴板本身只用浏览器的异步剪贴板 API。联调桥与桌面壳对这套 API 的支持
// 程度不一样，所以每个调用都容错：读不到、写不进一律当作没有，调用方退回应用内剪贴板——
// 不能因为剪贴板抛错挡住复制粘贴。
//
// 写：优先自定格式（`application/x-edraw-mage+json`）+ 一段人类可读的纯文本；环境不认自定格式
// 时退回 `writeText`，内容是带可识别前缀的信封（前缀 + Base64）。
// 读：先 `readText`（不用权限提示）——是信封就是我们的图形数据；纯文本的第一行是我们的签名
// 说明这份剪贴板是用自定格式写的，这时才去 `read()` 取图形数据（它可能弹权限），取不到就当作
// 读不到（那段文字只是摘要，不能当纯文本粘）；非空文字按纯文本处理，空文字时再找图片。

import { isImageFile } from "@/lib/imageAssets";
import { clipboardExport } from "@/lib/ipc";
import type { Element } from "@/lib/types/bindings/Element";

/**
 * 一次剪贴板调用最多等这么久。有的内核在窗口不是键盘焦点时，读写的 Promise 既不返回也不报错
 * （联调桥的内嵌浏览器就是这样）：等过头就当作没做成，调用方照常退回应用内剪贴板——粘贴、
 * 「选择性粘贴」不能被卡住。
 */
const CLIPBOARD_TIMEOUT_MS = 800;

/** 一组剪贴板调用的截止时刻：一次读取里的纯文本、自定格式共用，总共只等一个时限。 */
type Deadline = number;

const newDeadline = (): Deadline => Date.now() + CLIPBOARD_TIMEOUT_MS;

/**
 * 给一次剪贴板调用加上时限：过了截止时刻还没结果（或者已经过了截止时刻）就按 `fallback` 算。
 */
async function withinTimeout<T>(
  work: () => Promise<T>,
  fallback: T,
  deadline: Deadline,
): Promise<T> {
  const remaining = deadline - Date.now();
  if (remaining <= 0) return fallback;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<T>((resolve) => {
    timer = setTimeout(() => resolve(fallback), remaining);
  });
  try {
    return await Promise.race([work(), timedOut]);
  } finally {
    clearTimeout(timer);
  }
}

/** 图形数据的自定 MIME。 */
export const CLIPBOARD_MIME = "application/x-edraw-mage+json";
/** Chromium 系只认带 `web ` 前缀的网页自定义格式：两种写法都试。 */
const WEB_CLIPBOARD_MIME = `web ${CLIPBOARD_MIME}`;
/** 纯文本里的签名：人类可读的摘要以它开头，读的时候凭它认出「这是我们的剪贴板」。 */
export const CLIPBOARD_SIGNATURE = "edraw-mage-clipboard:v1";
/** `writeText` 退路的信封前缀：前缀 + 图形数据的 Base64。 */
const ENVELOPE_PREFIX = `${CLIPBOARD_SIGNATURE}:`;

/** 从系统剪贴板读到的内容：我们的图形数据（元素数组的 JSON），别的应用的纯文本（连同同在的
 *  HTML——带图的网页粘贴要它，见 `lib/htmlPaste`），或一张图片。 */
export type SystemClipboardContent =
  | { kind: "elements"; json: string }
  | { kind: "text"; text: string; html?: string }
  | { kind: "image"; file: File };

type ClipboardItemConstructor = new (items: Record<string, Blob>) => ClipboardItem;

/** 能不能用异步剪贴板 API（非安全上下文、旧内核里 `navigator.clipboard` 不存在）。 */
function systemClipboard(): Clipboard | null {
  return typeof navigator !== "undefined" && navigator.clipboard ? navigator.clipboard : null;
}

/** 只检查能力。在用户点击粘贴之前不读内容，也不请求权限。 */
export function canReadSystemClipboard(): boolean {
  const clipboard = systemClipboard();
  return typeof clipboard?.readText === "function" || typeof clipboard?.read === "function";
}

/** 把图形数据的 JSON 与一段纯文本写成 Base64 信封 / 从信封里取回 JSON（不是信封返回 null）。 */
export function wrapInEnvelope(json: string): string {
  return ENVELOPE_PREFIX + toBase64(json);
}

export function unwrapEnvelope(text: string): string | null {
  if (!text.startsWith(ENVELOPE_PREFIX)) return null;
  try {
    return fromBase64(text.slice(ENVELOPE_PREFIX.length));
  } catch {
    return null;
  }
}

function toBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  // fromCharCode 的实参不能太多：分段拼
  for (let at = 0; at < bytes.length; at += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(at, at + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(encoded: string): string {
  const binary = atob(encoded.trim());
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

const isOurMime = (type: string) => type === CLIPBOARD_MIME || type === WEB_CLIPBOARD_MIME;

/**
 * 这个环境认哪种自定格式的写法。`ClipboardItem.supports` 在就问它（Chromium 系只认带 `web `
 * 前缀的）；不在就先按标准写法试，写的时候不认会抛错，自然退到信封。都不认返回 null。
 */
async function writableMime(Item: ClipboardItemConstructor, deadline: Deadline): Promise<string | null> {
  const supports = (Item as unknown as { supports?: (type: string) => Promise<boolean> }).supports;
  if (!supports) return CLIPBOARD_MIME;
  for (const type of [CLIPBOARD_MIME, WEB_CLIPBOARD_MIME]) {
    try {
      if (await withinTimeout(async () => supports.call(Item, type), false, deadline)) return type;
    } catch {
      // 问不出来就当下一种
    }
  }
  return null;
}

/** 图形数据的人类可读摘要：签名行 + 每个带文字的元素一行（图形里的文字、连接线标注、文本框）。 */
export function describeClipboard(json: string): string {
  const lines = [CLIPBOARD_SIGNATURE];
  try {
    const elements = JSON.parse(json) as Element[];
    for (const element of elements) {
      const content = "text" in element && element.text ? element.text.content.trim() : "";
      if (content) lines.push(content);
    }
  } catch {
    // 不是元素数组：只留签名行
  }
  return lines.join("\n");
}

/**
 * 把图形数据写进系统剪贴板。自定格式 + 人类可读的纯文本；环境不认自定格式时退回信封。
 * 返回有没有写进去——写不进去调用方也不必在意（应用内剪贴板照常可用）。
 */
export async function writeSystemClipboard(json: string): Promise<boolean> {
  const clipboard = systemClipboard();
  if (!clipboard) return false;
  const Item = (typeof ClipboardItem === "undefined" ? undefined : ClipboardItem) as
    ClipboardItemConstructor | undefined;
  const deadline = newDeadline();
  try {
    const type = Item ? await writableMime(Item, deadline) : null;
    if (Item && type) {
      return await withinTimeout(async () => {
        await clipboard.write([
          new Item({
            [type]: new Blob([json], { type: CLIPBOARD_MIME }),
            "text/plain": new Blob([describeClipboard(json)], { type: "text/plain" }),
          }),
        ]);
        return true;
      }, false, deadline);
    }
  } catch {
    // 自定格式写不进去：退到信封
  }
  try {
    return await withinTimeout(async () => {
      await clipboard.writeText(wrapInEnvelope(json));
      return true;
    }, false, deadline);
  } catch {
    return false;
  }
}

/** 读系统剪贴板里的纯文本；读不到返回 null。 */
async function readPlainText(clipboard: Clipboard, deadline: Deadline): Promise<string | null> {
  try {
    return await withinTimeout(() => clipboard.readText(), null, deadline);
  } catch {
    return null;
  }
}

/** 系统粘贴事件的数据只在回调中有效，立刻取出文件或字符串。 */
export function pastedContent(data: DataTransfer): SystemClipboardContent | null {
  const plain = data.getData("text/plain");
  const envelope = unwrapEnvelope(plain);
  if (envelope !== null) return { kind: "elements", json: envelope };
  if (plain.startsWith(CLIPBOARD_SIGNATURE)) {
    const json = data.getData(CLIPBOARD_MIME) || data.getData(WEB_CLIPBOARD_MIME);
    return json ? { kind: "elements", json } : null;
  }
  const html = data.getData("text/html");
  if (plain.trim())
    return { kind: "text", text: plain.replace(/\r\n?/g, "\n"), ...(html ? { html } : {}) };
  const file = Array.from(data.files).find(isImageFile);
  return file ? { kind: "image", file } : null;
}

/** 先读文字。摘要、无文字或只能按条目读取时才请求完整剪贴板权限。 */
export async function readSystemClipboard(desktopWebKit = false): Promise<SystemClipboardContent | null> {
  const clipboard = systemClipboard();
  if (!clipboard) return null;
  // macOS 工具栏触发的读取需要给系统「粘贴」菜单留出确认时间。失焦仍用短时限。
  const deadline = desktopWebKit && document.hasFocus() ? Date.now() + 8000 : newDeadline();
  const plain = await readPlainText(clipboard, deadline);
  if (plain !== null) {
    const envelope = unwrapEnvelope(plain);
    if (envelope !== null) return { kind: "elements", json: envelope };
  }
  if (!plain || plain.startsWith(CLIPBOARD_SIGNATURE)) {
    if (typeof clipboard.read !== "function") return null;
    try {
      const items = await withinTimeout(() => clipboard.read(), [], deadline);
      for (const item of items) {
        const type = item.types.find(isOurMime);
        if (!type) continue;
        const json = await withinTimeout(async () => (await item.getType(type)).text(), null, deadline);
        return json === null ? null : { kind: "elements", json };
      }
      if (plain) return null;
      for (const item of items) {
        const type = item.types.find(type => isImageFile({ type, name: "" }));
        if (!type) continue;
        const blob = await withinTimeout(() => item.getType(type), null, deadline);
        if (!blob) return null;
        const ext = type.slice("image/".length).split("+")[0];
        return { kind: "image", file: new File([blob], "clipboard." + ext, { type }) };
      }
    } catch {
      // 无读取权限，交给应用内剪贴板。
    }
    return null;
  }
  if (plain.trim() === "") return null;
  // 统一换行：Windows 的 \r\n 与旧 Mac 的 \r 都当 \n
  const html = await readHtml(clipboard, deadline);
  return { kind: "text", text: plain.replace(/\r\n?/g, "\n"), ...(html ? { html } : {}) };
}

/** 与文字同在的 HTML。只在读取权限已经给了时才问：`read()` 没授权时会弹权限框，普通文字粘贴
 *  不该惊动用户；查不了权限的内核（WebKit 等）按没授权算——桌面 macOS 走原生粘贴事件，HTML 直接拿到。 */
async function readHtml(clipboard: Clipboard, deadline: number): Promise<string | undefined> {
  if (typeof clipboard.read !== "function" || typeof navigator.permissions?.query !== "function") return undefined;
  try {
    const state = await navigator.permissions.query({ name: "clipboard-read" as PermissionName });
    if (state.state !== "granted") return undefined;
  } catch {
    return undefined;
  }
  try {
    const items = await withinTimeout(() => clipboard.read(), [], deadline);
    for (const item of items) {
      const type = item.types.find((candidate) => candidate === "text/html");
      if (!type) continue;
      const html = await withinTimeout(async () => (await item.getType(type)).text(), null, deadline);
      return html ?? undefined;
    }
  } catch {
    // 读不到就当没有
  }
  return undefined;
}

/** 等待这一次的剪切或复制成功，失败时不导出上一份内容。 */
async function copiedElements(pending: Promise<unknown>): Promise<string | null> {
  try {
    if (!(await pending)) return null;
    const json = await clipboardExport();
    return json && json !== "[]" ? json : null;
  } catch {
    return null;
  }
}

export async function copyEngineClipboardToSystem(
  pending: Promise<unknown> = Promise.resolve(true),
  desktopWebKit = false,
): Promise<boolean> {
  const elements = copiedElements(pending);
  const clipboard = systemClipboard();
  if (desktopWebKit && clipboard?.write && typeof ClipboardItem !== "undefined") {
    // WKWebView 在 IPC 返回后已经丢失用户激活。先在点击栈内 write，由 Promise 补齐信封。
    const deadline = newDeadline();
    const text = withinTimeout(() => elements, null, deadline).then((json) => {
      if (!json) throw new Error("Clipboard data unavailable");
      return new Blob([wrapInEnvelope(json)], { type: "text/plain" });
    });
    // 构造器同步拒绝 Promise 时，也要接住稍后到达的失败。
    void text.catch(() => undefined);
    try {
      const item = new ClipboardItem({ "text/plain": text });
      return await withinTimeout(async () => {
        await clipboard.write([item]);
        return true;
      }, false, deadline);
    } catch {
      return false;
    }
  }
  const json = await elements;
  return json ? writeSystemClipboard(json) : false;
}

/** 识别结果按纯文本复制，不改引擎里的图形剪贴板。 */
export async function copyPlainText(text: string): Promise<boolean> {
  const clipboard = systemClipboard();
  if (!clipboard) return false;
  try {
    return await withinTimeout(async () => {
      await clipboard.writeText(text);
      return true;
    }, false, newDeadline());
  } catch {
    return false;
  }
}

/** 在点击时发起系统写入，允许 WebKit 等待本地渲染完成。失败时不覆盖内部图形。 */
export async function copyPng(render: () => Promise<Uint8Array<ArrayBuffer>>): Promise<boolean> {
  return copyImage("image/png", render);
}

/** 选区的 SVG 写进系统剪贴板：能直接贴进支持矢量图的软件。 */
export async function copySvg(render: () => Promise<Uint8Array<ArrayBuffer>>): Promise<boolean> {
  return copyImage("image/svg+xml", render);
}

async function copyImage(
  mime: "image/png" | "image/svg+xml",
  render: () => Promise<Uint8Array<ArrayBuffer>>,
): Promise<boolean> {
  try {
    const clipboard = navigator.clipboard;
    if (!clipboard?.write || typeof ClipboardItem === "undefined") return false;
    const image = render().then((data) => new Blob([data], { type: mime }));
    // 构造器或权限检查可能先于图像完成就拒绝请求。
    void image.catch(() => undefined);
    return await withinTimeout(async () => {
      await clipboard.write([new ClipboardItem({ [mime]: image })]);
      return true;
    }, false, newDeadline());
  } catch {
    return false;
  }
}
