import { LANGUAGES } from "@/i18n";
import { symbolLists, saveSymbolPins, searchSymbols } from "@/lib/symbolDiscovery";
import { workspaceLibrary } from "@/lib/templateWorkspace";
import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import { categoryName, industryGroup, isMyLibrary, isNamedLibrary } from "@/lib/symbolNames";
import type { SymbolGroup } from "@/lib/types/bindings/SymbolGroup";
import type { SymbolSummary } from "@/lib/types/bindings/SymbolSummary";

import { SymbolPreviewGrid } from "./SymbolGrid";

/** 左侧树里的一个库：一个内置分类，或一个已装载的符号包。 */
interface Library {
  id: string;
  name: string;
  symbols: SymbolSummary[];
}

/** 左侧树的一组：内置的、导入的、「我的库」。 */
interface LibraryGroup {
  id: string;
  name: string;
  libraries: Library[];
}

/**
 * 「添加符号库」对话框：左边是带复选框的两级树（内置分类一组、已装载的符号包一组、有符号时的「我的库」一组），
 * 右边是所选库的全部符号预览。勾选先记在对话框里，点「确定」才改符号库面板显示哪些分类；「取消」丢弃。
 * 点左列的某一行（不碰复选框）只是换成预览那个库。
 */
function LibraryDialogBody({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const { scene, symbols: catalog, libraryCategories, setLibraryCategories } = useEditorActions();
  const workspace = scene?.doc?.workspace;
  const symbols = useMemo(() => workspaceLibrary(catalog, workspace, t), [catalog, workspace, t]);
  const [pins, setPins] = useState(() => symbolLists().pinned);
  const searchId = useId();
  const [checked, setChecked] = useState<readonly string[]>(libraryCategories);
  const [query, setQuery] = useState("");
  /** 收起了的组（组标识）。 */
  const [folded, setFolded] = useState<readonly string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);

  const groups = useMemo<LibraryGroup[]>(() => {
    const pack = (group: SymbolGroup) => group.category.startsWith("pack/");
    const mine = symbols.filter(
      (group) => isNamedLibrary(group) || (isMyLibrary(group) && group.symbols.length > 0),
    );
    return [
      {
        id: "builtin",
        name: t("library.dialogBuiltin"),
        libraries: symbols.filter((group) => !pack(group)),
      },
      ...(["electrical", "pid", "other", "business", "connectivity", "wireframe", "signage"] as const).map((id) => ({
        id,
        name: t(`library.industry.${id}`),
        libraries: symbols.filter((group) => industryGroup(group.category) === id),
      })),
      {
        id: "packs",
        name: t("library.dialogPacks"),
        libraries: symbols.filter(
          (group) => pack(group) && !industryGroup(group.category) && !isMyLibrary(group) && !isNamedLibrary(group),
        ),
      },
      { id: "mine", name: t("library.myLib"), libraries: mine },
    ]
      .map((group) => ({
        ...group,
        libraries: group.libraries.map((library) => ({
          id: library.category,
          name: categoryName(t, library),
          symbols: library.symbols,
        })),
      }))
      .filter((group) => group.libraries.length > 0);
  }, [symbols, t]);

  const needle = query.trim().toLowerCase();
  const hits = useMemo(() => {
    if (!needle) return new Map<string, SymbolSummary[]>();
    // 每个库单独过滤，工作区推荐的图形在原库中仍然能被搜到。
    return new Map(
      symbols.map((group) => [
        group.category,
        searchSymbols(
          [group],
          needle,
          (s) => (s.name ? [s.name] : LANGUAGES.map((lng) => i18n.t("shape." + s.id, { lng }))),
          [],
          (key) => LANGUAGES.map((lng) => i18n.t(key, { lng })),
        )[0]?.symbols ?? [],
      ]),
    );
  }, [symbols, needle, i18n]);
  const visible = groups
    .map((group) => ({
      ...group,
      libraries: group.libraries.filter(
        (library) => library.name.toLowerCase().includes(needle) || hits.get(library.id)?.length,
      ),
    }))
    .filter((group) => group.libraries.length > 0);
  const libraries = visible.flatMap((group) => group.libraries);
  // 预览的库：点过的那个；它被搜索滤掉了就退回看得见的第一个
  const previewed =
    libraries.find((library) => library.id === selected) ??
    libraries.find((library) => library.name.toLowerCase().includes(needle)) ??
    libraries[0] ??
    null;
  const matchingSymbols =
    previewed && !previewed.name.toLowerCase().includes(needle)
      ? hits.get(previewed.id)
      : undefined;

  /** 勾 / 取消勾：给一个库就是它自己；给一组的几个库（组头的复选框）是全勾着才取消整组，
   *  否则（一个没勾、或只勾了一部分）一律整组勾上。 */
  const toggle = (ids: readonly string[]) =>
    setChecked((current) =>
      ids.every((id) => current.includes(id))
        ? current.filter((id) => !ids.includes(id))
        : [...new Set([...current, ...ids])],
    );
  const fold = (id: string) =>
    setFolded((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  const confirm = () => {
    saveSymbolPins(pins);
    setLibraryCategories([...checked]);
    onClose();
  };

  return (
    <Modal title={t("library.dialogTitle")} onClose={onClose} className="h-dialog-h w-dialog-w">
      <p className="shrink-0 border-b border-border px-4 py-2 text-xs text-muted-foreground">
        {t("library.dialogHint")}
      </p>
      <div className="flex min-h-0 flex-1">
        <div className="flex w-40 shrink-0 flex-col border-r border-border">
          <div className="px-2 pt-3">
            <label
              htmlFor={searchId}
              className="flex h-8 items-center gap-1.5 rounded-sm border border-border px-2 text-tertiary focus-within:border-primary"
            >
              <Icon name="search" size={14} />
              <input
                id={searchId}
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder={t("explore.searchCatalog")}
                aria-label={t("library.dialogSearch")}
                className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
              />
            </label>
          </div>
          <nav aria-label={t("library.dialogTree")} className="min-h-0 flex-1 overflow-y-auto py-2">
            {visible.map((group) => {
              const ids = group.libraries.map((library) => library.id);
              const picked = ids.filter((id) => checked.includes(id)).length;
              const open = !folded.includes(group.id);
              // 组里只有一个库、名字又跟组名一样（「我的库」）：不套组头，直接一行
              const single = group.libraries.length === 1 && group.libraries[0].name === group.name;
              if (single) {
                const library = group.libraries[0];
                return (
                  <ul key={group.id} className="mb-1">
                    <li className="flex h-7 items-center gap-1.5 pl-1 pr-2">
                      <input
                        type="checkbox"
                        checked={checked.includes(library.id)}
                        onChange={() => toggle([library.id])}
                        aria-label={library.name}
                        className="h-3 w-3 shrink-0 accent-primary"
                      />
                      <button
                        type="button"
                        aria-current={previewed?.id === library.id ? "true" : undefined}
                        onClick={() => setSelected(library.id)}
                        className={
                          previewed?.id === library.id
                            ? "min-w-0 flex-1 truncate rounded-sm bg-accent px-1 text-left text-xs font-medium text-primary"
                            : "min-w-0 flex-1 truncate rounded-sm px-1 text-left text-xs font-medium text-foreground hover:bg-secondary"
                        }
                      >
                        {library.name}
                      </button>
                    </li>
                  </ul>
                );
              }
              return (
                <ul key={group.id} className="mb-1">
                  <li className="flex h-7 items-center gap-1.5 pl-1 pr-2">
                    <input
                      type="checkbox"
                      checked={picked === ids.length && ids.length > 0}
                      ref={(node) => {
                        // 半选：组里只勾了一部分
                        if (node) node.indeterminate = picked > 0 && picked < ids.length;
                      }}
                      onChange={() => toggle(ids)}
                      aria-label={group.name}
                      className="h-3 w-3 shrink-0 accent-primary"
                    />
                    <button
                      type="button"
                      aria-expanded={open}
                      onClick={() => fold(group.id)}
                      className="flex min-w-0 flex-1 items-center gap-1 rounded-sm text-xs font-medium text-foreground hover:bg-secondary"
                    >
                      <Icon
                        name={open ? "caretDown" : "chevronRight"}
                        size={10}
                        className="text-tertiary"
                      />
                      <span className="truncate">{group.name}</span>
                    </button>
                  </li>
                  {open &&
                    group.libraries.map((library) => (
                      <li key={library.id} className="flex h-7 items-center gap-1.5 pl-5 pr-2">
                        <input
                          type="checkbox"
                          checked={checked.includes(library.id)}
                          onChange={() => toggle([library.id])}
                          aria-label={library.name}
                          className="h-3 w-3 shrink-0 accent-primary"
                        />
                        <button
                          type="button"
                          aria-current={previewed?.id === library.id ? "true" : undefined}
                          onClick={() => setSelected(library.id)}
                          className={
                            previewed?.id === library.id
                              ? "min-w-0 flex-1 truncate rounded-sm bg-accent px-1 text-left text-xs text-primary"
                              : "min-w-0 flex-1 truncate rounded-sm px-1 text-left text-xs text-foreground hover:bg-secondary"
                          }
                        >
                          {library.name}
                        </button>
                      </li>
                    ))}
                </ul>
              );
            })}
            {libraries.length === 0 && (
              <p className="px-3 py-6 text-center text-xs text-muted-foreground">
                {t("library.noResults")}
              </p>
            )}
          </nav>
        </div>
        <div className="min-w-0 flex-1 overflow-y-auto p-4">
          {previewed ? (
            <section aria-label={previewed.name} className="rounded-lg border border-border p-3">
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-medium text-foreground">{previewed.name}</h3>
                <span className="text-xs text-muted-foreground">
                  {matchingSymbols
                    ? `${matchingSymbols.length} / ${previewed.symbols.length}`
                    : previewed.symbols.length}
                </span>
              </div>
              <p className="mb-2 text-xs text-muted-foreground">
                {previewed.id === "workspace"
                  ? t("explore.recommend", { name: previewed.name }) + " "
                  : ""}
                {matchingSymbols && (
                  <span className="block text-foreground">{t("explore.wholeLibrary")}</span>
                )}
                {t("explore.pinHint")}
              </p>
              <SymbolPreviewGrid
                symbols={matchingSymbols ?? previewed.symbols}
                pinned={pins}
                toggle={(id) =>
                  setPins((ids) => (ids.includes(id) ? ids.filter((k) => k !== id) : [id, ...ids]))
                }
              />
            </section>
          ) : (
            <p className="py-8 text-center text-xs text-muted-foreground">
              {t("library.noResults")}
            </p>
          )}
        </div>
      </div>
      <div className="flex h-12 shrink-0 items-center justify-end gap-2 border-t border-border px-4">
        <Button variant="secondary" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button onClick={confirm}>{t("common.confirm")}</Button>
      </div>
    </Modal>
  );
}

/** 「添加符号库」对话框：每次打开都是一份新的勾选（上一次取消的不会留下来）。 */
export function LibraryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return open ? <LibraryDialogBody onClose={onClose} /> : null;
}
