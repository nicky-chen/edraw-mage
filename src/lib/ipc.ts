// 与后端通信的唯一入口。
//
// 桌面端（Tauri 壳）走 IPC；普通浏览器里走联调桥——`pnpm dev:webui` 在同源提供页面与
// `POST /ipc/:command`。两条通道的入参、返回值、错误格式完全一致，业务代码不必区分。
//
// 新增命令：Rust 侧写好命令与联调桥路由后，在这里加一个带类型的包装函数；
// 类型一律从 `@/lib/types/bindings` 导入（ts-rs 生成），不要手写。

import { invoke, isTauri } from "@tauri-apps/api/core";

import type { AppInfo } from "@/lib/types/bindings/AppInfo";
import type { DocSummary } from "@/lib/types/bindings/DocSummary";
import type { NewDocRequest } from "@/lib/types/bindings/NewDocRequest";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

/** 后端错误。`code` 对应 Rust `AppError::code()`，`message` 可直接展示。 */
export class IpcError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "IpcError";
    this.code = code;
  }
}

/** 两条通道的错误形态归一：后端的 `{ code, message }` 原样保留，其余一律算 unknown。 */
function toIpcError(raw: unknown): IpcError {
  if (raw instanceof IpcError) return raw;
  if (typeof raw === "object" && raw !== null && "code" in raw && "message" in raw) {
    const { code, message } = raw as { code: unknown; message: unknown };
    if (typeof code === "string" && typeof message === "string") {
      return new IpcError(code, message);
    }
  }
  // Error 取 message（`String(err)` 会带上 "TypeError: " 这类前缀，不该展示给用户）。
  const message = raw instanceof Error ? raw.message : String(raw);
  return new IpcError("unknown", message);
}

/** 联调桥通道：同源 `POST /ipc/:command`，请求体就是 Tauri `invoke` 的参数对象。 */
async function callBridge<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const response = await fetch(`/ipc/${encodeURIComponent(command)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(args ?? {}),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw toIpcError(payload ?? new Error(`HTTP ${response.status}`));
  }
  return payload as T;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return isTauri() ? await invoke<T>(command, args) : await callBridge<T>(command, args);
  } catch (error) {
    throw toIpcError(error);
  }
}

/** 客户端版本与平台。 */
export function getAppInfo(): Promise<AppInfo> {
  return call<AppInfo>("app_info");
}

/** 新建文档，暂只支持空白模板（A4 横向）。 */
export function newDocument(
  req: NewDocRequest = { template: null, title: null },
): Promise<DocSummary> {
  return call<DocSummary>("doc_new", { req });
}

/** 当前页全量场景：文档摘要、页面信息、渲染项。只在打开文档或切页时调用。 */
export function getScene(): Promise<SceneDto> {
  return call<SceneDto>("scene_get");
}
