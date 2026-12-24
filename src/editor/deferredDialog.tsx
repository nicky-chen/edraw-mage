import { useEffect, useState, type ComponentType } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";

/** 只复用已载入的组件，不保存任何文档或对话框参数。 */
export function deferredDialog<P extends { close: () => void }>(load: () => Promise<ComponentType<P>>) {
  let cached: ComponentType<P> | undefined;
  let pending: Promise<ComponentType<P>> | undefined;
  return function DeferredDialog(props: P) {
    const { t } = useTranslation();
    const [dialog, setDialog] = useState<ComponentType<P> | "failed" | undefined>(() => cached);
    const [slow, setSlow] = useState(false);
    useEffect(() => {
      if (dialog) return;
      let live = true;
      const timer = window.setTimeout(() => setSlow(true), 180);
      pending ??= load().finally(() => { pending = undefined; });
      void pending.then(
        (component) => {
          cached = component;
          if (live) setDialog(() => component);
        },
        () => { if (live) setDialog("failed"); },
      );
      return () => {
        live = false;
        window.clearTimeout(timer);
      };
    }, [dialog]);

    if (dialog === "failed") {
      return (
        <Modal title={t("app.toolUnavailable")} onClose={props.close} className="w-80">
          <div className="flex justify-end gap-2 p-4">
            <Button variant="outline" onClick={props.close}>{t("common.close")}</Button>
            <Button onClick={() => setDialog(undefined)}>{t("start.retry")}</Button>
          </div>
        </Modal>
      );
    }
    if (!dialog) return <Waiting slow={slow} close={props.close} />;
    const Dialog = dialog;
    return <Dialog {...props} />;
  };
}

/** 先隔离按键，只有等待时间较长时才显示带关闭按钮的窗口。 */
function Waiting({ slow, close }: { slow: boolean; close: () => void }) {
  const { t } = useTranslation();
  useEffect(() => {
    if (slow) return;
    const block = (event: KeyboardEvent) => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === "Escape") close();
    };
    window.addEventListener("keydown", block, true);
    return () => window.removeEventListener("keydown", block, true);
  }, [close, slow]);
  if (!slow) return (
    <div role="dialog" aria-modal="true" aria-busy="true" aria-label={t("app.openingTool")}
      className="absolute inset-0 z-50" onClick={close} />
  );
  return (
    <Modal title={t("app.openingTool")} onClose={close} className="w-80">
      <div role="progressbar" aria-label={t("app.openingTool")} className="h-1 bg-accent" />
    </Modal>
  );
}
