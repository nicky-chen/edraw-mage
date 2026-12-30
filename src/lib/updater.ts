import { isTauri } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { linkOpen } from "@/lib/ipc";
import type { InstallFailed } from "@/lib/types/bindings/InstallFailed";
import type { UpdaterProgress } from "@/lib/types/bindings/UpdaterProgress";
import type { UpdaterSnapshot } from "@/lib/types/bindings/UpdaterSnapshot";

// 应用内更新在前端这一侧的事：事件订阅、「稍后」的本地记忆、发行说明的拆行。
// 状态机在 Rust（src-tauri/src/updater.rs）；这里不做判定，只把快照和事件整理给界面。
// 浏览器联调桥里没有更新器（拿不到事件、命令也只回「不可用」），所有订阅在那里都是空操作。

/** 状态快照事件，载荷与 `updaterGetState()` 的返回同形。 */
export const UPDATER_STATE_EVENT = "updater://state";
/** 下载进度事件。 */
export const UPDATER_PROGRESS_EVENT = "updater://progress";
/** 安装失败事件（`updater_install` 立刻返回，失败只能靠它知道）。 */
export const UPDATER_INSTALL_FAILED_EVENT = "updater://install-failed";
/** 发布页：关于对话框里指过去。 */
export const RELEASES_URL = "https://github.com/nicky-chen/edraw-mage/releases";
/** 对哪个版本点过「稍后」：同一个版本不再在标题栏亮标记（记在浏览器本地）。 */
const DISMISSED_KEY = "edraw-mage:update:dismissed";

export type Unsubscribe = UnlistenFn;

const noop: Unsubscribe = () => {};

/** 标题栏要亮的新版本号：已下载就绪、且用户没对这个版本点过「稍后」；否则 null。 */
export function badgeVersion(
  snapshot: UpdaterSnapshot | null | undefined,
  dismissed: string | null,
): string | null {
  if (snapshot?.status !== "ready") return null;
  return snapshot.version === dismissed ? null : snapshot.version;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function readDismissed(storage: StorageLike | undefined = safeStorage()): string | null {
  return storage?.getItem(DISMISSED_KEY) ?? null;
}

/** 记住 / 清掉「稍后」的版本。 */
export function writeDismissed(
  version: string | null,
  storage: StorageLike | undefined = safeStorage(),
): void {
  if (!storage) return;
  if (version) storage.setItem(DISMISSED_KEY, version);
  else storage.removeItem(DISMISSED_KEY);
}

// 本地存储可能被禁用（隐私模式）或不存在（测试），拿不到就不记
function safeStorage(): StorageLike | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

export interface NoteLine {
  kind: "heading" | "item" | "text";
  text: string;
}

/**
 * 发行说明拆成可直接渲染的行。发版脚本生成的说明只有两种记号：`### 小标题` 与 `- 条目`
 * （scripts/lib/release-plan.mjs 的 releaseNotes）；用户 `--notes` 手写的说明原样按段落给。
 */
export function noteLines(notes: string | null | undefined): NoteLine[] {
  return (notes ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      if (line.startsWith("### ")) return { kind: "heading", text: line.slice(4).trim() };
      if (line.startsWith("- ")) return { kind: "item", text: line.slice(2).trim() };
      return { kind: "text", text: line };
    });
}

async function subscribe<T>(event: string, callback: (payload: T) => void): Promise<Unsubscribe> {
  if (!isTauri()) return noop;
  try {
    return await listen<T>(event, ({ payload }) => callback(payload));
  } catch {
    // 听不上（宿主不支持）：界面照样能从快照读状态，只是不实时
    return noop;
  }
}

/** 订阅状态快照。 */
export function onUpdaterState(
  callback: (snapshot: UpdaterSnapshot) => void,
): Promise<Unsubscribe> {
  return subscribe(UPDATER_STATE_EVENT, callback);
}

/** 订阅下载进度。 */
export function onUpdaterProgress(
  callback: (progress: UpdaterProgress) => void,
): Promise<Unsubscribe> {
  return subscribe(UPDATER_PROGRESS_EVENT, callback);
}

/** 订阅安装失败。 */
export function onUpdaterInstallFailed(
  callback: (failure: InstallFailed) => void,
): Promise<Unsubscribe> {
  return subscribe(UPDATER_INSTALL_FAILED_EVENT, callback);
}

/** 打开发布页：桌面端交给系统浏览器（页面内不跳外链），浏览器里新开标签。 */
export function openReleases(): void {
  if (isTauri()) void linkOpen({ url: RELEASES_URL }).catch(() => {});
  else window.open(RELEASES_URL, "_blank", "noopener,noreferrer");
}
