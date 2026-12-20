import { useRef, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

const rowSelector = 'button[role="option"], button[role="menuitemradio"]';

/** 字体和字号按可见行数翻页，保留一行上下文。 */
export function pageFontOptions(e: KeyboardEvent<HTMLDivElement>) {
  if (e.key === "PageUp" || e.key === "PageDown") {
    const rows = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>(rowSelector));
    const at = rows.indexOf(e.target as HTMLButtonElement);
    if (at === -1) return;
    e.preventDefault();
    e.stopPropagation();
    const page = Math.max(
      1,
      Math.floor(e.currentTarget.clientHeight / (rows[at]?.offsetHeight || 1)) - 1,
    );
    rows[Math.max(0, Math.min(rows.length - 1, at + (e.key === "PageUp" ? -page : page)))]?.focus();
    return;
  }
}

/** 开始页和设计页共用键盘导航，不改各自的应用方式。 */
export function useFontFilter() {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [query, updateQuery] = useState("");
  const setQuery = (value: string) => {
    if (list.current) list.current.scrollTop = 0;
    updateQuery(value);
  };
  const onListKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || e.altKey || e.metaKey || e.ctrlKey)
      return;
    if (e.key === "ArrowUp" && e.target === list.current?.querySelector(rowSelector)) {
      e.preventDefault();
      e.stopPropagation();
      input.current?.focus();
      return;
    }
    if (e.key === "PageUp" || e.key === "PageDown") return pageFontOptions(e);
    if (e.key === "Backspace" || (e.key.length === 1 && e.key !== " ")) {
      e.preventDefault();
      e.stopPropagation();
      input.current?.focus();
      setQuery(e.key === "Backspace" ? Array.from(query).slice(0, -1).join("") : query + e.key);
    }
  };
  function field(onEnter: () => void, design = false) {
    const label = t("ribbon.font.search");
    return (
      <div
        className={cn(
          "flex shrink-0 items-center gap-1 rounded-sm border border-border bg-background px-1.5 focus-within:border-primary",
          design ? "mx-2 h-7" : "mx-1 mt-1 h-8",
        )}
      >
        <Icon name="search" size={design ? 14 : 12} className="shrink-0 text-tertiary" />
        <input
          ref={input}
          data-autofocus=""
          type={design ? "search" : "text"}
          value={query}
          aria-label={label}
          placeholder={label}
          className="min-w-0 flex-1 appearance-none bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              onEnter();
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              const rows = list.current?.querySelectorAll<HTMLButtonElement>(rowSelector);
              if (rows?.length) rows[e.key === "ArrowDown" ? 0 : rows.length - 1].focus();
            }
          }}
        />
        {query && !design && (
          <button
            type="button"
            tabIndex={-1}
            aria-label={t("ribbon.font.clear")}
            className="flex h-5 w-5 items-center justify-center rounded-sm hover:bg-menu-hover"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              setQuery("");
              input.current?.focus();
            }}
          >
            <Icon name="close" size={12} className="text-tertiary" />
          </button>
        )}
      </div>
    );
  }
  return { query, list, field, onListKey };
}
