import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { ElementKind } from "@/lib/editorActions";

/** 能按它选的种类（与渲染项的 `kind` 同一组取值）。 */
const KINDS: readonly ElementKind[] = ["shape", "connector", "text"];

/**
 * 「按类型选择」对话框：勾选要选中的元素种类（形状 / 连接线 / 文本框），可以一键全选；
 * 确定后把勾上的种类交给 `onConfirm`（按页面顺序）。一种都没勾时不能确定。
 */
export function SelectByKindDialog({
  onConfirm,
  onClose,
}: {
  onConfirm: (kinds: ElementKind[]) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [checked, setChecked] = useState<ReadonlySet<ElementKind>>(() => new Set(KINDS));
  const all = checked.size === KINDS.length;

  const toggle = (kind: ElementKind) =>
    setChecked((current) => {
      const next = new Set(current);
      if (next.has(kind)) next.delete(kind);
      else next.add(kind);
      return next;
    });

  return (
    <Modal title={t("ribbon.selectByKind.title")} onClose={onClose} className="w-80">
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (checked.size > 0) onConfirm(KINDS.filter((kind) => checked.has(kind)));
        }}
      >
        <div className="flex flex-col gap-2 p-4 text-sm">
          <label className="flex items-center gap-2">
            <input
              type="checkbox"
              checked={all}
              aria-label={t("ribbon.selectByKind.all")}
              onChange={() => setChecked(all ? new Set() : new Set(KINDS))}
            />
            {t("ribbon.selectByKind.all")}
          </label>
          <div className="flex flex-col gap-2 pl-6">
            {KINDS.map((kind) => (
              <label key={kind} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={checked.has(kind)}
                  aria-label={t(`ribbon.selectByKind.${kind}`)}
                  onChange={() => toggle(kind)}
                />
                {t(`ribbon.selectByKind.${kind}`)}
              </label>
            ))}
          </div>
        </div>
        <div className="flex justify-end gap-2 border-t border-border p-3">
          <Button variant="outline" onClick={onClose}>
            {t("ribbon.dialog.cancel")}
          </Button>
          <Button type="submit" disabled={checked.size === 0}>
            {t("ribbon.dialog.ok")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
