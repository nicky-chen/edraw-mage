import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { libraryEdit } from "@/lib/ipc";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

export function EditSymbolDialog({ item, siblings, close, refresh }: {
  item: SymbolSummary;
  siblings: SymbolSummary[];
  close: () => void;
  refresh?: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState(item.name);
  const [width, setWidth] = useState(String(item.width));
  const [height, setHeight] = useState(String(item.height));
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const duplicate = siblings.some(s => s.id !== item.id && s.name === name.trim());
  const validSize = [Number(width), Number(height)].every(n => n >= 0.01 && n <= 100000);
  const valid = !busy && name.trim().length > 0 && !duplicate && validSize;
  const save = async () => {
    if (!valid) return;
    setBusy(true);
    const [id, symbol] = item.id.split("/");
    try {
      await libraryEdit({ kind: "edit_symbol", id, symbol, name: name.trim(), width: Number(width), height: Number(height) });
      await refresh?.();
      close();
    } catch {
      setFailed(true);
      setBusy(false);
    }
  };
  return (
    <Modal title={t("localLibrary.edit")} onClose={() => { if (!busy) close(); }} className="w-96 max-w-full">
      <form className="flex flex-col gap-3 p-4 text-sm" onSubmit={e => {e.preventDefault(); void save();}}>
        <label className="flex flex-col gap-1">
          {t("library.saveSymbolName")}
          <input autoFocus required disabled={busy} maxLength={100} className="h-8 w-full rounded border px-2"
            value={name} onChange={e => setName(e.target.value)} onFocus={e => e.target.select()}
            aria-invalid={duplicate || !name.trim()} />
        </label>
        <div className="grid grid-cols-2 gap-3">
          {([["width",width,setWidth],["height",height,setHeight]] as const).map(([key,value,set]) =>
            <label key={key} className="flex flex-col gap-1">
              {key === "width" ? t("common.width") : t("common.height")} (pt)
              <input className="h-8 w-full rounded border px-2" required disabled={busy}
                type="number" step="any" min={0.01} max={100000} value={value} onChange={e => set(e.target.value)} />
            </label>)}
        </div>
        <p className="text-xs text-muted-foreground">{t("localLibrary.defaults")}</p>
        {(failed || duplicate || !validSize) && <span role="alert" className="text-xs text-destructive">
          {duplicate ? t("localLibrary.duplicateSymbol") : !validSize ? t("localLibrary.sizeError") : t("localLibrary.error")}
        </span>}
        <div className="flex justify-end gap-2">
          <Button disabled={busy} variant="outline" onClick={close}>{t("common.cancel")}</Button>
          <Button type="submit" disabled={!valid}>{t("common.confirm")}</Button>
        </div>
      </form>
    </Modal>
  );
}
