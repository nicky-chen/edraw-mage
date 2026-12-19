import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { SymbolThumb } from "@/components/SymbolThumb";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { useEditorActions } from "@/lib/editorActions";
import type { SymbolCategory } from "@/lib/types/bindings/SymbolCategory";
import { cn } from "@/lib/utils";

/** 后续版本再接入的符号库分类：现在只有入口，没有符号。标识对应词条 `library.<id>`。 */
const ROADMAP_CATEGORIES = ["mindmap", "org", "network", "software"] as const;
type RoadmapCategory = (typeof ROADMAP_CATEGORIES)[number];
const ROADMAP_KEYS: Record<RoadmapCategory, string> = {
  mindmap: "library.mindmap",
  org: "library.org",
  network: "library.network",
  software: "library.software",
};

/** 分类卡片上预览几个符号。 */
const PREVIEW_COUNT = 6;

/**
 * 符号库目录对话框：左侧分类，右侧该分类的卡片（符号预览 + 加入符号库 / 移出）。
 * 「加入」的分类出现在左侧的符号库面板里；选择记在本地，下次打开还在。
 */
export function LibraryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const { symbols, libraryCategories, setLibraryCategories } = useEditorActions();
  const [category, setCategory] = useState<SymbolCategory | RoadmapCategory>("basic");
  const [query, setQuery] = useState("");
  if (!open) return null;

  const isRoadmap = (id: SymbolCategory | RoadmapCategory): id is RoadmapCategory =>
    (ROADMAP_CATEGORIES as readonly string[]).includes(id);
  const name = (id: SymbolCategory | RoadmapCategory) =>
    isRoadmap(id) ? t(ROADMAP_KEYS[id]) : t(`library.cat.${id}`);
  const ids: Array<SymbolCategory | RoadmapCategory> = [
    ...symbols.map((group) => group.category),
    ...ROADMAP_CATEGORIES,
  ];
  const needle = query.trim().toLowerCase();
  const visible = ids.filter((id) => !needle || name(id).toLowerCase().includes(needle));
  const toggle = (id: SymbolCategory) =>
    setLibraryCategories(
      libraryCategories.includes(id)
        ? libraryCategories.filter((item) => item !== id)
        : [...libraryCategories, id],
    );

  return (
    <Modal title={t("library.dialogTitle")} onClose={onClose} className="h-dialog-h w-dialog-w">
      <div className="flex min-h-0 flex-1">
        <nav
          className="w-40 shrink-0 border-r border-border py-2"
          aria-label={t("library.dialogTitle")}
        >
          {ids.map((id) => (
            <button
              key={id}
              type="button"
              aria-current={id === category ? "true" : undefined}
              onClick={() => setCategory(id)}
              className={cn(
                "flex h-8 w-full items-center px-4 text-left text-xs",
                id === category ? "bg-accent text-primary" : "text-foreground hover:bg-secondary",
              )}
            >
              {name(id)}
            </button>
          ))}
        </nav>
        <div className="flex min-w-0 flex-1 flex-col p-4">
          <label className="flex h-8 items-center gap-1.5 rounded-sm border border-border px-2 text-tertiary focus-within:border-primary">
            <Icon name="search" size={14} />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder={t("library.dialogSearch")}
              aria-label={t("library.dialogSearch")}
              className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
            />
          </label>
          <div className="mt-3 grid grid-cols-2 gap-3 overflow-y-auto">
            {visible.map((id) => {
              // 内置分类能加入符号库；后续版本的分类只有入口
              const builtIn: SymbolCategory | null = isRoadmap(id) ? null : id;
              const isAdded = builtIn !== null && libraryCategories.includes(builtIn);
              const preview =
                symbols
                  .find((group) => group.category === builtIn)
                  ?.symbols.slice(0, PREVIEW_COUNT) ?? [];
              return (
                <div key={id} className="flex flex-col rounded-lg border border-border p-3">
                  <div className="flex h-16 items-center justify-center gap-1 rounded-md bg-secondary">
                    {preview.length === 0 ? (
                      <Icon name="shapes" size={28} className="text-disabled" />
                    ) : (
                      preview.map((symbol) => <SymbolThumb key={symbol.id} symbol={symbol} />)
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">{name(id)}</span>
                    <Button
                      size="sm"
                      variant={isAdded ? "secondary" : "default"}
                      disabled={builtIn === null}
                      title={builtIn === null ? t("library.comingSoon") : undefined}
                      onClick={() => builtIn && toggle(builtIn)}
                    >
                      {isAdded ? t("library.added") : t("library.addLibrary")}
                    </Button>
                  </div>
                </div>
              );
            })}
            {visible.length === 0 && (
              <p className="col-span-2 py-8 text-center text-xs text-muted-foreground">
                {t("library.noResults")}
              </p>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
