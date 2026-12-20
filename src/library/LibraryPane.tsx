import { canSaveSymbol } from "@/lib/selectionCaps";
import { AiContext } from "@/components/LocalAi";
import {
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { useEditorActions } from "@/lib/editorActions";
import { categoryName, isMyLibrary, MY_LIBRARY_CATEGORY, symbolName } from "@/lib/symbolNames";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

import { ConfirmDialog } from "./ConfirmDialog";
import { DropdownMenu, MenuPopup, type MenuItem } from "./Menu";
import { SymbolGrid } from "./SymbolGrid";

/** 导入成功的提示停这么久（毫秒）后自己消失；失败的留着，直到下一次导入或手动关掉。 */
const IMPORT_NOTE_MS = 6000;

/** 面板里的一节：标题行（折叠箭头、名称、右侧的符号计数与附加按钮）加可折叠的内容。 */
function Section({
  title,
  count,
  open,
  onToggle,
  actions,
  symbolTarget,
  children,
}: {
  title: string;
  /** 这一节有几个符号；搜索时是命中的个数。 */
  count: number;
  open: boolean;
  onToggle: () => void;
  /** 标题行右侧的附加控件（「我的库」的「存为符号」）。 */
  actions?: ReactNode;
  symbolTarget?: boolean;
  children: ReactNode;
}) {
  return (
    <section
      data-symbol-target={symbolTarget || undefined}
      className="rounded-md data-[receiving=true]:bg-accent data-[receiving=true]:ring-1 data-[receiving=true]:ring-inset data-[receiving=true]:ring-primary"
    >
      <div className="flex h-8 items-center">
        <button
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-sm px-1 text-xs font-medium text-foreground hover:bg-secondary"
        >
          <Icon name="menuTriangle" size={10} className={open ? "text-tertiary" : "-rotate-90 text-tertiary"} />
          <span className="truncate">{title}</span>
          <span className="sr-only">{count}</span>
        </button>
        {actions}
      </div>
      {open && children}
    </section>
  );
}

/**
 * 符号库面板：搜索、标题行、带边框的分区卡片（「我的库」+ 各符号分类）、底部「更多符号」。
 * 符号与缩略图来自引擎的符号目录；显示哪些分类由库目录对话框决定（记在本地）。
 * 点一个符号：按默认尺寸插到可视区正中的空位上；拖到画布上：落在松开的位置。
 * 「我的库」是把画布上的图形存成符号的地方：恰好选中一个图形时可以「存为符号」，右键符号可以删除。
 */
export function LibraryPane({ onOpenDialog }: { onOpenDialog: () => void }) {
  const ai = useContext(AiContext);
  const { t } = useTranslation();
  const {
    scene,
    symbols,
    libraryCategories,
    insertSymbol,
    importSymbolPack,
    saveSelectionAsSymbol,
    removeLibrarySymbol,
  } = useEditorActions();
  const [query, setQuery] = useState("");
  /** 收起了的分区（分类标识或「我的库」）。搜索时一律展开。 */
  const [collapsed, setCollapsed] = useState<readonly string[]>([]);
  /** 最近一次导入的结果（成功的一句说明，或失败原因）。 */
  const [importNote, setImportNote] = useState<{ failed: boolean; text: string } | null>(null);
  /** 右键「我的库」里的符号弹出的菜单：是哪个符号、指针在哪（视口 px）。 */
  const [menu, setMenu] = useState<{ symbol: SymbolSummary; left: number; top: number } | null>(
    null,
  );
  /** 被右键的那个缩略图：菜单收起后焦点回到它。 */
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  /** 等着确认删除的符号。 */
  const [doomed, setDoomed] = useState<SymbolSummary | null>(null);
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
  /** 「我的库」在符号目录里的那一组（没存过符号时目录里没有它）。 */
  const mine = symbols.find(isMyLibrary);
  const groups = useMemo(
    () =>
      symbols
        // 搜索时在全部目录里找（包括移出面板的分类），命中的分类临时显示
        .filter((group) => searching || libraryCategories.includes(group.category))
        .filter((group) => searching || !isMyLibrary(group))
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
  // 「我的库」固定在最上面：没搜索时才单独成节（搜索时它和别的分类一样按命中列出）。
  // 目录里有它的时候跟着库目录对话框的勾选走；还没有符号时总是给一句引导。
  const showMine = !searching && (!mine || libraryCategories.includes(MY_LIBRARY_CATEGORY));
  const shown = [
    ...(showMine ? [MY_LIBRARY_CATEGORY] : []),
    ...groups.map((group) => group.category),
  ];
  const allOpen = shown.every((id) => !collapsed.includes(id));
  const toggle = (id: string) =>
    setCollapsed((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );

  /** 「存为符号」只在恰好选中一个图形时可用（连接线、文本框、组合都存不了，引擎也会拒收）。 */
  const canSave = canSaveSymbol(scene);

  const manageItems: MenuItem[] = [
    { id: "add", label: t("library.menuAdd"), icon: "plus", onSelect: onOpenDialog },
    {
      id: "import",
      label: t("library.menuImport"),
      icon: "import",
      onSelect: () => fileInput.current?.click(),
    },
    {
      id: "collapse",
      label: t("library.collapseAll"),
      onSelect: () => setCollapsed(shown),
    },
    { id: "expand", label: t("library.expandAll"), onSelect: () => setCollapsed([]) },
  ];

  const symbolMenu: MenuItem[] | null = menu
    ? [
        {
          id: "insert",
          label: t("library.insertToCanvas"),
          icon: "plus",
          onSelect: () => insertSymbol(menu.symbol.id),
        },
        {
          id: "remove",
          label: t("library.removeFromMyLib"),
          icon: "trash",
          onSelect: () => setDoomed(menu.symbol),
        },
      ]
    : null;

  /** 右键「我的库」里的符号：弹菜单（插入 / 删除）。 */
  const openSymbolMenu = (symbol: SymbolSummary, event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    menuTrigger.current = event.currentTarget;
    setMenu({ symbol, left: event.clientX, top: event.clientY });
  };

  return (
    <aside
      className="flex w-library shrink-0 flex-col bg-background"
      aria-label={t("library.title")}
    >
      <div className="px-4">
        <label className="mt-4 flex h-8 items-center gap-1.5 rounded-sm border border-border bg-background px-2 text-tertiary focus-within:border-primary">
          <Icon name="search" size={16} className="text-tertiary" />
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
            className="flex items-center gap-1 rounded-md text-xs text-primary hover:underline"
            onClick={() => ai.open("diagram", t("ai.symbolPrompt"))}
          >
            <Icon name="sparkles" size={14} className="text-primary" />
            {t("ai.symbol")}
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
            className={
              importNote.failed
                ? "mt-1 flex items-start gap-1 px-1 text-xs text-destructive"
                : "mt-1 flex items-start gap-1 px-1 text-xs text-muted-foreground"
            }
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

      <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-y-auto border-t border-border px-4">
        <div className="-mx-4 mb-1 flex h-10 shrink-0 items-center justify-between border-b border-border px-3">
          <button
            type="button"
            aria-expanded={allOpen}
            onClick={() => setCollapsed(allOpen ? shown : [])}
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-foreground hover:bg-secondary"
          >
            <Icon name={allOpen ? "chevronsUp" : "chevronsDown"} size={14} className="text-current" />
            {allOpen ? t("library.collapseAll") : t("library.expandAll")}
          </button>
          <DropdownMenu label={t("library.manage")} icon="settings" items={manageItems} />
        </div>

        {showMine && (
          <Section
            symbolTarget
            title={t("library.myLib")}
            count={mine?.symbols.length ?? 0}
            open={!collapsed.includes(MY_LIBRARY_CATEGORY)}
            onToggle={() => toggle(MY_LIBRARY_CATEGORY)}
            actions={
              <button
                type="button"
                disabled={!canSave}
                title={canSave ? t("library.saveSymbol") : t("library.saveSymbolHint")}
                onClick={saveSelectionAsSymbol}
                className="ml-1 flex shrink-0 items-center gap-1 rounded-sm px-1 text-xs text-primary hover:underline disabled:text-disabled disabled:no-underline"
              >
                <Icon name="saveSymbol" size={14} />
                {t("library.saveSymbol")}
              </button>
            }
          >
            {mine && mine.symbols.length > 0 ? (
              <SymbolGrid
                symbols={mine.symbols}
                onInsert={(symbol) => insertSymbol(symbol.id)}
                onContextMenu={openSymbolMenu}
                aria-label={t("library.myLib")}
              />
            ) : (
              <div className="mb-2 mt-1 flex min-h-16 flex-col items-center justify-center rounded-md border border-dashed border-border px-2 py-2 text-center text-xs text-tertiary">
                <span>{t("library.emptyHint")}</span>
                <button
                  type="button"
                  onClick={() => fileInput.current?.click()}
                  className="mt-1 text-primary hover:underline"
                >
                  {t("library.importSymbol")}
                </button>
              </div>
            )}
          </Section>
        )}
        {groups.map((group) => (
          <Section
            key={group.category}
            title={categoryName(t, group)}
            count={group.symbols.length}
            open={!collapsed.includes(group.category)}
            onToggle={() => toggle(group.category)}
          >
            <SymbolGrid
              symbols={group.symbols}
              onInsert={(symbol) => insertSymbol(symbol.id)}
              onContextMenu={isMyLibrary(group) ? openSymbolMenu : undefined}
            />
          </Section>
        ))}
        {searching && groups.length === 0 && (
          <p className="px-1 py-6 text-center text-xs text-muted-foreground">
            {t("library.noSymbolResults")}
          </p>
        )}
      </div>

      <div className="py-3 px-4">
        <Button className="w-full" onClick={onOpenDialog}>
          {t("library.more")}
        </Button>
      </div>

      {menu && symbolMenu && (
        <MenuPopup
          label={t("library.myLib")}
          items={symbolMenu}
          left={menu.left}
          top={menu.top}
          onClose={() => setMenu(null)}
          returnFocusTo={menuTrigger}
        />
      )}
      {doomed && (
        <ConfirmDialog
          title={t("library.removeSymbolTitle")}
          message={t("library.removeSymbolConfirm", { name: symbolName(t, doomed) })}
          confirmLabel={t("common.delete")}
          onClose={() => setDoomed(null)}
          onConfirm={() => removeLibrarySymbol(doomed.id)}
        />
      )}
    </aside>
  );
}
