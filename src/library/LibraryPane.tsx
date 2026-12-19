import { useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "@/components/icons/Icon";
import { Button } from "@/components/ui/button";
import { BASIC_SHAPES, FLOWCHART_SHAPES, SymbolGlyph, type SymbolKind } from "./symbolGlyphs";

type SectionId = "myLib" | "basicShapes" | "flowchart";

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
  kinds,
  onInsert,
}: {
  kinds: readonly SymbolKind[];
  onInsert: (kind: SymbolKind) => void;
}) {
  return (
    <div className="grid grid-cols-4 gap-0.5 px-0.5 pb-2">
      {kinds.map((kind) => (
        <button
          key={kind}
          type="button"
          aria-label={kind}
          title={kind}
          onClick={() => onInsert(kind)}
          className="flex h-8 items-center justify-center rounded-sm hover:bg-accent"
        >
          <SymbolGlyph kind={kind} />
        </button>
      ))}
    </div>
  );
}

/**
 * 符号库面板：搜索、标题行、带边框的分区卡片（我的库 / 基本形状 / 流程图）、底部「更多符号」。
 * 静态外壳阶段只展示占位符号，拖入画布的接线在画布交互阶段。
 */
export function LibraryPane({
  onOpenDialog,
  onInsertSymbol,
}: {
  onOpenDialog: () => void;
  /** 点击符号：插入对应图形到页面中心（拖入画布的接线后续接）。 */
  onInsertSymbol: (kind: SymbolKind) => void;
}) {
  const { t } = useTranslation();
  const [sections, setSections] = useState<Record<SectionId, boolean>>({
    myLib: true,
    basicShapes: true,
    flowchart: true,
  });
  const allOpen = Object.values(sections).every(Boolean);
  const toggle = (id: SectionId) => setSections((s) => ({ ...s, [id]: !s[id] }));
  const toggleAll = () => {
    const next = !allOpen;
    setSections({ myLib: next, basicShapes: next, flowchart: next });
  };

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
            placeholder={t("library.search")}
            aria-label={t("library.search")}
            className="min-w-0 flex-1 bg-transparent text-xs text-foreground outline-none placeholder:text-tertiary"
          />
        </label>
        <div className="mt-3 flex h-6 items-center justify-between">
          <h2 className="text-sm font-medium text-foreground">{t("library.title")}</h2>
          <button
            type="button"
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-primary hover:underline"
          >
            <Icon name="import" size={14} />
            {t("library.importSymbol")}
          </button>
        </div>
      </div>

      <div className="ml-3 mr-0.5 mt-2 flex min-h-0 flex-1 flex-col overflow-y-auto rounded-md border border-border pl-4 pr-3">
        <div className="flex h-8 items-center justify-between">
          <button
            type="button"
            aria-expanded={allOpen}
            onClick={toggleAll}
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-foreground hover:bg-secondary"
          >
            <Icon name="caretUp" size={10} className="text-tertiary" />
            {allOpen ? t("library.collapseAll") : t("library.expandAll")}
          </button>
          <button
            type="button"
            className="flex items-center gap-1 rounded-sm px-1 text-xs text-muted-foreground hover:bg-secondary"
          >
            <Icon name="manage" size={14} />
            {t("library.manage")}
          </button>
        </div>

        <Section title={t("library.myLib")} open={sections.myLib} onToggle={() => toggle("myLib")}>
          <div className="flex h-24 flex-col items-center justify-center border-y border-border text-xs text-muted-foreground">
            <span>{t("library.emptyHint")}</span>
            <button type="button" className="mt-1 text-primary hover:underline">
              {t("library.importSymbol")}
            </button>
          </div>
        </Section>
        <Section
          title={t("library.basicShapes")}
          open={sections.basicShapes}
          onToggle={() => toggle("basicShapes")}
        >
          <SymbolGrid kinds={BASIC_SHAPES} onInsert={onInsertSymbol} />
        </Section>
        <Section
          title={t("library.flowchart")}
          open={sections.flowchart}
          onToggle={() => toggle("flowchart")}
        >
          <SymbolGrid kinds={FLOWCHART_SHAPES} onInsert={onInsertSymbol} />
        </Section>
      </div>

      <div className="py-3 pl-7 pr-3.5">
        <Button className="w-full" onClick={onOpenDialog}>
          {t("library.more")}
        </Button>
      </div>
    </aside>
  );
}
