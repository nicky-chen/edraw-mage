import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { getAppInfo } from "@/lib/ipc";
import mark from "./mark.svg";

// 占位首页：阶段 1 会替换为「首页 / 编辑器」外壳路由。
export default function App() {
  const { t } = useTranslation();
  const [status, setStatus] = useState<string | null>(null);

  useEffect(() => {
    getAppInfo()
      .then((info) => {
        setStatus(t("app.version", { version: info.version, os: info.os, arch: info.arch }));
      })
      .catch((error) => {
        console.error(error);
        setStatus(t("app.failed"));
      });
  }, [t]);

  return (
    <main className="grid h-full place-content-center justify-items-center bg-secondary">
      <img src={mark} width={88} height={88} alt="" />
      <h1 className="mt-4 text-2xl font-semibold">{t("app.name")}</h1>
      <p role="status" className="mt-2 min-h-6 text-sm text-muted-foreground">
        {status ?? t("app.connecting")}
      </p>
      <Button className="mt-4" variant="outline">
        {t("app.name")}
      </Button>
    </main>
  );
}
