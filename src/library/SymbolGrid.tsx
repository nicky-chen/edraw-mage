import { pressLibraryItem } from "./libraryPointer";
import {
  useCallback,
  useState,
  useEffect,
  useId,
  useRef,
  type DragEvent,
  type MouseEvent,
} from "react";
import { SymbolPreview, type PreviewTarget } from "./SymbolPreview";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import { Pin } from "lucide-react";
import { toggleSymbolPin } from "@/lib/symbolDiscovery";
import { categoryName, isMyLibrary, isNamedLibrary } from "@/lib/symbolNames";
import { useTranslation } from "react-i18next";

import { SymbolThumb } from "@/components/SymbolThumb";
import { splitSymbolId, symbolName } from "@/lib/symbolNames";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";
import { cn } from "@/lib/utils";

import { writeSymbolDrag } from "./symbolDrag";

const GRID_COLUMNS = { 4: "grid-cols-4", 10: "grid-cols-10" } as const;

/**
 * 符号缩略图网格（符号库面板里用的那种）：每一格是一个按钮——点一下按默认尺寸插到可视区正中，
 * 拖到画布上按松开的位置插入（载荷见 `symbolDrag.ts`）。只画线稿，比例不失真。
 */
export function SymbolGrid({
  symbols,
  columns = 4,
  sources,
  labels,
  pinned,
  prefix,
  detail,
  onDismiss,
  onInsert,
  onContextMenu,
  "aria-label": ariaLabel,
}: {
  symbols: readonly SymbolSummary[];
  columns?: keyof typeof GRID_COLUMNS;
  prefix?: string;
  labels?: boolean;
  pinned?: readonly string[];
  sources?: Map<string, SymbolGroup>;
  detail?: HTMLButtonElement | null;
  onDismiss?: () => void;
  onInsert: (symbol: SymbolSummary) => void;
  /** 右键一个符号（菜单由调用方出）。 */
  onContextMenu?: (symbol: SymbolSummary, event: MouseEvent<HTMLButtonElement>) => void;
  "aria-label"?: string;
}) {
  const { t } = useTranslation();
  const [target, setTarget] = useState<PreviewTarget | null>(null);
  const grid = useRef<HTMLDivElement>(null);
  const timer = useRef<number>();
  const tooltip = useId();
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setTarget(null);
    onDismiss?.();
  }, [onDismiss]);
  const leave = useCallback(() => {
    window.clearTimeout(timer.current);
    if (target) timer.current = window.setTimeout(close, 160);
  }, [target, close]);
  const hold = useCallback(() => window.clearTimeout(timer.current), []);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const show = useCallback(
    (symbol: SymbolSummary, button: HTMLButtonElement, delay: number) => {
      window.clearTimeout(timer.current);
      const group = sources?.get(symbol.id);
      if (!group) return;
      const next = { symbol, button, source: categoryName(t, group), category: group.category };
      if (!delay) setTarget(next);
      else
        timer.current = window.setTimeout(() => {
          if (button.isConnected) setTarget(next);
        }, delay);
    },
    [sources, t],
  );
  useEffect(() => {
    if (!detail || !grid.current?.contains(detail)) return;
    const symbol = symbols.find((item) => item.id === detail.dataset.symbolId);
    if (!symbol) return;
    const open = window.setTimeout(() => show(symbol, detail, 0), 0);
    return () => window.clearTimeout(open);
  }, [detail, symbols, show]);
  const canPin = (id: string) => {
    const group = sources?.get(id);
    return pinned && group && !isMyLibrary(group) && !isNamedLibrary(group);
  };
  const pin = (id: string) => {
    close();
    toggleSymbolPin(id);
  };
  return (
    <div
      ref={grid}
      role="group"
      aria-label={ariaLabel}
      className={cn(
        "grid gap-x-2 gap-y-2 pb-2 pt-1",
        labels ? "grid-cols-2" : GRID_COLUMNS[columns],
      )}
    >
      {symbols.map((symbol) => {
        const label = symbolName(t, symbol);
        return (
          <button
            key={symbol.id}
            type="button"
            draggable
            aria-label={prefix ? prefix + " · " + label : label}
            title={sources ? undefined : label}
            data-symbol-id={symbol.id}
            aria-keyshortcuts={canPin(symbol.id) ? "p" : undefined}
            onKeyDown={(event) => {
              if (
                event.key.toLowerCase() !== "p" ||
                event.metaKey ||
                event.ctrlKey ||
                event.altKey ||
                event.shiftKey ||
                event.nativeEvent.isComposing ||
                !canPin(symbol.id)
              )
                return;
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat) pin(symbol.id);
            }}
            aria-describedby={target?.symbol === symbol ? tooltip : undefined}
            onMouseEnter={(e) => show(symbol, e.currentTarget, 200)}
            onMouseLeave={leave}
            onFocus={(e) => {
              if (e.currentTarget.matches(":focus-visible")) show(symbol, e.currentTarget, 0);
            }}
            onBlur={close}
            onPointerDown={(event) => {
              close();
              pressLibraryItem(event, {symbol: symbol.id, stencil: splitSymbolId(symbol.id).stencil});
            }}
            onClick={() => {
              close();
              onInsert(symbol);
            }}
            onDragStart={(event: DragEvent<HTMLButtonElement>) => {
              close();
              writeSymbolDrag(event.dataTransfer, {
                symbol: symbol.id,
                stencil: splitSymbolId(symbol.id).stencil,
              });
            }}
            onContextMenu={(event: MouseEvent<HTMLButtonElement>) => {
              close();
              onContextMenu?.(symbol, event);
            }}
            className={cn(
              "relative flex min-w-0 items-center justify-center rounded-sm bg-secondary/60 hover:bg-accent focus-visible:outline focus-visible:outline-primary",
              labels ? "min-h-16 flex-col gap-1 px-1 py-2" : "h-10",
            )}
          >
            <SymbolThumb symbol={symbol} width={34} height={26} className="max-w-full" />
            {labels && <span className="w-full truncate text-xs">{label}</span>}
            {pinned?.includes(symbol.id) && (
              <Pin
                aria-hidden
                size={11}
                className="absolute right-0 top-0 fill-primary text-primary"
              />
            )}
          </button>
        );
      })}
      {target && symbols.includes(target.symbol) && target.button.isConnected && (
        <SymbolPreview
          onPin={canPin(target.symbol.id) ? () => pin(target.symbol.id) : undefined}
          pinned={pinned?.includes(target.symbol.id)}
          id={tooltip}
          target={target}
          close={close}
          hold={hold}
          leave={leave}
        />
      )}
    </div>
  );
}

/** 单项固定在确认后生效，预览区不会插入图形。 */
export function SymbolPreviewGrid({
  symbols,
  pinned,
  toggle,
}: {
  symbols: readonly SymbolSummary[];
  pinned: string[];
  toggle: (id: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(76px,1fr))] gap-1">
      {symbols.map((symbol) => {
        const name = symbolName(t, symbol);
        return (
          <label
            key={symbol.id}
            title={name}
            className="relative flex min-w-0 cursor-pointer flex-col items-center gap-1 rounded-sm border border-transparent px-1 py-2 hover:bg-menu-hover has-[:checked]:border-primary has-[:checked]:bg-accent"
          >
            <input
              type="checkbox"
              className="absolute right-1 top-1"
              checked={pinned.includes(symbol.id)}
              aria-label={t("explore.favorite", { name })}
              onChange={() => toggle(symbol.id)}
            />
            <SymbolThumb symbol={symbol} width={44} height={32} />
            <span className="max-w-full truncate text-xs">{name}</span>
          </label>
        );
      })}
    </div>
  );
}
