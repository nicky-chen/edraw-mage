import { useCallback, useContext, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { ListMinus, Search } from "lucide-react";
import { ProjectContext } from "@/components/Projects";
import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { project } from "@/lib/ipc";
import type { DocumentMeta } from "@/lib/types/bindings/DocumentMeta";

interface Props {
  onClose: () => void;
  formatTime: (millis: number, locale: string) => string;
}

export function RecoveryDialog({ onClose, formatTime }: Props) {
  const { t, i18n } = useTranslation();
  const files = useContext(ProjectContext);
  const [docs, setDocs] = useState<DocumentMeta[]>();
  const [selected, setSelected] = useState(new Set<string>());
  const [pending, setPending] = useState<DocumentMeta[]>([]);
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    let live = true;
    project({ kind: "recovery_list" }).then(
      (reply) => {
        if (!live) return;
        if (reply.kind === "recovery_rows") setDocs(reply.docs);
        else setError(t("recovery.stale"));
      },
      () => {
        if (live) setError(t("recovery.stale"));
      },
    );
    return () => {
      live = false;
    };
  }, [t]);
  useEffect(load, [load]);
  const visible = (docs ?? []).filter((d) => d.title.toLowerCase().includes(query.toLowerCase()));
  const checked = visible.filter((d) => selected.has(d.id));
  const all = checked.length > 0 && checked.length === visible.length;
  const close = () => {
    if (busy) return;
    if (pending.length) setPending([]);
    else onClose();
  };
  function filter(value: string) {
    setQuery(value.trim());
    setSelected(new Set());
  }
  async function recover(rows: DocumentMeta[]) {
    if (busy || !files || !rows.length) return;
    setBusy(true);
    setError("");
    try {
      const reply = await project({
        kind: "recover_many",
        copies: rows.map((doc) => [
          doc.id,
          Array.from(t("project.recovered", { title: doc.title }))
            .slice(0, 100)
            .join(""),
        ]),
      });
      if (reply.kind !== "opened") return setError(t("openDialog.openFailed"));
      files.adopt(reply);
      onClose();
    } catch {
      setError(t("openDialog.openFailed"));
    } finally {
      setBusy(false);
    }
  }
  async function dismiss() {
    if (busy || !pending.length) return;
    setBusy(true);
    setError("");
    try {
      const reply = await project({
        kind: "dismiss_recovery",
        entries: pending.map((d) => [d.id, Number(d.updated_at)]),
      });
      if (reply.kind !== "done") return setError(t("recovery.stale"));
      const removed = new Set(pending.map((d) => d.id));
      setDocs(docs?.filter((d) => !removed.has(d.id)));
      setSelected(new Set([...selected].filter((id) => !removed.has(id))));
    } catch {
      setError(t("recovery.stale"));
    } finally {
      setBusy(false);
      setPending([]);
    }
  }
  return (
    <Modal
      title={t("ribbon.fileRecovery")}
      onClose={close}
      className="mx-3 h-dialog-h max-h-full w-dialog-w overflow-hidden"
    >
      <p className="px-4 pt-3 text-xs text-muted-foreground">{t("project.recoverHint")}</p>
      <fieldset
        disabled={busy || !!pending.length}
        className="flex min-h-0 min-w-0 flex-1 flex-col"
      >
        <label className="mx-4 my-3 flex h-8 shrink-0 items-center gap-2 rounded-sm border border-border px-2 text-muted-foreground focus-within:border-primary">
          <Search size={15} />
          <input
            type="search"
            autoFocus
            aria-label={t("recovery.search")}
            placeholder={t("recovery.search")}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none"
            onChange={(e) => {
              if (!(e.nativeEvent as InputEvent).isComposing) filter(e.target.value);
            }}
            onCompositionEnd={(e) => filter(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) {
                e.stopPropagation();
                return;
              }
              if (e.key === "Enter" && (checked.length || visible.length === 1))
                void recover(checked.length ? checked : visible);
            }}
          />
        </label>
        <div className="flex items-center gap-3 border-y bg-muted px-4 py-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={all}
            ref={(node) => {
              if (node) node.indeterminate = !all && !!checked.length;
            }}
            aria-label={t("recovery.all")}
            disabled={!visible.length}
            onChange={() => setSelected(new Set(all ? [] : visible.map((d) => d.id)))}
          />
          <span className="flex-1">{t("openDialog.name")}</span>
          <span className="hidden w-12 text-right sm:block">{t("openDialog.pages")}</span>
          <span className="w-36">{t("openDialog.modified")}</span>
          <span className="w-8" />
        </div>
        <div className="min-h-0 flex-1 overflow-y-auto">
          {error ? (
            <div
              role="alert"
              className="flex items-center justify-center gap-2 p-4 text-xs text-destructive"
            >
              {error}
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setError("");
                  setSelected(new Set());
                  setDocs(undefined);
                  load();
                }}
              >
                {t("openDialog.retry")}
              </Button>
            </div>
          ) : !visible.length ? (
            <p role="status" className="break-words p-6 text-center text-xs text-muted-foreground">
              {!docs
                ? t("openDialog.loading")
                : !docs.length
                  ? t("recovery.empty")
                  : t("openDialog.noMatch", { query })}
            </p>
          ) : null}
          {visible.map((d) => (
            <div
              key={d.id}
              className={
                "flex items-center gap-3 px-4 hover:bg-accent " +
                (selected.has(d.id) ? "bg-secondary" : "")
              }
            >
              <input
                type="checkbox"
                checked={selected.has(d.id)}
                aria-label={t("recovery.select", { name: d.title })}
                onChange={(e) => {
                  const next = new Set(selected);
                  if (e.target.checked) next.add(d.id);
                  else next.delete(d.id);
                  setSelected(next);
                }}
              />
              <button
                type="button"
                title={d.title}
                className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left text-xs hover:text-primary"
                onClick={() => void recover([d])}
              >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <Icon name="doc" size={15} className="shrink-0 text-primary" />
                  <span className="truncate">{d.title}</span>
                </span>
                <span className="hidden w-12 text-right text-muted-foreground sm:block">
                  {d.page_count}
                </span>
                <span className="w-36 text-muted-foreground">
                  {formatTime(Number(d.updated_at), i18n.language)}
                </span>
              </button>
              <Button
                variant="ghost"
                size="icon"
                title={t("recovery.remove")}
                aria-label={t("recovery.removeName", { name: d.title })}
                onClick={() => setPending([d])}
              >
                <ListMinus size={16} />
              </Button>
            </div>
          ))}
        </div>
      </fieldset>
      {pending.length ? (
        <div
          role="alertdialog"
          aria-label={t("recovery.remove")}
          className="flex flex-wrap items-center justify-end gap-2 border-t p-4"
        >
          <p className="w-full break-words text-xs">
            {pending.length === 1
              ? t("recovery.confirmOne", { name: pending[0].title })
              : t("recovery.confirm", { n: pending.length })}
          </p>
          <Button autoFocus variant="outline" disabled={busy} onClick={close}>
            {t("common.cancel")}
          </Button>
          <Button disabled={busy} onClick={() => void dismiss()}>
            {t("recovery.remove")}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2 border-t p-3">
          <span className="mr-auto text-xs text-muted-foreground">
            {t("recovery.count", { n: checked.length })}
          </span>
          <Button
            variant="outline"
            disabled={!checked.length || busy}
            onClick={() => setPending(checked)}
          >
            {t("recovery.remove")}
          </Button>
          <Button disabled={!checked.length || busy} onClick={() => void recover(checked)}>
            {t("recovery.open")}
          </Button>
        </div>
      )}
    </Modal>
  );
}
