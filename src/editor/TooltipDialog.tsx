import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { TOOLTIP_MAX_LENGTH } from "@/lib/linkRules";

const fieldClass =
  "min-w-0 w-full resize-y rounded-md border border-border bg-background px-2 py-1.5 text-sm outline-none focus:border-primary";

/**
 * 给一个图形设悬停提示：指针停在它上面一会儿弹出的那段文字。清空后确定就是删除。
 * 一步撤销（`element_tooltip_set`）。
 */
export function TooltipDialog({
  initial,
  onApply,
  onClose,
}: {
  initial: string | null;
  onApply: (tooltip: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(initial ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const over = Array.from(text).length > TOOLTIP_MAX_LENGTH;
  const apply = () => {
    // 去掉首尾空白；清空就是删除（引擎那边还会再校验一遍）
    const value = text.trim();
    setBusy(true);
    setError(null);
    // 引擎拒收（比如含控制字符）：把原因写出来，对话框不关
    void onApply(value || null)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)))
      .finally(() => setBusy(false));
  };
  return (
    <Modal title={t("tooltip.title")} onClose={onClose} className="w-96 max-w-full">
      <div className="flex flex-col gap-3 p-5 text-xs text-foreground">
        <label className="flex flex-col gap-1">
          <span>{t("tooltip.content")}</span>
          <textarea
            autoFocus
            aria-label={t("tooltip.content")}
            value={text}
            rows={5}
            placeholder={t("tooltip.placeholder")}
            className={fieldClass}
            onKeyDown={(event) => {
              // 回车在这里是换行；Cmd / Ctrl + 回车确定
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                if (!over && !busy) apply();
              }
            }}
            onChange={(event) => setText(event.target.value)}
          />
        </label>
        {error && <p role="alert" className="text-destructive">{error}</p>}
        <p className={over ? "text-destructive" : "text-muted-foreground"}>
          {over ? t("tooltip.tooLong", { max: TOOLTIP_MAX_LENGTH }) : t("tooltip.hint")}
        </p>
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button variant="outline" onClick={onClose}>
          {t("ribbon.dialog.cancel")}
        </Button>
        <Button disabled={over || busy} onClick={apply}>
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
