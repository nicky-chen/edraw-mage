import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { House, RotateCw, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import maps from "@/lib/mapCatalog.json";

const kinds = ["world", "country", "province", "city"];
type Entry = (typeof maps)[number];

export function MapDialog({
  close,
  onInsert,
}: {
  close: () => void;
  onInsert: (entry: Entry) => Promise<boolean>;
}) {
  const { t, i18n } = useTranslation();
  const language = i18n.language;
  const lang = language === "en" ? 2 : language === "zh-TW" ? 1 : 0;
  const [kind, setKind] = useState("world");
  const [query, search] = useState("");
  const [active, select] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const grid = useRef<HTMLDivElement>(null);
  const match = query.trim().toLowerCase();
  const entries = useMemo(() => {
    const items = maps.filter((m) =>
      match ? m.names.some((name) => name.toLowerCase().includes(match)) : m.kind === kind,
    );
    if (!match && kind === "world") return items;
    const collation = new Intl.Collator(language);
    return items.sort((a, b) => collation.compare(a.names[lang], b.names[lang]));
  }, [kind, match, lang, language]);
  const selected = entries.find((e) => e.id === active) ?? entries[0];
  function reset(tab: string, value = "") {
    setKind(tab);
    search(value);
    select("");
    setError(false);
    if (grid.current) grid.current.scrollTop = 0;
  }
  async function insert(entry?: Entry) {
    if (!entry || busy) return;
    setBusy(true);
    try {
      if (await onInsert(entry)) {
        close();
        return;
      }
    } catch {
      /* keep the selection for retry */
    }
    setBusy(false);
    setError(true);
  }
  const icon = "flex h-7 w-7 items-center justify-center rounded-md hover:bg-menu-hover";
  return (
    <Modal
      title={t("maps.title")}
      centeredTitle
      className="relative w-map-width h-map-height max-w-full max-h-full text-sm"
      onClose={() => {
        if (!busy) close();
      }}
    >
      <div className="absolute top-2 right-12 flex max-sm:static max-sm:justify-end">
        <button
          aria-label={t("maps.home")}
          title={t("maps.home")}
          className={icon}
          onClick={() => reset("world")}
        >
          <House size={16} />
        </button>
        <button
          aria-label={t("maps.refresh")}
          title={t("maps.refresh")}
          className={icon}
          onClick={() => reset(kind)}
        >
          <RotateCw size={16} />
        </button>
      </div>
      <fieldset disabled={busy} className="px-4 overflow-auto min-w-0 pb-5">
        <div className="flex justify-between items-center gap-3 pt-3">
          <span className="text-xs text-muted-foreground max-sm:hidden">Natural Earth</span>
          <label className="flex items-center gap-2 px-2 w-map-search h-8 border border-border rounded-md focus-within:border-primary">
            <Search size={16} className="text-muted-foreground" />
            <input
              type="search"
              aria-label={t("maps.search")}
              placeholder={t("maps.search")}
              className="min-w-0 flex-1 bg-transparent outline-none"
              value={query}
              onChange={(e) => reset(kind, e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return;
                if (e.key === "Enter") void insert(selected);
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  grid.current?.querySelector<HTMLButtonElement>("[aria-selected=true]")?.focus();
                }
              }}
            />
          </label>
        </div>
        <div className="h-map-gap" />
        <div className="flex border border-border rounded-md h-map-list overflow-hidden">
          <div className="shrink-0 w-map-nav max-sm:w-24 border-r border-border">
            {kinds.map((k) => (
              <button
                type="button"
                key={k}
                className="block w-full h-12 text-left px-5 max-sm:px-2 hover:bg-menu-hover aria-pressed:bg-muted aria-pressed:text-primary"
                aria-pressed={!match && kind === k}
                onClick={() => reset(k)}
              >
                {t(`maps.${k}`)}
              </button>
            ))}
          </div>
          <div
            role="listbox"
            aria-label={t("maps.title")}
            ref={grid}
            className="flex-1 min-w-0 grid grid-cols-3 max-sm:grid-cols-1 content-start px-3 py-2 overflow-y-auto"
          >
            {entries.map((e, i) => (
              <button
                key={e.id}
                role="option"
                type="button"
                title={e.names[lang]}
                aria-selected={e === selected}
                tabIndex={e === selected ? 0 : -1}
                className="text-left truncate h-8 px-2 hover:bg-menu-hover rounded-sm aria-selected:text-primary"
                onClick={() => select(e.id)}
                onDoubleClick={() => void insert(e)}
                onKeyDown={(ev) => {
                  if (ev.key === "Enter") {
                    ev.preventDefault();
                    void insert(e);
                    return;
                  }
                  const cols = window.matchMedia("(max-width: 639px)").matches ? 1 : 3;
                  const next: Record<string, number> = {
                    ArrowDown: i + cols,
                    ArrowUp: i - cols,
                    ArrowLeft: i - 1,
                    ArrowRight: i + 1,
                    Home: 0,
                    End: entries.length - 1,
                  };
                  if (Object.hasOwn(next, ev.key)) {
                    ev.preventDefault();
                    const pos = next[ev.key];
                    if (entries[pos]) {
                      select(entries[pos].id);
                      (grid.current?.children[pos] as HTMLElement)?.focus();
                    }
                  }
                }}
              >
                {e.names[lang]}
              </button>
            ))}
            {!entries.length && (
              <p className="col-span-full text-muted-foreground p-4">{t("maps.empty")}</p>
            )}
          </div>
        </div>
        <div className="pt-3 text-xs leading-5 text-muted-foreground">
          <p>{t("maps.source")}</p>
          <p>{t("maps.warning")}</p>
          <p>{selected?.kind === "city" ? t("maps.marker") : t("maps.projection")}</p>
        </div>
        <div className="flex justify-end items-center gap-4 mt-3">
          {error && (
            <span role="alert" className="text-destructive">
              {t("maps.error")}
            </span>
          )}
          <Button
            size="sm"
            className="w-20"
            disabled={!selected}
            onClick={() => void insert(selected)}
          >
            {t("maps.insert")}
          </Button>
          <Button size="sm" variant="secondary" className="w-20" onClick={close}>
            {t("common.cancel")}
          </Button>
        </div>
      </fieldset>
    </Modal>
  );
}
