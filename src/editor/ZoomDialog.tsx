import { useId, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import { ZOOM_LIMITS } from "./layout";

export function ZoomDialog({
  zoom,
  apply,
  close,
}: {
  zoom: number;
  apply: (value: number) => void;
  close: () => void;
}) {
  const { t } = useTranslation();
  const field = useRef<HTMLInputElement>(null);
  const hint = useId();
  const [draft, setDraft] = useState(() => String(Math.round(zoom * 100)));
  const min = ZOOM_LIMITS.min * 100,
    max = ZOOM_LIMITS.max * 100;
  const text = draft.normalize("NFKC").trim().replace(/\s*%$/, "");
  const value = Number(text);
  const valid = /^\d+$/.test(text) && value >= min && value <= max;
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  return (
    <Modal title={t("status.customZoom")} className="w-80 max-w-full" onClose={close}>
      <form
        className="space-y-3 p-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (!valid) return;
          apply(value / 100);
          close();
        }}
      >
        <label className="flex items-center gap-3 text-sm">
          {t("status.zoom")}
          <input
            ref={field}
            inputMode="numeric"
            className="h-8 min-w-0 flex-1 rounded-sm border border-input bg-background px-2 text-right focus-visible:ring-1 focus-visible:ring-primary"
            aria-invalid={!valid}
            aria-describedby={hint}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
          />
          <span aria-hidden="true">%</span>
        </label>
        <p id={hint} className={valid ? "text-xs text-tertiary" : "text-xs text-destructive"}>
          {t("status.zoomRange", { min, max })}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!valid}>
            {t("common.confirm")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
