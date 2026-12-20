import type { DragEvent, MouseEvent } from "react";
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
  onInsert,
  onContextMenu,
  "aria-label": ariaLabel,
}: {
  symbols: readonly SymbolSummary[];
  columns?: keyof typeof GRID_COLUMNS;
  onInsert: (symbol: SymbolSummary) => void;
  /** 右键一个符号（菜单由调用方出）。 */
  onContextMenu?: (symbol: SymbolSummary, event: MouseEvent<HTMLButtonElement>) => void;
  "aria-label"?: string;
}) {
  const { t } = useTranslation();
  return (
    <div
      role="group"
      aria-label={ariaLabel}
      className={cn("grid gap-x-2 gap-y-2 pb-2 pt-1", GRID_COLUMNS[columns])}
    >
      {symbols.map((symbol) => {
        const label = symbolName(t, symbol);
        return (
          <button
            key={symbol.id}
            type="button"
            draggable
            aria-label={label}
            title={label}
            onClick={() => onInsert(symbol)}
            onDragStart={(event: DragEvent<HTMLButtonElement>) =>
              writeSymbolDrag(event.dataTransfer, {
                symbol: symbol.id,
                stencil: splitSymbolId(symbol.id).stencil,
              })
            }
            onContextMenu={(event: MouseEvent<HTMLButtonElement>) => onContextMenu?.(symbol, event)}
            className="flex h-10 min-w-0 items-center justify-center rounded-sm bg-secondary/60 hover:bg-accent"
          >
            <SymbolThumb symbol={symbol} width={34} height={26} className="max-w-full" />
          </button>
        );
      })}
    </div>
  );
}

/**
 * 只看不点的缩略图网格（库目录对话框里预览一个库的全部符号）：这里没有任何可操作的东西，
 * 所以不用按钮——不做看着可点、点了没反应的东西。
 */
export function SymbolPreviewGrid({ symbols }: { symbols: readonly SymbolSummary[] }) {
  return (
    <div className="grid grid-cols-10 gap-1">
      {symbols.map((symbol) => (
        <div key={symbol.id} className="flex h-10 items-center justify-center">
          <SymbolThumb symbol={symbol} width={44} height={32} />
        </div>
      ))}
    </div>
  );
}
