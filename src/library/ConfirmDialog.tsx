import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";

/**
 * 确认对话框：一句说明 + 取消 / 确认。`onConfirm` 可以是异步的——进行中两个按钮都禁用；
 * 失败（抛出）时把原因留在对话框里，不关。
 */
export function ConfirmDialog({
  title,
  message,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  message: string;
  /** 确认按钮上的字（「删除」「替换」……）。 */
  confirmLabel: string;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    try {
      await onConfirm();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={title} onClose={onClose} className="w-80">
      <div className="flex min-h-0 flex-1 flex-col gap-3 p-4 text-sm text-foreground">
        <p>{message}</p>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
        <Button variant="secondary" disabled={busy} onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button variant="destructive" disabled={busy} onClick={() => void confirm()}>
          {confirmLabel}
        </Button>
      </div>
    </Modal>
  );
}
