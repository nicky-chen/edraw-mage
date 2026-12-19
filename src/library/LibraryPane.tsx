import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { SymbolThumb } from "@/components/SymbolThumb";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { categoryName, symbolName } from "@/lib/symbolNames";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";
import { cn } from "@/lib/utils";

/** 「我的库」分区的标识（不是符号分类）。 */
const MY_LIB = "myLib";
/** 导入成功的提示停这么久（毫秒）后自己消失；失败的留着，直到下一次导入或手动关掉。 */
const IMPORT_NOTE_MS = 6000;

function Section({
  title,
  open,
  onToggle,
  children,
}: {
  title: string;
  open: boolean;
  onToggle: () => void;
  children: ReactNode;
}) {
  return (
    <section>
      <button
        type="button"
        aria-expanded={open}
        onClick={onToggle}
        className="flex h-6 w-full items-center gap-1 rounded-sm px-1 text-xs font-medium text-foreground hover:bg-secondary"
      >
        <Icon name={open ? "caretUp" : "caretDown"} size={10} className="text-tertiary" />
        {title}
      </button>
      {open && children}
    </section>
  );
}

function SymbolGrid({
  symbols,
  onInsert,
}: {
  symbols: readonly SymbolSummary[];
  onInsert: (symbol: SymbolSummary) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid grid-cols-4 gap-0.5 px-0.5 pb-2">
      {symbols.map((symbol) => {
        const label = symbolName(t, symbol);
        return (
          <button
            key={symbol.id}
            type="button"
            aria-label={label}
            title={label}
            onClick={() => onInsert(symbol)}
            className="flex h-8 items-center justify-center rounded-sm hover:bg-accent"
          >
            <SymbolThumb symbol={symbol} />
          </button>
        );
      })}
    </div>
  );
}

/**
 * 符号库面板：搜索、标题行、带边框的分区卡片（我的库 + 各符号分类）、底部「更多符号」。
 * 符号与缩略图来自引擎的符号目录；显示哪些分类由符号库目录对话框决定。
 * 点一个符号：按默认尺寸插到页面中心的空位上。「导入符号」选一个符号包文件交给引擎，
 * 装进来的包立刻成为面板里的一组。
 */
export function LibraryPane({ onOpenDialog }: { onOpenDialog: () => void }) {
  const { t } = useTranslation();
  const { symbols, libraryCategories, insertSymbol, importSymbolPack } = useEditorActions();
  const [query, setQuery] = useState("");
  /** 收起了的分区（分类标识或「我的库」）。搜索时一律展开。 */
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  /** 最近一次导入的结果（成功的一句说明，或失败原因）。 */
  const [importNote, setImportNote] = useState<{ failed: boolean; text: string } | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!importNote || importNote.failed) return;
    const timer = window.setTimeout(() => setImportNote(null), IMPORT_NOTE_MS);
    return () => window.clearTimeout(timer);
  }, [importNote]);

  /** 选了一个符号包文件：读出文本交给引擎；选完清空，同一个文件连选两次也会触发。 */
  const importPicked = async (file: File | undefined) => {
    if (fileInput.current) fileInput.current.value = "";
    if (!file) return;
    try {
      const report = await importSymbolPack(await file.text());
      setImportNote({
        failed: false,
        text:
          t("library.importDone", {
            name: report.name || report.id,
            count: report.stencils,
          }) + (report.persisted ? "" : t("library.importRunOnly")),
      });
    } catch (error) {
      setImportNote({
        failed: true,
        text: t("library.importFailed", {
          reason: error instanceof Error ? error.message : String(error),
        }),
      });
    }
  };

  const needle = query.trim().toLowerCase();
  const searching = needle !== "";
  const groups = useMemo(
    () =>
      symbols
        .filter((group) => libraryCategories.includes(group.category))
        .map((group) => ({
          category: group.category,
          name: group.name,
          symbols: searching
            ? group.symbols.filter((symbol) => symbolName(t, symbol).toLowerCase().includes(needle))
            : group.symbols,
        }))
        .filter((group) => group.symbols.length > 0),
    [symbols, libraryCategories, searching, needle, t],
  );
  // 「我的库」只在没搜索时出现
  const shown = [...(searching ? [] : [MY_LIB]), ...groups.map((group) => group.category)];
  const allOpen = shown.every((id) => !collapsed.includes(id));
  const toggle = (id: string) =>
    setCollapsed((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const toggleAll = () => setCollapsed(allOpen ? shown : []);

  return (
    <aside
      className="flex w-library shrink-0 flex-col bg-background"
      aria-label={t("library.title")}
    >
      <div className="pl-7 pr-3.5">
        <label className="mt-4 flex h-8 items-center gap-1.5 rounded-sm border border-border bg-background px-2 text-tertiary focus-within:border-primary">
          <Icon name="search" size={14} />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("library.search")}
            aria-label={t("library.search")}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
          />
        </label>
        <div className="mt-3 flex h-6 items-center justify-between">
          <h2 className="text-sm font-medium text-foreground">{t("library.title")}</h2>
          <button
            type="button"
            onClick={() => fileInput.current?.click()}
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-primary hover:underline"
          >
            <Icon name="import" size={14} />
            {t("library.importSymbol")}
          </button>
        </div>
        <input
          ref={fileInput}
          type="file"
          accept=".json,application/json"
          aria-label={t("library.importSymbol")}
          hidden
          onChange={(event) => void importPicked(event.target.files?.[0])}
        />
        {importNote && (
          <div
            role={importNote.failed ? "alert" : "status"}
            className={cn(
              "mt-1 flex items-start gap-1 px-1 text-xs",
              importNote.failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            <p className="min-w-0 flex-1">{importNote.text}</p>
            {importNote.failed && (
              <button
                type="button"
                aria-label={t("common.close")}
                onClick={() => setImportNote(null)}
                className="shrink-0 hover:underline"
              >
                <Icon name="close" size={10} />
              </button>
            )}
          </div>
        )}
      </div>

      <div className="ml-3 mr-0.5 mt-2 flex min-h-0 flex-1 flex-col overflow-y-auto rounded-md border border-border pl-4 pr-3">
        <div className="flex h-8 items-center justify-between">
          <button
            type="button"
            aria-expanded={allOpen}
            onClick={toggleAll}
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-foreground hover:bg-secondary"
          >
            <Icon name={allOpen ? "caretUp" : "caretDown"} size={10} className="text-tertiary" />
            {allOpen ? t("library.collapseAll") : t("library.expandAll")}
          </button>
          <button
            type="button"
            onClick={onOpenDialog}
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:bg-secondary"
          >
            <Icon name="manage" size={14} />
            {t("library.manage")}
          </button>
        </div>

        {!searching && (
          <Section
            title={t("library.myLib")}
            open={!collapsed.includes(MY_LIB)}
            onToggle={() => toggle(MY_LIB)}
          >
            <div className="flex h-24 flex-col items-center justify-center border-y border-border text-xs text-muted-foreground">
              <span>{t("library.emptyHint")}</span>
              <button
                type="button"
                onClick={() => fileInput.current?.click()}
                className="mt-1 text-primary hover:underline"
              >
                {t("library.importSymbol")}
              </button>
            </div>
          </Section>
        )}
        {groups.map((group) => (
          <Section
            key={group.category}
            title={categoryName(t, group)}
            open={!collapsed.includes(group.category)}
            onToggle={() => toggle(group.category)}
          >
            <SymbolGrid symbols={group.symbols} onInsert={(symbol) => insertSymbol(symbol.id)} />
          </Section>
        ))}
        {groups.length === 0 && (
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">
            {t("library.noResults")}
          </p>
        )}
      </div>

      <div className="py-3 pl-7 pr-3.5">
        <Button className="w-full" onClick={onOpenDialog}>
          {t("library.more")}
        </Button>
      </div>
    </aside>
  );
}
