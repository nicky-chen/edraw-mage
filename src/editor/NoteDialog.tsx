import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { NOTE_MAX_LENGTH } from "@/lib/linkRules";

/**
 * 「注释」对话框：多行文本，预填选中元素现有的注释。清空内容后确定 = 删除注释。
 * 确定 / 取消走常规路径，Esc 由对话框基座负责关闭。
 */
export function NoteDialog({
  initial,
  onApply,
  onClose,
}: {
  /** 选中元素现有的注释；没有为 null。 */
  initial: string | null;
  /** 应用注释（null 是删除注释）。失败时抛出，消息留在对话框里、不关。 */
  onApply: (note: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const textId = useId();
  const textRef = useRef<HTMLTextAreaElement>(null);
  const [value, setValue] = useState(initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 打开时光标落在注释框末尾（接着写比全选覆盖更常见）
  useEffect(() => {
    const textarea = textRef.current;
    if (!textarea) return;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  }, []);

  const submit = async () => {
    setBusy(true);
    setError(null);
    const note = value.trim();
    try {
      await onApply(note === "" ? null : note);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("note.title")} onClose={onClose} className="w-96">
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-2 p-4">
          <label htmlFor={textId} className="text-xs text-muted-foreground">
            {t("note.content")}
          </label>
          <textarea
            ref={textRef}
            id={textId}
            value={value}
            rows={6}
            maxLength={NOTE_MAX_LENGTH}
            placeholder={t("note.placeholder")}
            aria-invalid={error !== null}
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
            }}
            className="resize-none rounded-sm border border-border bg-background px-2 py-1 text-sm leading-5 text-foreground outline-none focus:border-primary"
          />
          <p className="text-xs text-muted-foreground">{t("note.hint")}</p>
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
          <Button type="submit" disabled={busy}>
            {t("common.confirm")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
