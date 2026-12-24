import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Modal } from "@/components/ui/Modal";
import { Button } from "@/components/ui/button";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";
import type { PageAction } from "@/lib/types/bindings/PageAction";

export function TransferDialog({
  scene,
  first,
  docs,
  close,
  submit,
}: {
  scene: SceneDto;
  first: string;
  docs: DocumentMeta[];
  close: () => void;
  submit: (action: PageAction) => Promise<boolean>;
}) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState([first]);
  const [target, setTarget] = useState("");
  const [title, setTitle] = useState(() =>
    t("transfer.suggested", { title: scene.doc.title }).slice(0, 100),
  );
  const [keep, setKeep] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const all = selected.length === scene.pages.length;
  const valid = selected.length > 0 && (keep || !all) && !!(target || title.trim());
  async function confirm() {
    if (!valid || busy) return;
    setBusy(true);
    try {
      if (
        await submit({
          kind: "transfer",
          source: scene.doc.id,
          pages: selected,
          keep,
          target: target || null,
          title: target ? null : title.trim(),
        })
      )
        close();
      else setError(true);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Modal
      title={t("transfer.title")}
      onClose={() => {
        if (!busy) close();
      }}
      className="w-link-width max-w-full"
    >
      <form
        className="flex min-h-0 flex-col gap-3 overflow-y-auto p-5 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          void confirm();
        }}
      >
        <label className="flex flex-col gap-1">
          {t("transfer.destination")}
          <select
            className="h-8 rounded border bg-background px-2"
            value={target}
            disabled={busy}
            onChange={(e) => setTarget(e.target.value)}
          >
            <option value="">{t("transfer.new")}</option>
            {docs
              .filter((d) => d.open && d.id !== scene.doc.id)
              .map((d, i) => (
                <option key={d.id} value={d.id}>
                  {i + 1} · {d.title}
                </option>
              ))}
          </select>
        </label>
        {!target && (
          <label className="flex flex-col gap-1">
            {t("transfer.name")}
            <input
              className="h-8 rounded border px-2"
              value={title}
              maxLength={100}
              disabled={busy}
              onChange={(e) => setTitle(e.target.value)}
            />
          </label>
        )}
        <fieldset disabled={busy}>
          <legend className="mb-1">{t("transfer.choose")}</legend>
          <div className="max-h-48 overflow-auto rounded border p-1">
            {scene.pages.map((p) => (
              <label
                key={p.id}
                className="flex cursor-pointer items-center gap-2 rounded px-2 py-1.5 hover:bg-menu-hover"
              >
                <input
                  type="checkbox"
                  className="accent-primary"
                  checked={selected.includes(p.id)}
                  onChange={(e) =>
                    setSelected(
                      e.target.checked ? [...selected, p.id] : selected.filter((id) => id !== p.id),
                    )
                  }
                />
                <span className="text-muted-foreground">{p.index + 1}</span>
                <span className="truncate">{p.name}</span>
              </label>
            ))}
          </div>
        </fieldset>
        <label className="flex items-center gap-2">
          <input
            type="checkbox"
            disabled={busy}
            checked={keep}
            onChange={(e) => setKeep(e.target.checked)}
            className="accent-primary"
          />
          {t("transfer.keep")}
        </label>
        <div role="status" className="text-xs text-muted-foreground">
          {!keep && <p>{all ? t("transfer.last") : t("transfer.undo")}</p>}
          {!all && <p>{t("transfer.links")}</p>}
        </div>
        {error && <p role="alert">{t("transfer.error")}</p>}
        <div className="flex justify-end gap-3">
          <Button type="button" variant="outline" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button type="submit" disabled={!valid || busy}>
            {t("common.confirm")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
