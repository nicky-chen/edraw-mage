import { listenLibraryPointer, pressLibraryItem } from "@/library/libraryPointer";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeftRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { NumberField } from "@/components/ui/NumberField";
import { useEditorActions } from "@/lib/editorActions";
import documentColors from "@/lib/documentColors.json";
import { smartPreview } from "@/lib/ipc";
import type { PagePreview } from "@/lib/types/bindings/PagePreview";
import type { Point } from "@/lib/types/bindings/Point";
import type { SmartSelection } from "@/lib/types/bindings/SmartSelection";
import type { SmartRule } from "@/lib/types/bindings/SmartRule";
import { SymbolThumb } from "@/components/SymbolThumb";
import { SymbolGrid } from "@/library/SymbolGrid";
import { isSymbolDrag, readSymbolDrop } from "@/library/symbolDrag";
import { categoryName, splitSymbolId, symbolName } from "@/lib/symbolNames";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";
import { cn } from "@/lib/utils";
import { MermaidPreview } from "./MermaidDialog";

const initial: SmartRule = {
  layout: "linear",
  count: 4,
  columns: 3,
  gap_x: 24,
  gap_y: 24,
  vertical: false,
  reverse: false,
  angle: -90,
  sweep: 360,
  diameter: 320,
  odd: null,
  even: null,
};
export function SmartShapeDialog({
  info,
  center,
  close,
}: {
  info: SmartSelection | null;
  center: Point;
  close: () => void;
}) {
  const { t } = useTranslation();
  const { scene, arrange, symbols } = useEditorActions();
  const [category, setCategory] = useState("");
  const gallery = symbols.find((g) => g.category === category) ?? symbols[0];
  const creating = !info?.rule;
  const minimum = info?.minimum ?? 2;
  type Slot = "repeated" | "main";
  const [target, setTarget] = useState<Slot>(!info || info.main ? "repeated" : "main");
  const [over, setOver] = useState<Slot>();
  const [picked, setPicked] = useState<Partial<Record<Slot, SymbolSummary>>>({});
  const choose = useCallback((key: Slot, symbol: SymbolSummary) => {
    setTarget(key);
    setPicked((previous) => ({ ...previous, [key]: symbol }));
  }, []);
  const [source, setSource] = useState(info?.source ?? null);
  const main = info ? (source === info.source ? info.main : info.source) : null;
  const swap = !!main && !info?.rule;
  const [rule, setRule] = useState<SmartRule>(() => info?.rule ?? initial);
  const exchange = useCallback(() => {
    if (!main || !swap) return;
    setSource(main);
    setPicked(({ main, repeated }) => ({ main: repeated, repeated: main }));
  }, [main, swap]);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const scope = body.current;
    if (!creating || !scope) return;
    return listenLibraryPointer<Slot>({
      scope,
      hit(element) {
        if (!scope.contains(element)) return null;
        const key = element.closest<HTMLElement>("[data-smart-slot]")?.dataset.smartSlot;
        return key === "repeated" || key === "main" ? key : null;
      },
      clear: () => setOver(undefined),
      over: (item, _event, key) => setOver("slot" in item && item.slot === key ? undefined : key),
      drop(item, _event, key) {
        if ("slot" in item && item.slot !== key) exchange();
        if ("symbol" in item) {
          const symbol = gallery?.symbols.find((s) => s.id === item.symbol);
          if (symbol) choose(key, symbol);
        }
      },
    });
  }, [creating, gallery, choose, exchange]);
  const { x, y } = center;
  const request = useMemo(() => {
    const main_symbol = picked.main && splitSymbolId(picked.main.id);
    const repeated_symbol = picked.repeated && splitSymbolId(picked.repeated.id);
    if (source !== null)
      return {
        kind: "smart_shape" as const,
        source,
        rule,
        repeated_symbol,
        main_symbol,
      };
    return repeated_symbol
      ? {
          kind: "smart_insert" as const,
          at: { x, y },
          rule,
          repeated_symbol,
          main_symbol: main_symbol ?? null,
        }
      : null;
  }, [source, rule, picked, x, y]);
  const [result, setResult] = useState<{
    request: typeof request;
    preview: PagePreview | null;
  }>();
  const current = result?.request === request ? result.preview : undefined;
  const change = (patch: Partial<SmartRule>) => setRule((prev) => ({ ...prev, ...patch }));
  useEffect(() => {
    if (!request) return;
    let live = true;
    const timer = setTimeout(() => {
      void smartPreview(request)
        .then((preview) => {
          if (live) setResult({ request, preview });
        })
        .catch(() => {
          if (live) setResult({ request, preview: null });
        });
    }, 80);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [request]);
  const slot = (key: Slot, id: string | null, label: string) => {
    const replacement = picked[key];
    const item = scene?.items.find((i) => i.id === id);
    return (
      <div className="min-w-0 flex-1">
        <p className="mb-1.5 text-muted-foreground">{label}</p>
        <button
          type="button"
          disabled={!creating}
          aria-label={label}
          aria-pressed={creating && target === key}
          onClick={() => setTarget(key)}
          data-smart-slot={key}
          onPointerDown={(event) => {
            if (swap) pressLibraryItem(event, { slot: key });
          }}
          draggable={swap}
          onDragStart={(e) => {
            if (swap && id) e.dataTransfer.setData("text/plain", id);
          }}
          onDragOver={(e) => {
            if (swap || (creating && isSymbolDrag(e))) {
              e.preventDefault();
              setOver(key);
            }
          }}
          onDragLeave={() => setOver(undefined)}
          onDrop={(e) => {
            e.preventDefault();
            setOver(undefined);
            const payload = readSymbolDrop(e);
            if (creating && payload) {
              const symbol = symbols.flatMap((g) => g.symbols).find((s) => s.id === payload.symbol);
              if (symbol) choose(key, symbol);
              return;
            }
            if (
              swap &&
              main &&
              e.dataTransfer.getData("text/plain") === (id === source ? main : source)
            )
              exchange();
          }}
          className={cn(
            "flex w-full h-16 items-center justify-center gap-2 rounded-md border border-dashed px-2 text-center enabled:hover:border-primary",
            swap && "cursor-grab",
            creating && target === key && "border-primary",
            over === key && "bg-accent",
          )}
        >
          {replacement ? (
            <>
              <SymbolThumb symbol={replacement} className="shrink-0" />
              <span className="truncate">{symbolName(t, replacement)}</span>
            </>
          ) : item ? (
            <>
              <svg
                aria-hidden
                viewBox={`0 0 ${item.width} ${item.height}`}
                className="h-9 w-14 shrink-0 overflow-visible"
              >
                <path
                  d={item.path ?? undefined}
                  fill={item.fill ?? "none"}
                  stroke={item.stroke}
                  vectorEffect="non-scaling-stroke"
                />
                <path
                  d={item.detail_path ?? undefined}
                  fill="none"
                  stroke={item.stroke}
                  vectorEffect="non-scaling-stroke"
                />
              </svg>
              <span className="truncate">
                {item.raw_text ||
                  (item.stencil
                    ? symbols.flatMap((g) => g.symbols).find((s) => s.id === item.stencil)?.name ||
                      item.stencil
                    : t(`shape.${item.shape}`))}
              </span>
            </>
          ) : (
            <span className="text-xs text-muted-foreground">
              {t(info ? "smart.empty" : "smart.choose")}
            </span>
          )}
        </button>
      </div>
    );
  };
  const number = (
    key: "count" | "columns" | "gap_x" | "gap_y" | "angle" | "sweep" | "diameter",
    min: number,
    max: number,
    suffix?: string,
  ) => (
    <NumberField
      label={t(`smart.${key}`)}
      value={rule[key]}
      min={min}
      max={max}
      precision={suffix ? 1 : 0}
      inlineUnit
      suffix={suffix}
      onCommit={(v) => change({ [key]: v })}
      className="justify-between"
    />
  );
  const grid = rule.layout === "grid" || rule.layout === "snake";
  const arc = rule.layout === "arc";
  const flag = (key: "vertical" | "reverse") => (
    <label className="flex items-center gap-2">
      <input
        type="checkbox"
        checked={rule[key]}
        onChange={(e) => change({ [key]: e.target.checked })}
      />
      {t(`smart.${key}`)}
    </label>
  );
  const color = (key: "odd" | "even", fallback: string) => {
    const label = t(`smart.${key}`);
    return (
      <div className="flex items-center gap-1.5">
        <label className="flex items-center gap-1.5">
          <input
            type="checkbox"
            checked={!!rule[key]}
            onChange={(e) => change({ [key]: e.target.checked ? fallback : null })}
          />
          {label}
        </label>
        <input
          aria-label={label}
          className="h-6 w-7 cursor-pointer bg-transparent"
          type="color"
          value={rule[key] ?? fallback}
          onChange={(e) => change({ [key]: e.target.value })}
        />
      </div>
    );
  };
  return (
    <Modal
      title={info?.rule ? t("smart.edit") : t("ribbon.smartShape")}
      onClose={close}
      className={cn(creating ? "w-full max-w-5xl" : "w-dialog-w max-w-full", "max-h-full")}
    >
      <div ref={body} className="flex min-h-0">
        {creating && gallery && (
          <aside
            aria-label={t("library.title")}
            className="flex w-library shrink-0 flex-col gap-3 border-r p-4 text-xs"
          >
            <select
              aria-label={t("library.title")}
              value={gallery.category}
              className="h-8 w-full shrink-0 rounded-md border bg-background px-2"
              onChange={(e) => setCategory(e.target.value)}
            >
              {symbols.map((group) => (
                <option key={group.category} value={group.category}>
                  {categoryName(t, group)}
                </option>
              ))}
            </select>
            <p className="text-muted-foreground">{t("smart.drop")}</p>
            <div className="min-h-0 h-0 flex-1 overflow-auto">
              <SymbolGrid
                symbols={gallery.symbols}
                onInsert={(s) => choose(target, s)}
                aria-label={categoryName(t, gallery)}
              />
            </div>
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                setPicked({});
                setSource(info?.source ?? null);
                setTarget(!info || info.main ? "repeated" : "main");
              }}
            >
              {t(info ? "smart.reset" : "smart.clear")}
            </Button>
          </aside>
        )}
        <div className="min-h-0 min-w-0 flex-1 overflow-auto p-4 text-menu">
          <div className="flex items-end gap-3">
            {slot("repeated", source, t("smart.source"))}
            {swap && main && (
              <Button
                variant="ghost"
                size="sm"
                className="mb-4"
                title={t("smart.swap")}
                aria-label={t("smart.swap")}
                onClick={exchange}
              >
                <ArrowLeftRight size={16} />
              </Button>
            )}
            {slot("main", main, t("smart.main"))}
          </div>
          <div className="my-4 grid grid-cols-4 gap-1 rounded-md bg-secondary p-1">
            {(["linear", "grid", "snake", "arc"] as const).map((layout) => (
              <Button
                key={layout}
                size="sm"
                variant={layout === rule.layout ? "default" : "ghost"}
                aria-pressed={layout === rule.layout}
                onClick={() => change({ layout })}
              >
                {t(`smart.${layout}`)}
              </Button>
            ))}
          </div>
          <div className="flex flex-wrap items-stretch gap-5">
            <div className="flex w-60 flex-col gap-3">
              {number("count", minimum, 64)}
              {minimum > 2 && (
                <p className="text-xs text-muted-foreground">{t("smart.limit", { n: minimum })}</p>
              )}
              {grid && number("columns", 1, 64)}
              {arc ? (
                <>
                  {number("diameter", 1, 5000, "pt")}
                  {number("angle", -360, 360, "°")}
                  {number("sweep", 1, 360, "°")}
                </>
              ) : (
                <>
                  {(grid || !rule.vertical) && number("gap_x", 0, 500, "pt")}
                  {(grid || rule.vertical) && number("gap_y", 0, 500, "pt")}
                </>
              )}
              <div className="flex flex-wrap gap-4">
                {rule.layout === "linear" && flag("vertical")}
                {flag("reverse")}
              </div>
              {(info?.can_fill ?? true) && (
                <div className="flex flex-wrap gap-3 border-t pt-3">
                  {color("odd", documentColors.smartShape.odd)}
                  {color("even", documentColors.smartShape.even)}
                </div>
              )}
            </div>
            <div className="flex h-56 min-w-48 flex-1 items-center justify-center rounded-md border bg-secondary p-2 text-muted-foreground">
              {!request ? (
                <p role="status">{t("smart.required")}</p>
              ) : current === null ? (
                <p role="alert">{t("smart.failed")}</p>
              ) : (
                current && <MermaidPreview preview={current} label={t("smart.preview")} />
              )}
            </div>
          </div>
        </div>
      </div>
      <div className="flex justify-end gap-2 border-t px-4 py-3">
        <Button variant="outline" onClick={close}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={!current}
          onClick={() => {
            if (!request || !current) return;
            arrange(request);
            close();
          }}
        >
          {t("common.confirm")}
        </Button>
      </div>
    </Modal>
  );
}
