import { useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "./ui/button";
import { Modal } from "./ui/Modal";

export function ProjectPassword({
  opening,
  close,
  submit,
}: {
  opening: boolean;
  close: () => void;
  submit: (password: string) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const password = useRef<HTMLInputElement>(null);
  const confirm = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    password.current?.focus();
  }, []);
  const cancel = () => {
    if (!busy) close();
  };
  const accept = async () => {
    const value = password.current?.value ?? "";
    if (busy) return;
    if (!crypto.subtle) return setError(t("protect.unavailable"));
    if (!value || (!opening && Array.from(value).length < 8)) return setError(t("protect.minimum"));
    if (!opening && value !== confirm.current?.value) return setError(t("protect.mismatch"));
    setError("");
    setBusy(true);
    try {
      if (await submit(value)) close();
    } catch (err) {
      setError(
        err instanceof RangeError
          ? t("project.tooLarge")
          : err instanceof Error && err.message
            ? err.message
            : t("protect.failed"),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      className="w-96 max-w-full"
      title={t(opening ? "protect.open" : "ribbon.fileEncrypt")}
      onClose={cancel}
    >
      <form
        className="grid gap-3 p-5 text-menu"
        onSubmit={(e) => {
          e.preventDefault();
          void accept();
        }}
      >
        {[false, true].map((second) =>
          opening && second ? null : (
            <label key={String(second)} className="flex items-center justify-between gap-2">
              {t(second ? "protect.confirm" : "protect.password")}
              <input
                type="password"
                required
                disabled={busy}
                ref={second ? confirm : password}
                autoComplete={opening ? "current-password" : "new-password"}
                className="h-8 min-w-0 rounded border border-input bg-background px-2 focus:border-primary"
              />
            </label>
          ),
        )}
        <p className="text-xs leading-5 text-muted-foreground">
          {t(opening ? "protect.openNotice" : "protect.saveNotice")}
        </p>
        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" disabled={busy} onClick={cancel}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {t(opening ? "protect.open" : "protect.save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
