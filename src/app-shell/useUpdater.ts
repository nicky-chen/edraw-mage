import { useCallback, useEffect, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";

import { updaterCheck, updaterGetState, updaterInstall } from "@/lib/ipc";
import {
  badgeVersion,
  onUpdaterInstallFailed,
  onUpdaterProgress,
  onUpdaterState,
  readDismissed,
  writeDismissed,
  type Unsubscribe,
} from "@/lib/updater";
import type { UpdaterSnapshot } from "@/lib/types/bindings/UpdaterSnapshot";

export interface UpdaterController {
  /** 最近一次拿到的快照；还没拿到、或不在桌面端时是 null。 */
  snapshot: UpdaterSnapshot | null;
  /** 下载进度（0–100）；不在下载时是 null。 */
  percent: number | null;
  /** 标题栏要亮的新版本号：已下载就绪、且没对这个版本点过「稍后」。 */
  badge: string | null;
  /** 最近一次安装失败的原因；没失败过是 null。 */
  installFailed: string | null;
  check: () => Promise<void>;
  install: () => Promise<void>;
  /** 「稍后」：记住这个版本，标题栏不再亮标记（关于对话框里照旧能装）。 */
  dismiss: () => void;
}

/**
 * 应用内更新的前端状态：挂载时取一次快照，之后靠 `updater://*` 事件跟进。
 * 只在桌面端干活——浏览器联调桥里既没有事件，命令也只回「不可用」。
 */
export function useUpdater(): UpdaterController {
  const [snapshot, setSnapshot] = useState<UpdaterSnapshot | null>(null);
  const [percent, setPercent] = useState<number | null>(null);
  const [installFailed, setInstallFailed] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState<string | null>(() => readDismissed());

  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    const stops: Unsubscribe[] = [];
    const track = (subscription: Promise<Unsubscribe>) => {
      void subscription.then((stop) => (active ? stops.push(stop) : stop()));
    };
    void updaterGetState()
      .then((next) => {
        if (active) setSnapshot(next);
      })
      .catch(() => {});
    track(
      onUpdaterState((next) => {
        if (!active) return;
        setSnapshot(next);
        if (next.status !== "downloading") setPercent(null);
      }),
    );
    track(onUpdaterProgress((progress) => active && setPercent(progress.percent)));
    track(onUpdaterInstallFailed((failure) => active && setInstallFailed(failure.message)));
    return () => {
      active = false;
      for (const stop of stops) stop();
    };
  }, []);

  const check = useCallback(async () => {
    if (!isTauri()) return;
    setInstallFailed(null);
    await updaterCheck();
    // 事件比命令先到或晚到都可能：以命令返回后的快照为准
    const next = await updaterGetState().catch(() => null);
    if (next) setSnapshot(next);
  }, []);

  const install = useCallback(async () => {
    if (!isTauri()) return;
    setInstallFailed(null);
    await updaterInstall();
  }, []);

  const dismiss = useCallback(() => {
    if (snapshot?.status !== "ready") return;
    writeDismissed(snapshot.version);
    setDismissed(snapshot.version);
  }, [snapshot]);

  return {
    snapshot,
    percent,
    badge: badgeVersion(snapshot, dismissed),
    installFailed,
    check,
    install,
    dismiss,
  };
}
