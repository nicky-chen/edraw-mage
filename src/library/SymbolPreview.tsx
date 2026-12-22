import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import { SymbolThumb } from "@/components/SymbolThumb";
import { symbolName } from "@/lib/symbolNames";
import { symbolCapability } from "@/lib/symbolDiscovery";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

export interface PreviewTarget {
  symbol: SymbolSummary;
  button: HTMLButtonElement;
  source: string;
  category: string;
}
export function SymbolPreview({
  target,
  close,
  hold,
  leave,
  id,
}: {
  target: PreviewTarget;
  close: () => void;
  hold: () => void;
  leave: () => void;
  id: string;
}) {
  const { t } = useTranslation();
  const panel = useRef<HTMLDivElement>(null);
  const [point, setPoint] = useState({ left: 0, top: 0 });
  const { button, symbol, source, category } = target;
  useLayoutEffect(() => {
    const position = () => {
      const rect = button.getBoundingClientRect();
      const grid = button.closest('[role="group"]')?.getBoundingClientRect() ?? rect;
      const box = panel.current!.getBoundingClientRect();
      const left =
        grid.right + box.width + 16 <= window.innerWidth
          ? grid.right + 8
          : grid.left - box.width - 8;
      setPoint({
        left: Math.max(8, Math.min(left, window.innerWidth - box.width - 8)),
        top: Math.max(
          8,
          Math.min(
            rect.top + rect.height / 2 - box.height / 2,
            window.innerHeight - box.height - 8,
          ),
        ),
      });
    };
    position();
    const scroll = (e: Event) => {
      // 搜索框内长文字的滚动不影响锚点。方向键让列表自动滚动时，跟随仍可见的焦点。
      if (!(e.target instanceof Node) || !e.target.contains(button)) return;
      if (document.activeElement === button && e.target instanceof Element) {
        const list = e.target.getBoundingClientRect();
        const rect = button.getBoundingClientRect();
        if (rect.bottom > list.top && rect.top < list.bottom) {
          position();
          return;
        }
      }
      close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close();
      }
    };
    const other = () => close();
    window.dispatchEvent(new Event("symbol-preview-open"));
    window.addEventListener("symbol-preview-open", other);
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", scroll, true);
    window.addEventListener("pointerdown", close, true);
    return () => {
      window.removeEventListener("symbol-preview-open", other);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", scroll, true);
      window.removeEventListener("pointerdown", close, true);
    };
  }, [button, close]);
  return createPortal(
    <div
      ref={panel}
      role="tooltip"
      id={id}
      onMouseEnter={hold}
      onMouseLeave={leave}
      style={point}
      className="fixed z-50 flex w-48 max-w-full flex-col gap-2 rounded-md border border-border bg-background p-3 shadow-lg"
    >
      <div className="flex h-24 items-center justify-center rounded-sm bg-secondary">
        <SymbolThumb showPorts symbol={symbol} width={132} height={74} />
      </div>
      <div className="break-words text-sm font-medium">{symbolName(t, symbol)}</div>
      <div className="break-words text-xs text-muted-foreground">
        {source} · {symbol.width} × {symbol.height} pt
      </div>
      <div className="text-xs">
        {t(
          symbol.id === "bpmn_exclusive"
            ? "structure.gatewayX"
            : symbol.id === "bpmn_parallel"
              ? "structure.gatewayAll"
              : `explore.${symbolCapability(symbol.id, category)}`,
        )}
      </div>
    </div>,
    document.body,
  );
}
