import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { docSetTags } from "@/lib/ipc";

/**
 * 文档标签对话框（标题栏文档标签的右键「标签…」打开）：一行逗号分隔的标签文本，
 * 保存时交给引擎整理（去空白、去重、限长）并写库。
 */
export function TagsDialog({
  doc,
  onClose,
  onSaved,
}: {
  doc: { id: string; title: string; tags: string[] };
  onClose: () => void;
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState(doc.tags.join("，"));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const confirm = async () => {
    if (saving) return;
    setSaving(true);
    setError(null);
    const tags = text
      .split(/[,，\n]/)
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    try {
      await docSetTags({ id: doc.id, tags });
      onSaved();
      onClose();
    } catch (reason) {
      setError(
        t("tags.failed", { reason: reason instanceof Error ? reason.message : String(reason) }),
      );
    } finally {
      setSaving(false);
    }
  };
  return (
    <Modal title={t("tags.title")} onClose={onClose} className="w-96 max-w-full">
      <div className="flex flex-col gap-3 p-5 text-xs text-foreground">
        <p className="truncate text-muted-foreground" title={doc.title}>
          {doc.title}
        </p>
        <label className="flex flex-col gap-1">
          <span>{t("tags.label")}</span>
          <input
            autoFocus
            type="text"
            aria-label={t("tags.title")}
            value={text}
            placeholder={t("tags.placeholder")}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void confirm();
              }
            }}
            className="h-8 rounded-sm border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
          />
        </label>
        <p className="text-muted-foreground">{t("tags.hint")}</p>
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 border-t border-border p-3">
        <Button variant="outline" onClick={onClose}>
          {t("tags.cancel")}
        </Button>
        <Button disabled={saving} onClick={() => void confirm()}>
          {t("tags.save")}
        </Button>
      </div>
    </Modal>
  );
}
