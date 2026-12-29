import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { UNDO_HINT_MS, undoHintText, type UndoHint } from "@/lib/undoHint";

/**
 * 删除 / 剪切之后的提示条（画布底部居中，避开右下角的页面导航器）：「已删除 N 个元素」加一个「撤销」。
 * `hint` 随撤销栈顶算出来，历史一变（撤销、重做、再改图）它就不是同一步，提示条收起；停一会儿也自己消失。
 * 点「撤销」把整条 `hint`（哪一步：深度 / 种类 / 数量）交给 `onUndo`，由调用方核对栈顶后再撤。
 */
export function UndoHintBar({
  hint,
  onUndo,
}: {
  hint: UndoHint | null;
  onUndo: (hint: UndoHint) => void;
}) {
  const { t } = useTranslation();
  const key = hint?.key ?? null;
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (!key) {
      setShown(null);
      return;
    }
    setShown(key);
    const timer = window.setTimeout(
      () => setShown((current) => (current === key ? null : current)),
      UNDO_HINT_MS,
    );
    return () => window.clearTimeout(timer);
  }, [key]);
  if (!hint || shown !== key) return null;
  return (
    <div className="pointer-events-none absolute inset-x-0 bottom-4 z-20 flex justify-center">
      <div
        role="status"
        data-undo-hint=""
        className="pointer-events-auto flex items-center gap-3 rounded-md border border-border bg-background px-3 py-2 text-xs text-foreground shadow-lg"
      >
        <span>{undoHintText(hint, t)}</span>
        <Button size="sm" variant="ghost" onClick={() => onUndo(hint)}>
          {t("qat.undo")}
        </Button>
      </div>
    </div>
  );
}
