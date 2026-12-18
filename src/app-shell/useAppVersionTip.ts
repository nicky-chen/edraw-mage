import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { getAppInfo } from "@/lib/ipc";

/** 读取后端版本信息，拼成标题栏提示；拿不到（比如联调桥没启动）时为 undefined。 */
export function useAppVersionTip(): string | undefined {
  const { t } = useTranslation();
  const [tip, setTip] = useState<string | undefined>(undefined);
  useEffect(() => {
    let cancelled = false;
    getAppInfo()
      .then((info) => {
        if (!cancelled)
          setTip(t("app.version", { version: info.version, os: info.os, arch: info.arch }));
      })
      .catch((error: unknown) => {
        if (!cancelled) console.warn("[app] version info unavailable", error);
      });
    return () => {
      cancelled = true;
    };
  }, [t]);
  return tip;
}
