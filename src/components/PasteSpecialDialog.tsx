import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import type { PasteFormat } from "@/lib/editorActions";

/** 「选择性粘贴」对话框拿到的现场：剪贴板里探出来的可粘贴格式。 */
export interface PasteSpecialDialogState {
  /** 还在探剪贴板。 */
  loading: boolean;
  /** 剪贴板现有内容能粘成的格式（按剪贴板内容给：形状 / 文本框 / 图片）。 */
  formats: PasteFormat[];
}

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
  const list = useRef<HTMLDivElement>(null);
  const prefix = useId();
  const [picked, setPicked] = useState<PasteFormat | null>(null);
  const current = picked ?? state.formats[0];
  const canSubmit = !state.loading && !!current;
  const label = t("ribbon.clipboard.pasteAs");
  useEffect(() => {
    const node = list.current;
    // 读取完成时，用户可能已经用 Tab 移到了取消按钮。
    if (canSubmit && node && node.closest('[role="dialog"]') === document.activeElement)
      node.focus();
  }, [canSubmit]);
  return (
    <Modal
      centeredTitle
      title={t("ribbon.clipboard.pasteSpecialTitle")}
      onClose={onClose}
      className="w-selection-dialog max-w-full max-h-full"
    >
      <form
        className="flex min-h-0 flex-col text-menu"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSubmit && current) onConfirm(current);
        }}
      >
        <div className="min-h-0 overflow-auto px-6 pt-1">
          <div className="mb-2 leading-5">{label}</div>
          <div
            ref={list}
            className="h-paste-list overflow-auto rounded-md border border-border p-1 focus:outline-none"
            role="listbox"
            aria-label={label}
            aria-busy={state.loading}
            aria-activedescendant={current ? prefix + current : undefined}
            tabIndex={canSubmit ? 0 : -1}
            onKeyDown={(event) => {
              if (!current) return;
              const index = state.formats.indexOf(current);
              const last = state.formats.length - 1;
              switch (event.key) {
                case "Home":
                  setPicked(state.formats[0]);
                  break;
                case "End":
                  setPicked(state.formats[last]);
                  break;
                case "ArrowUp":
                  setPicked(state.formats[Math.max(0, index - 1)]);
                  break;
                case "ArrowDown":
                  setPicked(state.formats[Math.min(last, index + 1)]);
                  break;
                case "Enter":
                  onConfirm(current);
                  break;
                default:
                  return;
              }
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            {!canSubmit && (
              <p role="status" className="px-4 py-1.5 text-muted-foreground">
                {t(state.loading ? "ribbon.clipboard.reading" : "ribbon.clipboard.empty")}
              </p>
            )}
            {state.formats.map((format) => (
              <div
                key={format}
                role="option"
                id={prefix + format}
                aria-selected={current === format}
                className={cn(
                  "flex h-7 select-none items-center rounded-sm px-4 hover:bg-menu-hover",
                  current === format &&
                    state.formats.length > 1 &&
                    "bg-accent text-accent-foreground",
                )}
                onClick={() => {
                  setPicked(format);
                  list.current?.focus();
                }}
                onDoubleClick={() => onConfirm(format)}
              >
                {t(format === "image" ? "ribbon.selectByKind.image" : "ribbon.clipboard.formats." + format)}
              </div>
            ))}
          </div>
        </div>
        <div className="flex shrink-0 justify-end gap-4 p-6">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            className="w-selection-action"
            onClick={onClose}
          >
            {t("ribbon.dialog.cancel")}
          </Button>
          <Button type="submit" size="sm" className="w-selection-action" disabled={!canSubmit}>
            {t("ribbon.dialog.ok")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
