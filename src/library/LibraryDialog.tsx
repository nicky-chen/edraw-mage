import { useState } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/Modal";
import { cn } from "@/lib/utils";

import { BASIC_SHAPES, FLOWCHART_SHAPES, SymbolGlyph } from "./symbolGlyphs";

/** 对话框里的符号库分类。前两类有占位符号，其余只有条目（符号库在后续阶段接入）。 */
const CATEGORIES = ["basicShapes", "flowchart", "mindmap", "org", "network", "software"] as const;
type Category = (typeof CATEGORIES)[number];

const PREVIEWS: Record<Category, readonly string[]> = {
  basicShapes: BASIC_SHAPES.slice(0, 6),
  flowchart: FLOWCHART_SHAPES.slice(0, 6),
  mindmap: [],
  org: [],
  network: [],
  software: [],
};

/** 符号库目录对话框：左侧分类，右侧该分类下的库，可加入「我的库」。 */
export function LibraryDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [category, setCategory] = useState<Category>("basicShapes");
  const [added, setAdded] = useState<Set<string>>(() => new Set(["basicShapes"]));
  const [query, setQuery] = useState("");
  if (!open) return null;

  const name = (id: string) => t(`library.${id}`);
  const visible = [category].filter((id) =>
    name(id).toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <Modal title={t("library.dialogTitle")} onClose={onClose} className="h-dialog-h w-dialog-w">
      <div className="flex min-h-0 flex-1">
        <nav
          className="w-40 shrink-0 border-r border-border py-2"
          aria-label={t("library.dialogTitle")}
        >
          {CATEGORIES.map((id) => (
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
              const isAdded = added.has(id);
              return (
                <div key={id} className="flex flex-col rounded-lg border border-border p-3">
                  <div className="flex h-16 items-center justify-center gap-1 rounded-md bg-secondary">
                    {PREVIEWS[id].length === 0 ? (
                      <Icon name="shapes" size={28} className="text-disabled" />
                    ) : (
                      PREVIEWS[id].map((kind) => (
                        <SymbolGlyph
                          key={kind}
                          kind={kind as Parameters<typeof SymbolGlyph>[0]["kind"]}
                        />
                      ))
                    )}
                  </div>
                  <div className="mt-2 flex items-center justify-between">
                    <span className="text-xs font-medium text-foreground">{name(id)}</span>
                    <Button
                      size="sm"
                      variant={isAdded ? "secondary" : "default"}
                      onClick={() =>
                        setAdded((prev) => {
                          const next = new Set(prev);
                          if (isAdded) next.delete(id);
                          else next.add(id);
                          return next;
                        })
                      }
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
