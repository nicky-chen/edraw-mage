import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";

/** 符号名称最多这么长（字符）：够写清楚，也不至于把面板的分区头顶出去。 */
const NAME_MAX = 60;

/**
 * 「存为符号」对话框：给要存进「我的库」的符号起个名字。名字是用户随手填的，原样用（不走翻译）。
 * `onSave` 失败（抛出）时原因留在对话框里、不关；与「我的库」里已有的符号同名时先提示会替换它。
 */
export function SaveSymbolDialog({
  existingNames,
  onSave,
  onClose,
}: {
  /** 「我的库」里已有的符号名。 */
  existingNames: readonly string[];
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();
  const replaces = trimmed !== "" && existingNames.includes(trimmed);

  // 打开时光标落在名称输入框里：对话框本体挂载时会把焦点收走（Modal 的约定），这里再接回来
  useEffect(() => inputRef.current?.focus(), []);

  const submit = async () => {
    if (trimmed === "") {
      setError(t("library.saveSymbolNameRequired"));
      return;
    }
    setBusy(true);
    try {
      await onSave(trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={t("library.saveSymbol")} onClose={onClose} className="w-80">
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <div className="flex flex-col gap-2 p-4">
          <label htmlFor={inputId} className="text-xs text-muted-foreground">
            {t("library.saveSymbolName")}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            value={name}
            maxLength={NAME_MAX}
            aria-invalid={error !== null}
            onChange={(event) => {
              setName(event.target.value);
              setError(null);
            }}
            className="h-8 rounded-sm border border-border bg-background px-2 text-sm text-foreground outline-none focus:border-primary"
          />
          <p className="text-xs text-muted-foreground">{t("library.saveSymbolNote")}</p>
          {replaces && <p className="text-xs text-foreground">{t("library.saveSymbolReplace")}</p>}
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
