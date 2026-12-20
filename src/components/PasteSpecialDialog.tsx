import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { PasteFormat } from "@/lib/editorActions";

/** 「选择性粘贴」对话框拿到的现场：剪贴板里探出来的可粘贴格式。 */
export interface PasteSpecialDialogState {
  /** 还在探剪贴板。 */
  loading: boolean;
  /** 剪贴板现有内容能粘成的格式（按剪贴板内容给：形状 / 文本框）。 */
  formats: PasteFormat[];
  /** 系统剪贴板里的纯文本（选「文本框」时粘它）。 */
  text: string | null;
}

/**
 * 「选择性粘贴」对话框：按剪贴板现有内容列出能粘成的格式（单选）——应用内的图形数据「形状」、
 * 别的应用的纯文本「文本框」；确定后按选中的格式粘。剪贴板是空的就说没有可粘贴的内容。
 */
export function PasteSpecialDialog({
  state,
  onConfirm,
  onClose,
}: {
  state: PasteSpecialDialogState;
  onConfirm: (format: PasteFormat) => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [picked, setPicked] = useState<PasteFormat>(state.formats[0] ?? "elements");
  // 探剪贴板是异步的：格式到了之后，原先选的不在列表里就退到第一项
  const current = state.formats.includes(picked) ? picked : state.formats[0];
  const nothing = !state.loading && state.formats.length === 0;

  return (
    <Modal title={t("ribbon.clipboard.pasteSpecialTitle")} onClose={onClose} className="w-80">
      <div className="flex flex-col gap-2 p-4 text-sm">
        <span className="text-muted-foreground">{t("ribbon.clipboard.pasteAs")}</span>
        {state.loading && (
          <p className="text-xs text-muted-foreground">{t("ribbon.clipboard.reading")}</p>
        )}
        {nothing && <p className="text-xs text-muted-foreground">{t("ribbon.clipboard.empty")}</p>}
        {!state.loading &&
          state.formats.map((format) => (
            <label key={format} className="flex items-center gap-2">
              <input
                type="radio"
                name="paste-special-format"
                checked={current === format}
                aria-label={t(`ribbon.clipboard.formats.${format}`)}
                onChange={() => setPicked(format)}
              />
              {t(`ribbon.clipboard.formats.${format}`)}
            </label>
          ))}
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button variant="outline" onClick={onClose}>
          {t("ribbon.dialog.cancel")}
        </Button>
        <Button
          disabled={state.loading || current === undefined}
          onClick={() => current && onConfirm(current)}
        >
          {t("ribbon.dialog.ok")}
        </Button>
      </div>
    </Modal>
  );
}
