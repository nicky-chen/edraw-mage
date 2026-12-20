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
  value,
  onPick,
  category,
}: {
  value?: string | null;
  onPick: (id: string) => void;
  category?: string;
}) {
  const { t } = useTranslation();
  const { symbols } = useEditorActions();
  const close = useCloseRibbonMenu();
  const groups = symbols.filter((group) =>
    group.symbols.length && (!category || group.category === category),
  );
  return (
    <div className="max-h-80 overflow-y-auto" onKeyDown={(event) => moveInPicker(event, 6)}>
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
                  onMouseEnter={(event) => event.currentTarget.focus({ preventScroll: true })}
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
