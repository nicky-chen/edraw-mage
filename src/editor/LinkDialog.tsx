import { useEffect, useId, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { LINK_MAX_LENGTH, linkProblem, type LinkProblem } from "@/lib/linkRules";

import { useModifier } from "./shortcuts";

/**
 * 「超链接」对话框：输入框预填选中元素现有的链接；确定前先在本地校验一次（后端还会再校验）。
 * 「去掉链接」把链接清掉，确定 / 取消走常规路径，Esc 由对话框基座负责关闭。
 */
export function LinkDialog({
  initial,
  onApply,
  onClose,
}: {
  /** 选中元素现有的链接；没有为 null。 */
  initial: string | null;
  /** 应用链接（null 是去掉链接）。失败时抛出，消息留在对话框里、不关。 */
  onApply: (link: string | null) => Promise<void>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const mod = useModifier();
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // 打开时光标落在地址框里并选中现有地址（直接改 / 覆盖都顺手）
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const messageOf = (problem: LinkProblem) => t(`link.error.${problem}`, { max: LINK_MAX_LENGTH });

  const apply = async (link: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await onApply(link);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const submit = () => {
    const problem = linkProblem(value);
    if (problem) {
      setError(messageOf(problem));
      return;
    }
    void apply(value.trim());
  };

  return (
    <Modal title={t("link.title")} onClose={onClose} className="w-96">
      <form
        className="flex min-h-0 flex-1 flex-col"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="flex flex-col gap-2 p-4">
          <label htmlFor={inputId} className="text-xs text-muted-foreground">
            {t("link.url")}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            value={value}
            maxLength={LINK_MAX_LENGTH}
            placeholder={t("link.placeholder")}
            aria-invalid={error !== null}
            onChange={(event) => {
              setValue(event.target.value);
              setError(null);
            }}
            className="h-8 rounded-sm border border-border bg-background px-2 text-sm text-foreground outline-none focus:border-primary"
          />
          <p className="text-xs text-muted-foreground">{t("link.hint", { mod })}</p>
          {error && (
            <p role="alert" className="text-xs text-destructive">
              {error}
            </p>
          )}
        </div>
        <div className="flex h-12 shrink-0 items-center justify-between gap-2 border-t border-border px-4">
          <Button variant="secondary" disabled={busy} onClick={() => void apply(null)}>
            {t("link.remove")}
          </Button>
          <div className="flex gap-2">
            <Button variant="secondary" disabled={busy} onClick={onClose}>
              {t("common.cancel")}
            </Button>
            <Button type="submit" disabled={busy}>
              {t("common.confirm")}
            </Button>
          </div>
        </div>
      </form>
    </Modal>
  );
}
