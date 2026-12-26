import { useLayoutEffect, useRef, type PointerEvent } from "react";
import { moveInPicker } from "./pickerGrid";
import { useTranslation } from "react-i18next";

import { SymbolThumb } from "@/components/SymbolThumb";
import { useEditorActions } from "@/lib/editorActions";
import { categoryName, symbolName } from "@/lib/symbolNames";
import { cn } from "@/lib/utils";

import { RibbonMenuHeading, useCloseRibbonMenu } from "./RibbonMenu";

/**
 * 符号选择浮层的内容：按分类分段的缩略图网格（符号与缩略图来自引擎的符号目录）。
 * `value` 是当前形状的标识（高亮）；选一个之后收起菜单。符号包里的符号标识是 `包/符号`。
 * `category` 给出时只列这一个分类（如「容器」下拉只列「标题栏与容器」）。
 */
export function SymbolPicker({
  onSymbolPress,
  value,
  onPick,
  category,
}: {
  onSymbolPress?: (e: PointerEvent<HTMLButtonElement>, id: string, close: () => void) => void;
  value?: string | null;
  onPick: (id: string) => void;
  category?: string;
}) {
  const { t } = useTranslation();
  const { symbols, catalogState, retryCatalog } = useEditorActions();
  const picker = useRef<HTMLDivElement>(null);
  const pending = !symbols.length && catalogState !== "ready";
  useLayoutEffect(() => {
    const root = picker.current;
    if (catalogState === "loading" || !root || document.activeElement !== root) return;
    const buttons = root.querySelectorAll("button");
    const target = root.hasAttribute("data-from-end")
      ? buttons[buttons.length - 1]
      : root.querySelector<HTMLButtonElement>("button[data-autofocus]") ?? buttons[0];
    target?.focus();
  }, [catalogState]);
  const close = useCloseRibbonMenu();
  const groups = symbols.filter((group) =>
    group.symbols.length && (!category || group.category === category),
  );
  return (
    <div
      ref={picker}
      tabIndex={-1}
      data-menu-pending={pending ? "" : undefined}
      data-autofocus={pending && catalogState === "loading" ? "" : undefined}
      className="max-h-80 overflow-y-auto"
      onKeyDown={(event) => moveInPicker(event, 6)}
    >
      {pending && catalogState === "loading" && (
        <p role="status" className="px-3 py-2 text-center text-xs text-muted-foreground">
          {t("rail.loading")}
        </p>
      )}
      {pending && catalogState === "failed" && (
        <div role="alert" className="px-3 py-2 text-center text-xs">
          <p>{t("library.catalogFailed")}</p>
          <button
            type="button"
            className="mt-1 rounded-md px-2 py-1 text-primary hover:bg-accent focus-visible:bg-accent"
            onClick={() => {
              picker.current?.focus();
              retryCatalog();
            }}
          >
            {t("start.retry")}
          </button>
        </div>
      )}
      {groups.map((group) => (
        <div key={group.category} data-picker-group role="group" aria-label={categoryName(t, group)}>
          {!category && <RibbonMenuHeading>{categoryName(t, group)}</RibbonMenuHeading>}
          <div className="grid grid-cols-6 gap-0.5 px-2 py-1">
            {group.symbols.map((symbol) => {
              const label = symbolName(t, symbol);
              const active = symbol.id === value;
              return (
                <button
                  key={symbol.id}
                  type="button"
                  title={label}
                  aria-label={label}
                  aria-pressed={active}
                  data-autofocus={active ? "" : undefined}
                  onPointerDown={event => onSymbolPress?.(event, symbol.id, close)}
                  onMouseMove={(event) => event.currentTarget.focus({ preventScroll: true })}
                  onClick={() => {
                    onPick(symbol.id);
                    close();
                  }}
                  className={cn(
                    "flex h-9 w-11 items-center justify-center rounded-sm border",
                    active
                      ? "border-primary bg-accent"
                      : "border-transparent hover:border-border hover:bg-menu-hover focus-visible:bg-menu-hover",
                  )}
                >
                  <SymbolThumb symbol={symbol} width={38} height={26} />
                </button>
              );
            })}
          </div>
        </div>
      ))}
    </div>
  );
}
