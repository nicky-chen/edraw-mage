import { cn } from "@/lib/utils";
import { pressLibraryItem } from "./libraryPointer";
import { clearMaterialSearch, materialKeys } from "./materialKeys";
import { chartLabelKey, kinds, type ChartKind } from "@/lib/chartSpec";
import { Captions, SlidersHorizontal } from "lucide-react";
import { chartSamples } from "./ChartShelf";
import { useLayoutEffect, useCallback } from "react";
import { LANGUAGES } from "@/i18n";
import {
  matchesSymbolLabel,
  alwaysOpenLibraries,
  libraryOrder,
  moveLibrary,
  observeSymbolLists,
  searchSymbols,
  showSymbolLabels,
  saveSymbolLabels,
  symbolLists,
  toggleSymbolPin,
} from "@/lib/symbolDiscovery";
import { workspaceLibrary } from "@/lib/templateWorkspace";
import { createFileSink, fileStem } from "@/lib/export";
import { libraryEdit } from "@/lib/ipc";
import { arrangeCaps, canSaveSymbol, selectionCaps } from "@/lib/selectionCaps";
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
import {
  categoryName,
  isMyLibrary,
  isNamedLibrary,
  MY_LIBRARY_CATEGORY,
  splitSymbolId,
  symbolName,
} from "@/lib/symbolNames";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

import { EditSymbolDialog } from "./EditSymbolDialog";
import { ConfirmDialog } from "./ConfirmDialog";
import { DropdownMenu, MenuPopup, type MenuItem } from "./Menu";
import { artwork } from "./vectorArt";
import { artLabel, stickers } from "./stickerCatalog";
import { ArtworkTile } from "./ArtworkTile";
import { writeStructureDrag } from "./symbolDrag";
import { ScratchPane } from "./ScratchPane";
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
  category,
  editor,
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
  category?: string;
  editor?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      data-library={category}
      data-symbol-target={symbolTarget || undefined}
      className="rounded-md data-[receiving=true]:bg-accent data-[receiving=true]:ring-1 data-[receiving=true]:ring-inset data-[receiving=true]:ring-primary"
    >
      <div className="flex h-8 items-center">
        {editor ?? (
          <button
            type="button"
            aria-expanded={open}
            onClick={onToggle}
            className="flex h-6 min-w-0 flex-1 items-center gap-1 rounded-sm px-1 text-xs font-medium text-foreground hover:bg-secondary"
          >
            <Icon
              name="menuTriangle"
              size={10}
              className={open ? "text-tertiary" : "-rotate-90 text-tertiary"}
            />
            <span className="truncate">{title}</span>
            <span
              className={
                category?.startsWith("filter/")
                  ? "ml-auto shrink-0 text-muted-foreground"
                  : "sr-only"
              }
            >
              {count}
            </span>
          </button>
        )}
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
const structureAliases = {
  entity: ["ERD", "主外键", "主外鍵", "PK", "FK"],
  class: ["UML", "类图", "類別圖"],
  lifeline: ["UML", "顺序图", "順序圖", "生命线", "生命線", "sequence diagram"],
  rack: ["6U", "机架", "機架", "rack"],
};
const scopes = ["allSymbols", "pinned", "latest", "used"] as const;
type Scope = (typeof scopes)[number];
export type SymbolShelfState = {
  query: string;
  scope: Scope;
  open: boolean;
  closed: readonly string[];
  searchClosed: readonly string[];
  offset: number;
  filteredOffset: number;
};
const deviceGroups: Record<string, string[]> = {
  networking: [
    "network_router",
    "network_switch",
    "load_balancer",
    "api_gateway",
    "dns_server",
    "optical_terminal",
  ],
  equipment: ["server_rack", "workstation", "edge_node"],
  security: ["firewall", "identity_service", "vpn_gateway", "intrusion_sensor"],
  storage: ["storage_array", "cache_service"],
  wireless: ["wireless_ap", "radio_tower"],
  service: ["message_queue"],
};

export function LibraryPane({
  memory,
  search,
  onSearchHandled,
  onStructure,
  onChart,
  onOpenDialog,
  naming,
  onNaming,
  refresh,
  catalogState = "ready",
  onScratchPut,
}: {
  /** 便签簿条目落到画布上（松开处的页面坐标）。 */
  onScratchPut?: (id: string, at: import("@/lib/types/bindings/Point").Point) => void;
  memory?: Map<string, SymbolShelfState>;
  search?: { query: string } | null;
  onSearchHandled?: () => void;
  onStructure?: (role: "entity" | "class" | "lifeline" | "rack") => void;
  onChart?: (kind: ChartKind) => void;
  onOpenDialog: () => void;
  naming?: string | null;
  onNaming?: (id: string | null) => void;
  refresh?: () => Promise<void>;
  catalogState?: "loading" | "ready" | "failed";
}) {
  const ai = useContext(AiContext);
  const { t, i18n } = useTranslation();
  /** 面板内的两个页签：符号库（原有内容）与便签簿。 */
  const [pane, setPane] = useState<"symbols" | "scratch">("symbols");
  const {
    scene,
    symbols,
    libraryCategories,
    setLibraryCategories,
    newLibrary,
    insertSymbol,
    arrange,
    importSymbolPack,
    saveSelectionAsSymbol,
    removeLibrarySymbol,
  } = useEditorActions();
  const previous = memory?.get("symbols");
  const [query, setQuery] = useState(search?.query ?? previous?.query ?? "");
  /** 收起了的分区（分类标识或「我的库」）。搜索时一律展开。 */
  const [normalClosed, setNormalClosed] = useState<readonly string[]>(previous?.closed ?? []);
  const [searchClosed, setSearchClosed] = useState<readonly string[]>(
    search ? [] : (previous?.searchClosed ?? []),
  );
  const [filtersOpen, showFilters] = useState(previous?.open ?? false);
  const [filter, setFilter] = useState<Scope>(
    search ? "allSymbols" : (previous?.scope ?? "allSymbols"),
  );
  const [labels, setLabels] = useState(showSymbolLabels);
  const scope = naming ? "allSymbols" : filter;
  const limited = scope !== "allSymbols";
  const [lists, setLists] = useState(symbolLists);
  const [detail, setDetail] = useState<HTMLButtonElement | null>(null);
  const dismiss = useCallback(() => setDetail(null), []);
  const list = useRef<HTMLDivElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const position = useRef(previous?.offset ?? 0);
  const resume = useRef(search ? 0 : (previous?.filteredOffset ?? 0));
  const [lastSearch, setLastSearch] = useState(search);
  if (search !== lastSearch) {
    setLastSearch(search);
    if (search) {
      setFilter("allSymbols");
      setQuery(search.query);
      setSearchClosed([]);
    }
  }
  useLayoutEffect(() => {
    if (!search) return;
    if (list.current) list.current.scrollTop = 0;
    searchField.current?.focus();
    onSearchHandled?.();
  }, [search, onSearchHandled]);
  useEffect(() => observeSymbolLists(() => setLists(symbolLists())), []);
  /** 最近一次导入的结果（成功的一句说明，或失败原因）。 */
  const [importNote, setImportNote] = useState<{ failed: boolean; text: string } | null>(null);
  /** 右键「我的库」里的符号弹出的菜单：是哪个符号、指针在哪（视口 px）。 */
  const [menu, setMenu] = useState<{
    symbol: SymbolSummary;
    left: number;
    top: number;
    target: HTMLButtonElement;
  } | null>(null);
  /** 被右键的那个缩略图：菜单收起后焦点回到它。 */
  const menuTrigger = useRef<HTMLButtonElement | null>(null);
  /** 等着确认删除的符号。 */
  const [doomed, setDoomed] = useState<SymbolSummary | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const importTarget = useRef<string | null>(null);
  const [emptyToDelete, confirmDelete] = useState<{ id: string; name: string } | null>(null);
  const namingField = useRef<HTMLInputElement>(null);
  const finishName = async (id: string, original: string, raw: string) => {
    onNaming?.(null);
    const name = raw.trim();
    if (name === original) return;
    if (
      !name ||
      name === t("library.myLib") ||
      symbols.some((g) => g.name.toLowerCase() === name.toLowerCase())
    ) {
      setImportNote({ failed: true, text: t("localLibrary.duplicate") });
      return;
    }
    try {
      await libraryEdit({ kind: "rename", id, name });
      await refresh?.();
      setImportNote(null);
    } catch {
      setImportNote({ failed: true, text: t("localLibrary.error") });
    }
  };
  useEffect(() => {
    if (!naming) return;
    const input = namingField.current;
    if (!input) return;
    input.focus();
    input.select();
    input.scrollIntoView({ block: "nearest" });
  }, [naming]);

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
      const target = importTarget.current;
      importTarget.current = null;
      if (target) {
        await libraryEdit({ kind: "import", id: target, json: await file.text() });
        await refresh?.();
        setImportNote(null);
        return;
      }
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

  const needle = naming ? "" : query.trim().toLowerCase();
  const searching = needle !== "";
  /** 「我的库」在符号目录里的那一组（没存过符号时目录里没有它）。 */
  const mine = symbols.find(isMyLibrary);
  const [order, setOrder] = useState(libraryOrder.read);
  const allNamed = symbols
    .filter(isNamedLibrary)
    .reverse()
    .sort((a, b) => order.indexOf(a.category) - order.indexOf(b.category));
  const named = allNamed.filter((g) => libraryCategories.includes(g.category));
  const always = alwaysOpenLibraries.read();
  async function exportLibrary(id: string, title: string, symbol?: string) {
    try {
      const json = await libraryEdit({ kind: "export", id, symbol: symbol ?? null });
      const untitled = t("library.myLib");
      const sink = createFileSink({ untitled, filterName: () => "JSON" });
      await sink.open({
        data: new TextEncoder().encode(json),
        extension: "json",
        number: null,
        stem: fileStem(title, untitled),
      });
    } catch {
      setImportNote({ failed: true, text: t("localLibrary.exportFailed") });
    }
  }
  const workspace = scene?.doc?.workspace;
  const collapsed = searching || limited ? searchClosed : normalClosed;
  const setCollapsed = searching || limited ? setSearchClosed : setNormalClosed;
  useLayoutEffect(() => {
    if (list.current)
      list.current.scrollTop =
        searching || scope !== "allSymbols" ? resume.current : position.current;
    resume.current = 0;
  }, [searching, scope]);
  useLayoutEffect(() => {
    memory?.set("symbols", {
      query,
      scope,
      open: filtersOpen,
      closed: normalClosed,
      searchClosed,
      offset: position.current,
      filteredOffset: list.current?.scrollTop ?? 0,
    });
  }, [memory, query, scope, filtersOpen, normalClosed, searchClosed]);
  const sources = useMemo(
    () => new Map(symbols.flatMap((g) => g.symbols.map((s) => [s.id, g] as const))),
    [symbols],
  );
  const byId = useMemo(
    () => new Map(symbols.flatMap((group) => group.symbols.map((s) => [s.id, s] as const))),
    [symbols],
  );
  // 当前页只从可见渲染项提取符号标识，始终从目录插入新符号，不复制原元素的数据。
  const pageItems = scope === "used" ? scene?.items : undefined;
  const groups = useMemo(() => {
    if (scope !== "allSymbols") {
      const ids =
        scope === "used"
          ? [
              ...new Set(
                pageItems?.flatMap((item) =>
                  item.kind === "shape" ? (item.stencil ?? item.shape ?? []) : [],
                ),
              ),
            ]
          : lists[scope === "latest" ? "recent" : "pinned"];
      const group = {
        category: "filter/" + scope,
        name: t(
          scope === "used"
            ? "studio.onPage"
            : scope === "latest"
              ? "explore.recent"
              : "explore.pinned",
        ),
        symbols: ids.flatMap((id) => byId.get(id) ?? []),
      };
      if (!group.symbols.length) return [];
      return searching
        ? searchSymbols(
            [group],
            needle,
            (s) => (s.name ? [s.name] : LANGUAGES.map((lng) => i18n.t("shape." + s.id, { lng }))),
            [],
            (key) => LANGUAGES.map((lng) => i18n.t(key, { lng })),
          )
        : [group];
    }
    const catalog = workspaceLibrary(symbols, workspace, t);
    if (searching) {
      const recommended =
        catalog.find((g) => g.category === "workspace")?.symbols.map((s) => s.id) ?? [];
      const found = searchSymbols(
        symbols,
        needle,
        (s) => (s.name ? [s.name] : LANGUAGES.map((lng) => i18n.t(`shape.${s.id}`, { lng }))),
        recommended,
        (key) => LANGUAGES.map((lng) => i18n.t(key, { lng })),
      );
      const matched = found.flatMap((g) => g.symbols).filter((s) => recommended.includes(s.id));
      if (!matched.length) return found;
      return [
        { category: "recommended", name: t("explore.recommended"), symbols: matched },
        ...found
          .map((g) => ({ ...g, symbols: g.symbols.filter((s) => !recommended.includes(s.id)) }))
          .filter((g) => g.symbols.length),
      ];
    }
    const normal = catalog.filter(
      (g) =>
        libraryCategories.includes(g.category) &&
        !isMyLibrary(g) &&
        !isNamedLibrary(g) &&
        g.symbols.length,
    );
    const extra = (["pinned", "recent"] as const)
      .map((category) => ({
        category,
        name: t(`explore.${category}`),
        symbols: lists[category]
          .filter((id) => category === "pinned" || !lists.pinned.includes(id))
          .flatMap((id) => byId.get(id) ?? []),
      }))
      .filter((g) => g.symbols.length);
    return [
      ...normal.filter((g) => g.category === "workspace"),
      ...extra,
      ...normal
        .filter((g) => g.category !== "workspace")
        .flatMap((g) => {
          if (
            g.category !== "equipment" ||
            !workspace ||
            !["network", "architecture"].includes(workspace.category)
          )
            return [g];
          const parts = Object.entries(deviceGroups)
            .map(([key, ids]) => ({
              category: "devices/" + key,
              name: t("structure." + key),
              symbols: g.symbols.filter((s) => ids.includes(s.id)),
            }))
            .filter((p) => p.symbols.length);
          const rest = g.symbols.filter((s) => !parts.some((p) => p.symbols.includes(s)));
          return rest.length ? [...parts, { ...g, symbols: rest }] : parts;
        }),
    ];
  }, [
    symbols,
    libraryCategories,
    searching,
    needle,
    t,
    i18n,
    workspace,
    lists,
    scope,
    pageItems,
    byId,
  ]);
  // 「我的库」固定在最上面：没搜索时才单独成节（搜索时它和别的分类一样按命中列出）。
  // 目录里有它的时候跟着库目录对话框的勾选走；还没有符号时总是给一句引导。
  const showMine =
    !limited && !searching && (!mine || libraryCategories.includes(MY_LIBRARY_CATEGORY));
  const structures =
    !limited && onStructure
      ? (["entity", "class", "lifeline", "rack"] as const).filter(
          (k) =>
            !searching ||
            [
              k,
              ...LANGUAGES.map((lng) => i18n.t("structure." + k, { lng })),
              ...structureAliases[k],
            ].some((label) => matchesSymbolLabel(label, needle)),
        )
      : [];
  const chartKinds =
    !limited && onChart
      ? kinds.filter((kind) =>
          searching
            ? [kind, ...LANGUAGES.map((lng) => i18n.t(chartLabelKey(kind), { lng }))].some((name) =>
                matchesSymbolLabel(name, needle),
              )
            : workspace?.category === "chart" &&
              workspace.subcategory !== "gantt" &&
              ["bar", "line", "pie", "ring"].includes(kind),
        )
      : [];
  const art = useMemo(() => {
    if (!searching || limited) return [];
    return (["icon", "sticker"] as const).flatMap((source) => {
      const all = LANGUAGES.some((lng) =>
        matchesSymbolLabel(i18n.t("rail." + source, { lng }), needle),
      );
      return (source === "sticker" ? stickers : artwork(false))
        .filter(
          (item) =>
            all ||
            matchesSymbolLabel(item.id, needle) ||
            LANGUAGES.some((lng) => matchesSymbolLabel(artLabel(t, item.id, lng), needle)),
        )
        .map((item) => ({ source, item }));
    });
  }, [searching, needle, i18n, limited, t]);
  const shown = [
    ...(art.length ? ["artwork"] : []),
    ...(chartKinds.length ? ["dataCharts"] : []),
    ...(structures.length ? ["structures"] : []),
    ...(!searching && !limited ? named.map((g) => g.category) : []),
    ...(showMine ? [MY_LIBRARY_CATEGORY] : []),
    ...groups.map((group) => group.category),
  ];
  const chooseScope = (next: Scope) => {
    setFilter(next);
    setSearchClosed([]);
    dismiss();
  };
  const allOpen = shown.every((id) => !collapsed.includes(id));
  const toggle = (id: string) =>
    setCollapsed((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );

  /** 「存为符号」只在恰好选中一个图形时可用（连接线、文本框、组合都存不了，引擎也会拒收）。 */
  const canSave = canSaveSymbol(scene);

  const manageItems: MenuItem[] = [
    { id: "new", label: t("ribbon.newLibrary"), icon: "newLibrary", onSelect: newLibrary },
    { id: "add", label: t("library.menuAdd"), icon: "plus", onSelect: onOpenDialog },
    {
      id: "import",
      label: t("library.menuImport"),
      icon: "import",
      onSelect: () => {
        importTarget.current = null;
        fileInput.current?.click();
      },
    },
    {
      id: "collapse",
      label: t("library.collapseAll"),
      onSelect: () => setCollapsed(shown),
    },
    { id: "expand", label: t("library.expandAll"), onSelect: () => setCollapsed([]) },
    ...(named.length
      ? [
          {
            id: "close-libraries",
            label: t("localLibrary.closeAll"),
            disabled: named.every((g) => always.includes(g.category)),
            onSelect: () =>
              setLibraryCategories(
                libraryCategories.filter(
                  (id) => !id.startsWith("pack/userlib_") || always.includes(id),
                ),
              ),
          },
        ]
      : []),
  ];

  const [editingSymbol, setEditingSymbol] = useState<SymbolSummary>();
  const [replacement, setReplacement] = useState<{ source: string; symbol: SymbolSummary }>();
  const source = scene?.selection?.match_symbol;
  const canReplace = menu && arrangeCaps(selectionCaps(scene)).replaceShape;
  const personal = menu && /^(my_library|userlib_[^/]+)\//.test(menu.symbol.id);
  const symbolMenu: MenuItem[] | null = menu
    ? [
        {
          id: "insert",
          label: t("library.insertToCanvas"),
          icon: "plus",
          onSelect: () => insertSymbol(menu.symbol.id),
        },
        ...(canReplace
          ? [
              {
                id: "replace",
                label: t("localLibrary.replace"),
                onSelect: () =>
                  arrange({ kind: "replace_shape", ...splitSymbolId(menu.symbol.id) }),
              },
            ]
          : []),
        ...(canReplace && source
          ? [
              {
                id: "replaceMatching",
                label: t("localLibrary.matching"),
                onSelect: () => setReplacement({ source, symbol: menu.symbol }),
              },
            ]
          : []),
        ...(!personal
          ? [
              { id: "preview", label: t("explore.detail"), onSelect: () => setDetail(menu.target) },
              {
                id: "pin",
                label: t(lists.pinned.includes(menu.symbol.id) ? "explore.unpin" : "explore.pin"),
                onSelect: () => toggleSymbolPin(menu.symbol.id),
              },
            ]
          : [
              {
                id: "edit",
                label: t("localLibrary.edit"),
                onSelect: () => setEditingSymbol(menu.symbol),
              },
              {
                id: "export",
                label: t("localLibrary.exportOne"),
                onSelect: () => {
                  const [id, symbol] = menu.symbol.id.split("/");
                  void exportLibrary(id, menu.symbol.name, symbol);
                },
              },
              {
                id: "remove",
                label: t(
                  menu.symbol.id.startsWith("userlib_")
                    ? "localLibrary.removeSymbol"
                    : "library.removeFromMyLib",
                ),
                icon: "trash" as const,
                onSelect: () => setDoomed(menu.symbol),
              },
            ]),
      ]
    : null;

  /** 右键「我的库」里的符号：弹菜单（插入 / 删除）。 */
  const openSymbolMenu = (symbol: SymbolSummary, event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    menuTrigger.current = event.currentTarget;
    setMenu({ symbol, target: event.currentTarget, left: event.clientX, top: event.clientY });
  };

  return (
    <aside
      className="flex w-library shrink-0 flex-col bg-background"
      aria-label={t("library.title")}
      data-pane="symbols"
      onKeyDown={materialKeys}
    >
      <div
        role="tablist"
        aria-label={t("library.title")}
        className="flex h-9 shrink-0 items-center gap-1 border-b border-border px-4"
      >
        <button
          type="button"
          role="tab"
          aria-selected={pane === "symbols"}
          onClick={() => setPane("symbols")}
          className={cn(
            "h-7 rounded-sm px-2 text-xs",
            pane === "symbols"
              ? "bg-accent font-medium text-primary"
              : "text-muted-foreground hover:bg-secondary",
          )}
        >
          {t("scratch.symbols")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={pane === "scratch"}
          onClick={() => setPane("scratch")}
          className={cn(
            "h-7 rounded-sm px-2 text-xs",
            pane === "scratch"
              ? "bg-accent font-medium text-primary"
              : "text-muted-foreground hover:bg-secondary",
          )}
        >
          {t("scratch.title")}
        </button>
      </div>
      <div className={cn("flex min-h-0 flex-1 flex-col", pane === "scratch" && "hidden")}>
        <div className="px-4">
          <div className="mt-4 flex h-8 items-center gap-1.5 rounded-md border border-panel-line bg-background px-2 text-tertiary hover:border-tertiary focus-within:border-primary">
            <Icon name="search" size={15} strokeWidth={2.5} className="text-tertiary" />
            <input
              type="search"
              ref={searchField}
              onKeyDown={(event) =>
                clearMaterialSearch(
                  event,
                  query
                    ? () => setQuery("")
                    : limited
                      ? () => chooseScope("allSymbols")
                      : undefined,
                )
              }
              value={query}
              onChange={(event) => {
                setQuery(event.target.value);
                setSearchClosed([]);
                if (searching && list.current) list.current.scrollTop = 0;
              }}
              placeholder={t("library.search")}
              aria-label={t("library.search")}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
            />
            <button
              type="button"
              title={t("studio.filter")}
              aria-label={t("studio.filter")}
              aria-expanded={filtersOpen}
              className={cn(
                "rounded-sm p-1 hover:bg-accent",
                (filtersOpen || limited) && "text-primary",
              )}
              onClick={() => showFilters(!filtersOpen)}
            >
              <SlidersHorizontal size={14} aria-hidden />
            </button>
          </div>
          <div className="mt-1.5 flex h-6 items-center justify-between">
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
          {filtersOpen && (
            <div
              className="symbol-filters -mx-2 mt-1 flex items-center gap-1"
              role="group"
              aria-label={t("studio.filter")}
            >
              {scopes.map((key) => (
                <button
                  key={key}
                  type="button"
                  aria-pressed={scope === key}
                  data-symbol-scope={key}
                  className="h-7 flex-1 rounded-sm px-0.5 text-xs text-muted-foreground hover:bg-secondary focus-visible:outline focus-visible:outline-primary aria-pressed:bg-accent aria-pressed:font-medium aria-pressed:text-primary"
                  onClick={() => chooseScope(key)}
                >
                  {t(`studio.${key}`)}
                </button>
              ))}
              <button
                type="button"
                aria-label={t("studio.showNames")}
                title={t("studio.showNames")}
                aria-pressed={labels}
                className="flex h-7 w-7 items-center justify-center rounded-sm text-muted-foreground hover:bg-secondary aria-pressed:bg-accent aria-pressed:text-primary"
                onClick={() => {
                  saveSymbolLabels(!labels);
                  setLabels(!labels);
                }}
              >
                <Captions size={16} aria-hidden />
              </button>
            </div>
          )}
          {limited && !filtersOpen && (
            <button
              type="button"
              onClick={() => chooseScope("allSymbols")}
              className="mt-1 flex items-center gap-2 rounded-sm bg-accent px-2 py-1 text-xs text-primary"
            >
              {t(`studio.${scope}`)}
              <Icon name="close" size={10} />
            </button>
          )}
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

        <div
          ref={list}
          onScroll={(e) => {
            const top = e.currentTarget.scrollTop;
            if (!searching && !limited) position.current = top;
            const state = memory?.get("symbols");
            if (state)
              memory?.set("symbols", { ...state, offset: position.current, filteredOffset: top });
          }}
          className="mt-2 flex min-h-0 flex-1 scroll-pt-10 flex-col overflow-y-auto border-t border-border px-4"
        >
          <div className="sticky top-0 z-10 -mx-4 mb-1 flex h-10 shrink-0 bg-background items-center justify-between border-b border-border px-3">
            <button
              type="button"
              disabled={!shown.length}
              aria-expanded={allOpen}
              onClick={() => setCollapsed(allOpen ? shown : [])}
              className="flex items-center gap-1 rounded-sm px-1 text-xs text-foreground hover:bg-secondary"
            >
              <Icon
                name={allOpen ? "chevronsUp" : "chevronsDown"}
                size={14}
                className="text-current"
              />
              {allOpen ? t("library.collapseAll") : t("library.expandAll")}
            </button>
            <DropdownMenu label={t("library.manage")} icon="settings" items={manageItems} />
          </div>

          {catalogState === "loading" && (
            <p role="status" className="px-1 py-3 text-center text-xs text-muted-foreground">
              {t("rail.loading")}
            </p>
          )}
          {catalogState === "failed" && (
            <div role="alert" className="px-1 py-3 text-center text-xs">
              <p>{t("library.catalogFailed")}</p>
              <button
                type="button"
                className="mt-1 rounded-md px-2 py-1 text-primary hover:bg-accent"
                onClick={() => void refresh?.().catch(() => undefined)}
              >
                {t("start.retry")}
              </button>
            </div>
          )}
          {chartKinds.length > 0 && (
            <Section
              category="dataCharts"
              title={t("chartEdit.type")}
              count={chartKinds.length}
              open={!collapsed.includes("dataCharts")}
              onToggle={() => toggle("dataCharts")}
            >
              <div className="grid grid-cols-4 gap-1 pb-2">
                {chartKinds.map((kind) => {
                  const Glyph = chartSamples[kind];
                  const name = t(chartLabelKey(kind));
                  return (
                    <button
                      key={kind}
                      data-library-choice=""
                      type="button"
                      aria-label={t("explore.dataChart", { name })}
                      title={name + " · " + t("explore.chart")}
                      onClick={() => onChart?.(kind)}
                      className="flex h-11 items-center justify-center rounded-sm bg-secondary/60 text-primary hover:bg-accent"
                    >
                      <Glyph size={24} />
                    </button>
                  );
                })}
              </div>
            </Section>
          )}
          {!searching &&
            !limited &&
            named.map((group, position) => {
              const category = group.category;
              const id = category.slice(5);
              const editing = naming === id;
              const empty = !group.symbols.length;
              const shift = (by: number) => {
                const target = named[position + by];
                if (target)
                  setOrder(
                    moveLibrary(
                      allNamed.map((item) => item.category),
                      category,
                      target.category,
                    ),
                  );
              };
              const pinned = always.includes(category);
              const items: MenuItem[] = [
                {
                  id: "always",
                  label: t("localLibrary.always"),
                  checked: pinned,
                  onSelect: () => {
                    if (pinned) alwaysOpenLibraries.remove(category);
                    else alwaysOpenLibraries.push(category);
                    setLibraryCategories([...libraryCategories]);
                  },
                },
                {
                  id: "up",
                  label: t("localLibrary.up"),
                  disabled: !position,
                  onSelect: () => shift(-1),
                },
                {
                  id: "down",
                  label: t("localLibrary.down"),
                  disabled: position === named.length - 1,
                  onSelect: () => shift(1),
                },
                {
                  id: "export",
                  label: t("localLibrary.export"),
                  disabled: empty,
                  onSelect: () => void exportLibrary(id, group.name),
                },
                { id: "rename", label: t("localLibrary.rename"), onSelect: () => onNaming?.(id) },
                {
                  id: "hide",
                  label: t("localLibrary.hide"),
                  onSelect: () =>
                    setLibraryCategories(libraryCategories.filter((x) => x !== category)),
                },
              ];
              if (empty)
                items.push({
                  id: "delete",
                  label: t("localLibrary.remove"),
                  icon: "trash",
                  onSelect: () => confirmDelete({ id, name: group.name }),
                });
              return (
                <Section
                  key={category}
                  title={group.name}
                  category={category}
                  symbolTarget
                  count={group.symbols.length}
                  open={editing || !collapsed.includes(category)}
                  onToggle={() => toggle(category)}
                  editor={
                    editing ? (
                      <>
                        <Icon name="menuTriangle" size={10} className="text-tertiary" />
                        <input
                          ref={namingField}
                          onFocus={() => setQuery("")}
                          defaultValue={group.name}
                          aria-label={t("localLibrary.name")}
                          maxLength={100}
                          className="ml-0.5 -mr-1 h-8 min-w-0 flex-1 rounded-md border border-primary bg-background px-2 text-xs outline-none"
                          onBlur={(event) => {
                            if (!event.currentTarget.dataset.canceled)
                              void finishName(id, group.name, event.currentTarget.value);
                          }}
                          onKeyDown={(event) => {
                            event.stopPropagation();
                            if (event.nativeEvent.isComposing) return;
                            if (event.key === "Enter") {
                              event.preventDefault();
                              event.currentTarget.blur();
                            }
                            if (event.key === "Escape") {
                              event.preventDefault();
                              event.currentTarget.dataset.canceled = "true";
                              onNaming?.(null);
                            }
                          }}
                        />
                      </>
                    ) : undefined
                  }
                  actions={
                    !editing && (
                      <>
                        {canSave && (
                          <button
                            type="button"
                            aria-label={t("library.saveSymbol") + " " + group.name}
                            title={t("library.saveSymbol")}
                            className="p-1 text-primary hover:bg-menu-hover"
                            onClick={() => saveSelectionAsSymbol(category)}
                          >
                            <Icon name="saveSymbol" size={14} />
                          </button>
                        )}
                        <span className="shrink-0">
                          <DropdownMenu
                            label={t("localLibrary.manage", { name: group.name })}
                            icon="settings"
                            items={items}
                            compact
                          />
                        </span>
                      </>
                    )
                  }
                >
                  {empty ? (
                    <div className="-mx-1 mb-2 mt-3 flex min-h-16 flex-col items-center justify-center rounded-md border border-dashed border-border px-2 text-center text-xs text-tertiary">
                      <span>{t("library.emptyHint")}</span>
                      <button
                        type="button"
                        className="text-primary hover:underline"
                        onClick={() => {
                          importTarget.current = id;
                          fileInput.current?.click();
                        }}
                      >
                        {t("library.importSymbol")}
                      </button>
                    </div>
                  ) : (
                    <SymbolGrid
                      sources={sources}
                      labels={labels}
                      pinned={lists.pinned}
                      detail={detail}
                      onDismiss={dismiss}
                      symbols={group.symbols}
                      onInsert={(symbol) => insertSymbol(symbol.id)}
                      onContextMenu={openSymbolMenu}
                      aria-label={group.name}
                    />
                  )}
                </Section>
              );
            })}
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
                  aria-label={t("library.saveSymbol")}
                  title={canSave ? t("library.saveSymbol") : t("library.saveSymbolHint")}
                  onClick={() => saveSelectionAsSymbol()}
                  className="ml-1 flex shrink-0 items-center gap-1 rounded-sm px-1 text-xs text-primary hover:underline disabled:text-disabled disabled:no-underline"
                >
                  <Icon name="saveSymbol" size={14} />
                  <span className="save-symbol-label">{t("library.saveSymbol")}</span>
                </button>
              }
            >
              {mine && mine.symbols.length > 0 ? (
                <SymbolGrid
                  sources={sources}
                  labels={labels}
                  pinned={lists.pinned}
                  detail={detail}
                  onDismiss={dismiss}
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
                    onClick={() => {
                      importTarget.current = null;
                      fileInput.current?.click();
                    }}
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
              category={group.category}
              title={categoryName(t, group)}
              count={group.symbols.length}
              open={!collapsed.includes(group.category)}
              onToggle={() => toggle(group.category)}
            >
              <SymbolGrid
                sources={sources}
                labels={labels}
                pinned={lists.pinned}
                detail={detail}
                onDismiss={dismiss}
                prefix={
                  group.category === "pinned" || group.category === "recent"
                    ? group.name
                    : undefined
                }
                symbols={group.symbols}
                onInsert={(symbol) => insertSymbol(symbol.id)}
                onContextMenu={openSymbolMenu}
              />
            </Section>
          ))}
          {!!structures.length && (
            <Section
              title={t("structure.open")}
              category="structures"
              count={structures.length}
              open={!collapsed.includes("structures")}
              onToggle={() => toggle("structures")}
            >
              <div className="grid grid-cols-2 gap-1">
                {structures.map((k) => (
                  <button
                    type="button"
                    key={k}
                    data-library-choice=""
                    draggable
                    onPointerDown={(event) => pressLibraryItem(event, { role: k })}
                    onDragStart={(event) => writeStructureDrag(event.dataTransfer, k)}
                    title={t("explore.dragStructure")}
                    className="flex flex-col items-center rounded-sm px-1 py-1 text-xs hover:bg-menu-hover"
                    onClick={() => onStructure?.(k)}
                  >
                    <svg
                      width={54}
                      height={30}
                      viewBox="0 0 54 30"
                      aria-hidden="true"
                      fill="none"
                      stroke="currentColor"
                    >
                      {k === "lifeline" ? (
                        <>
                          <path d="M3 2h16v6H3z M35 2h16v6H35z M11 14h32l-4 -3 M43 22H11l4 -3" />
                          <path strokeDasharray="3 2" d="M11 8v20M43 8v20" />
                        </>
                      ) : k === "rack" ? (
                        <path d="M12 2h30v26H12zM12 9h30M12 15h30M12 21h30M15 6h3M15 12h3M15 18h3M15 24h3" />
                      ) : (
                        <path
                          d={
                            k === "entity"
                              ? "M2 2h18v19H2z M34 8h18v19H34z M2 8h18M34 14h18M20 12h7v6h7"
                              : "M10 2h34v26H10zM10 10h34M10 19h34M14 14h16M14 23h22"
                          }
                        />
                      )}
                    </svg>
                    {t("structure." + k)}
                  </button>
                ))}
              </div>
            </Section>
          )}
          {!!art.length && (
            <Section
              category="artwork"
              title={t("explore.artwork")}
              count={art.length}
              open={!collapsed.includes("artwork")}
              onToggle={() => toggle("artwork")}
            >
              <div className="grid grid-cols-4 gap-1">
                {art.map(({ source, item }) => (
                  <ArtworkTile key={source + item.id} source={source} item={item} />
                ))}
              </div>
            </Section>
          )}
          {catalogState === "ready" && limited && !groups.length && (
            <div className="px-1 py-5 text-center text-xs text-muted-foreground" role="status">
              <p>
                {t(
                  searching
                    ? "library.noSymbolResults"
                    : scope === "used"
                      ? "studio.emptyUsed"
                      : scope === "latest"
                        ? "studio.emptyRecent"
                        : "studio.emptyPinned",
                )}
              </p>
              <button
                type="button"
                className="mt-2 rounded-md p-1 text-primary hover:bg-accent"
                onClick={() => {
                  chooseScope("allSymbols");
                  searchField.current?.focus();
                }}
              >
                {t("studio.allResults")}
              </button>
            </div>
          )}
          {catalogState === "ready" &&
            searching &&
            !limited &&
            !art.length &&
            !structures.length &&
            !chartKinds.length &&
            groups.length === 0 && (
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
        {editingSymbol && (
          <EditSymbolDialog
            item={editingSymbol}
            siblings={
              symbols.find((g) => g.category === "pack/" + editingSymbol.id.split("/")[0])
                ?.symbols ?? []
            }
            close={() => setEditingSymbol(undefined)}
            refresh={refresh}
          />
        )}
        {replacement && (
          <ConfirmDialog
            title={t("localLibrary.matching")}
            message={t("localLibrary.matchPrompt", { name: symbolName(t, replacement.symbol) })}
            confirmLabel={t("common.confirm")}
            onClose={() => setReplacement(undefined)}
            onConfirm={() => {
              if (source !== replacement.source) throw new Error(t("localLibrary.stale"));
              arrange({
                kind: "replace_matching",
                source,
                ...splitSymbolId(replacement.symbol.id),
              });
            }}
          />
        )}
        {emptyToDelete && (
          <ConfirmDialog
            title={t("localLibrary.remove")}
            message={t("localLibrary.confirm", { name: emptyToDelete.name })}
            confirmLabel={t("common.delete")}
            onClose={() => confirmDelete(null)}
            onConfirm={async () => {
              await libraryEdit({ kind: "remove_empty", id: emptyToDelete.id });
              alwaysOpenLibraries.remove("pack/" + emptyToDelete.id);
              libraryOrder.remove("pack/" + emptyToDelete.id);
              await refresh?.();
            }}
          />
        )}
        {doomed && (
          <ConfirmDialog
            title={t("library.removeSymbolTitle")}
            message={t(
              doomed.id.startsWith("userlib_")
                ? "localLibrary.removeConfirm"
                : "library.removeSymbolConfirm",
              { name: symbolName(t, doomed) },
            )}
            confirmLabel={t("common.delete")}
            onClose={() => setDoomed(null)}
            onConfirm={() => removeLibrarySymbol(doomed.id)}
          />
        )}
      </div>
      {pane === "scratch" && <ScratchPane onPut={onScratchPut} />}
    </aside>
  );
}
