import { useState, useEffect, useRef } from "react";
import { Check, X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { symbolSheet } from "@/lib/ipc";
import type { SymbolSheet } from "@/lib/types/bindings/SymbolSheet";
import type { SheetCell } from "@/lib/types/bindings/SheetCell";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { cn } from "@/lib/utils";

type Props = {
  item?: RenderItem;
  page: string;
  close: () => void;
  refresh: () => Promise<unknown>;
};

export function SymbolData({ item, page, close, refresh }: Props) {
  const { t } = useTranslation();
  const [data, setData] = useState<SymbolSheet>();
  const [current, setCurrent] = useState<SheetCell>();
  const [draft, setDraft] = useState("");
  const [error, setError] = useState(false);
  const [saving, setSaving] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    let active = true;
    if (item)
      void symbolSheet({ id: item.id, page_id: page, edit: null }).then(
        (table) => {
          if (active) {
            setData(table);
            setCurrent(undefined);
            setDraft("");
            setError(false);
          }
        },
        () => {
          if (active) {
            setData(undefined);
            setError(true);
          }
        },
      );
    return () => {
      active = false;
    };
  }, [item, page]);
  function cancel() {
    setDraft(current?.formula ?? current?.value ?? "");
    setError(false);
  }
  async function accept() {
    if (!item || saving || !current?.editable || (current.formula ?? current.value) === draft) return;
    setSaving(true);
    try {
      const table = await symbolSheet({ id: item.id, page_id: page, edit: [current.key, draft] });
      setData(table);
      setError(false);
      setCurrent(undefined);
      setDraft("");
      await refresh();
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }
  function cell(c: SheetCell, style: string) {
    return (
      <button
        type="button"
        key={c.key}
        data-cell={c.key}
        aria-label={c.key}
        title={c.formula ? `${c.key} ${c.formula}` : c.key}
        className={cn(
          "h-5 shrink-0 truncate border-b border-r border-border px-1 text-left hover:bg-accent",
          style,
          current?.key === c.key && "ring-1 ring-inset ring-primary bg-accent",
        )}
        disabled={saving}
        aria-readonly={!c.editable}
        onClick={() => {
          setCurrent(c);
          setDraft(c.formula ?? c.value);
          setError(false);
        }}
        onDoubleClick={() => {
          input.current?.focus();
          input.current?.select();
        }}
      >
        {c.value}
      </button>
    );
  }
  const label =
    "h-5 shrink-0 border-b border-r border-border bg-muted px-1 text-right text-sheet-label";
  const heading = "h-5 bg-sheet-group px-1 text-primary-foreground";
  function pairs(cells: SheetCell[]) {
    return (
      <div className="grid w-max grid-cols-3">
        {cells.map((c) => (
          <div key={c.key} className="flex">
            <span className={cn(label, "w-sheet-label")}>{c.key}</span>
            {cell(c, "w-sheet-cell")}
          </div>
        ))}
      </div>
    );
  }
  function columns(names: string[]) {
    return (
      <div className="flex h-5 bg-sheet-column text-center">
        {names.map((name, i) => (
          <span
            key={name}
            className={cn(
              "shrink-0 border-b border-r border-border",
              i ? "w-sheet-coord" : "w-sheet-name",
            )}
          >
            {name}
          </span>
        ))}
      </div>
    );
  }
  return (
    <section
      data-symbol-sheet=""
      aria-label={t("ribbon.symbolData")}
      className="flex h-symbol-sheet min-h-0 shrink flex-col border-t bg-background text-xs"
    >
      <div className="flex h-7 shrink-0 items-center gap-1 border-b px-1">
        <span>ƒ</span>
        <input
          ref={input}
          aria-label={t("symbolSheet.formula")}
          className={cn(
            "h-5 w-sheet-input min-w-0 border bg-background px-1 outline-none focus:border-primary",
            error && "border-destructive",
          )}
          placeholder={!current || current.editable ? t("symbolSheet.linkHint") : undefined}
          title={t("symbolSheet.linkHint")}
          value={item ? draft : ""}
          readOnly={!item || !current?.editable || saving}
          onChange={(e) => {
            setDraft(e.target.value);
            setError(false);
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter" || e.key === "Escape") {
              e.preventDefault();
              e.stopPropagation();
              if (e.key === "Enter") void accept();
              else cancel();
            }
          }}
        />
        <button
          type="button"
          aria-label={t("symbolSheet.apply")}
          title={t("symbolSheet.apply")}
          disabled={!item || saving || !current?.editable}
          onClick={() => void accept()}
          className="rounded-sm p-1 text-sheet-accept hover:bg-accent"
        >
          <Check size={16} strokeWidth={3} />
        </button>
        <button
          type="button"
          aria-label={t("symbolSheet.cancel")}
          title={t("symbolSheet.cancel")}
          disabled={saving}
          onClick={cancel}
          className="rounded-sm p-1 text-destructive hover:bg-accent"
        >
          <X size={16} />
        </button>
        {error && (
          <span role="alert" className="truncate text-destructive">
            {t("symbolSheet.invalid")}
          </span>
        )}
        <button
          type="button"
          aria-label={t("symbolSheet.close")}
          title={t("symbolSheet.close")}
          onClick={close}
          className="ml-auto rounded-sm p-1 hover:bg-accent"
        >
          <X size={16} />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-auto p-1 leading-5">
        {!item && <p>{t("symbolSheet.choose")}</p>}
        {item && data && (
          <div className="w-max border-l">
            <h3 className={heading}>
              Shape Transform ({data.name})
            </h3>
            {pairs(data.transform)}
            <div className="mt-1 flex">
              <h3 className={cn(heading, "w-sheet-name shrink-0")}>Connection Points</h3>
              {["X", "Y", "Type"].map((col) => (
                <span
                  key={col}
                  className="h-5 w-sheet-coord shrink-0 border-r bg-sheet-column text-center"
                >
                  {col}
                </span>
              ))}
            </div>
            {data.ports.map((row, index) => (
              <div key={row[0].key} className="flex">
                <span className={cn(label, "w-sheet-name")}>CPoints.Pt{index + 1}</span>
                {row.map((c) => cell(c, "w-sheet-coord"))}
              </div>
            ))}
            <h3 className={cn(heading, "mt-1")}>Geometry1</h3>
            {pairs(data.style.slice(0, 2))}
            {columns(["Name", "X", "Y", "A", "B", "C", "D"])}
            {data.geometry.map((row) => (
              <div key={row[0].key} className="flex">
                <span className={cn(label, "w-sheet-name")}>{row[0].value}</span>
                {row.slice(1).map((c) => cell(c, "w-sheet-coord"))}
              </div>
            ))}
            <h3 className={cn(heading, "mt-1")}>Line &amp; Fill</h3>
            {pairs(data.style.slice(2))}
          </div>
        )}
      </div>
    </section>
  );
}
