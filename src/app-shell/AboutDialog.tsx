import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { getAppInfo } from "@/lib/ipc";
import { noteLines, openReleases } from "@/lib/updater";
import type { UpdaterController } from "./useUpdater";
import mark from "@/mark.png";

/**
 * 「关于」对话框：应用标识与版本、应用内更新的状态与操作（检查 / 重启以更新 / 稍后）、发布页入口。
 * 入口是标题栏的应用标识与新版本标记。更新本身在 Rust 的更新器里跑（src-tauri/src/updater.rs），
 * 这里只按快照显示；浏览器联调桥里没有更新器，只给发布页入口。
 */
export function AboutDialog({
  open,
  onClose,
  updater,
}: {
  open: boolean;
  onClose: () => void;
  updater: UpdaterController;
}) {
  const { t } = useTranslation();
  // 更新器不可用时快照里没有版本号：退回 app_info 的版本
  const [fallbackVersion, setFallbackVersion] = useState<string | undefined>(undefined);
  const snapshot = updater.snapshot;
  const enabled = !!snapshot?.enabled;
  useEffect(() => {
    if (!open || snapshot?.currentVersion) return;
    let active = true;
    getAppInfo()
      .then((info) => {
        if (active) setFallbackVersion(info.version);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [open, snapshot?.currentVersion]);
  if (!open) return null;

  const version = snapshot?.currentVersion ?? fallbackVersion;
  // 更新器不可用（浏览器联调桥、开发构建）时统一按「未启用」显示
  const status = enabled && snapshot ? snapshot.status : "disabled";
  const percent = updater.percent ?? 0;
  let statusText: string | null = null;
  if (enabled && snapshot) {
    switch (snapshot.status) {
      case "ready":
        statusText = t("about.ready", { version: snapshot.version });
        break;
      case "downloading":
        statusText = t("about.found", { version: snapshot.version });
        break;
      case "installing":
        statusText = t("about.installing");
        break;
      case "up-to-date":
        statusText = t("about.upToDate");
        break;
      case "idle":
        statusText = t("about.idle");
        break;
      case "error":
        statusText = t("about.error", { message: snapshot.message });
        break;
      default:
        statusText = null;
    }
  } else {
    statusText = t("about.webOnly");
  }

  // 主按钮：有更新器时随状态变；没有更新器时不放（左下角的「发布页」链接就是出口，别出两个同名按钮）
  const primary = (() => {
    switch (status) {
      case "ready":
        return { label: t("about.install"), run: () => void updater.install() };
      case "checking":
        return { label: t("about.checking"), run: () => {}, disabled: true };
      case "downloading":
        return {
          label: t("about.downloading", { percent }),
          run: () => {},
          disabled: true,
        };
      case "installing":
        return { label: t("about.restarting"), run: () => {}, disabled: true };
      case "disabled":
        return null;
      default:
        return { label: t("about.check"), run: () => void updater.check() };
    }
  })();

  return (
    <Modal title={t("about.title")} onClose={onClose} className="w-96 max-w-full">
      <div className="flex flex-col gap-4 p-5 text-xs text-foreground">
        <div className="flex items-center gap-3">
          <img src={mark} width={40} height={40} alt="" draggable={false} />
          <div>
            <div className="text-base font-semibold">{t("app.name")}</div>
            {version ? (
              <div className="mt-0.5 text-muted-foreground">{t("about.version", { version })}</div>
            ) : null}
          </div>
        </div>
        <section className="border-t border-border pt-4" aria-live="polite">
          {statusText ? <p>{statusText}</p> : null}
          {snapshot?.status === "ready" && snapshot.notes ? (
            <ul className="mt-3 max-h-60 overflow-y-auto pl-5 text-muted-foreground">
              {noteLines(snapshot.notes).map((line, index) =>
                line.kind === "heading" ? (
                  <li key={index} className="mt-2 list-none font-medium first:mt-0 text-foreground">
                    {line.text}
                  </li>
                ) : line.kind === "item" ? (
                  <li key={index} className="list-disc">
                    {line.text}
                  </li>
                ) : (
                  <li key={index} className="list-none">
                    {line.text}
                  </li>
                ),
              )}
            </ul>
          ) : null}
          {updater.installFailed ? (
            <p role="alert" className="mt-2 text-destructive">
              {t("about.installFailed", { message: updater.installFailed })}
            </p>
          ) : null}
        </section>
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={openReleases}
            className="text-primary underline-offset-4 hover:underline"
          >
            {t("about.releases")}
          </button>
          <div className="flex gap-2">
            {status === "ready" ? (
              <Button
                variant="outline"
                onClick={() => {
                  updater.dismiss();
                  onClose();
                }}
              >
                {t("about.later")}
              </Button>
            ) : null}
            {primary ? (
              <Button onClick={primary.run} disabled={primary.disabled}>
                {primary.label}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </Modal>
  );
}
