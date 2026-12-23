import { useState } from "react";
import { clearMaterialSearch, materialKeys } from "./materialKeys";
import { draggableMaterial } from "./materialDrag";
import { useTranslation } from "react-i18next";

import documentColors from "@/lib/documentColors.json";
import { textStylePatch, useEditorActions } from "@/lib/editorActions";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import { cn } from "@/lib/utils";

// 文字是文档内容：颜色取文档色板（`documentColors.palette`），不走界面令牌
/** 正文色。 */
const INK = documentColors.palette[1];
/** 次级文字色。 */
const MUTED = documentColors.palette[2];
/** 弱文字色。 */
const FAINT = documentColors.palette[3];
/** 品牌蓝。 */
const BRAND = documentColors.palette[8];

type PresetId = "title" | "subtitle" | "minor" | "body" | "emphasis" | "quote" | "note";

interface TextPreset {
  id: PresetId;
  /** 插入的文本框尺寸（pt）：字号大的框也大一些，放得下一两行。 */
  box: { width: number; height: number };
  /** 插入时带上的文字样式（没列的字段用默认值）。 */
  style: TextStylePatch;
  /** 预览的字号档（Tailwind 刻度）与粗细、对齐；颜色另走行内样式。 */
  preview: string;
}

/** 预置的文字样式：从大到小、从重到轻。名称走词条 `rail.styles.<id>`，预览就按各自的样式写这个名字。 */
const PRESETS: readonly TextPreset[] = [
  {
    id: "title",
    box: { width: 360, height: 64 },
    style: textStylePatch({
      font_size: 28,
      bold: true,
      color: INK,
      align: "center",
      line_height: 1.2,
    }),
    preview: "text-2xl font-bold text-center",
  },
  {
    id: "subtitle",
    box: { width: 300, height: 48 },
    style: textStylePatch({
      font_size: 20,
      bold: true,
      color: INK,
      align: "center",
      line_height: 1.2,
    }),
    preview: "text-xl font-bold text-center",
  },
  {
    id: "minor",
    box: { width: 260, height: 36 },
    style: textStylePatch({
      font_size: 15,
      bold: true,
      color: MUTED,
      align: "left",
      line_height: 1.3,
    }),
    preview: "text-base font-bold",
  },
  {
    id: "body",
    box: { width: 240, height: 100 },
    style: textStylePatch({ font_size: 12, color: INK, align: "left", line_height: 1.5 }),
    preview: "text-sm",
  },
  {
    id: "emphasis",
    box: { width: 240, height: 60 },
    style: textStylePatch({
      font_size: 14,
      bold: true,
      color: BRAND,
      align: "left",
      line_height: 1.4,
    }),
    preview: "text-sm font-bold",
  },
  {
    id: "quote",
    box: { width: 260, height: 72 },
    style: textStylePatch({
      font_size: 11,
      italic: true,
      color: MUTED,
      align: "left",
      line_height: 1.5,
    }),
    preview: "text-xs italic",
  },
  {
    id: "note",
    box: { width: 240, height: 36 },
    style: textStylePatch({ font_size: 10, color: FAINT, align: "center" }),
    preview: "text-xs text-center",
  },
];

/**
 * 左栏「文字」分栏：一块预置的文字样式面板。每一条按它自己的样式预览；点一下在「页面 ∩ 可视区」
 * 正中插入一个带这份样式的文本框并直接进入输入（样式与插入是同一步撤销）。几何与排版都在引擎。
 */
export function TextPane() {
  const { t } = useTranslation();
  const { insertStyledText } = useEditorActions();
  const [query, setQuery] = useState("");
  const search = t("rail.searchMaterial", { name: t("rail.text") });
  const visible = PRESETS.filter((preset) =>
    t(`rail.styles.${preset.id}`).toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()),
  );
  return (
    <aside
      aria-label={t("rail.text")}
      className="flex w-library shrink-0 flex-col bg-background"
      data-pane="text"
      onKeyDown={materialKeys}
    >
      <h2 className="mt-4 pl-7 pr-3.5 text-sm font-medium text-foreground">{t("rail.text")}</h2>
      <p className="mt-1 pl-7 pr-3.5 text-xs text-muted-foreground">{t("rail.textHint")}</p>
      <input
        type="search"
        aria-label={search}
        placeholder={search}
        value={query}
        onChange={(e) => setQuery(e.currentTarget.value)}
        onKeyDown={(e) => clearMaterialSearch(e, query ? () => setQuery("") : undefined)}
        className="mx-3 mt-3 h-8 shrink-0 rounded-md bg-secondary px-2 text-xs outline-none focus:ring-1 focus:ring-primary"
      />
      <div className="ml-3 mr-0.5 mt-3 flex min-h-0 flex-col overflow-y-auto rounded-md border border-border pl-4 pr-3">
        {!visible.length && (
          <p role="status" className="p-2 text-center text-xs text-tertiary">
            {t("rail.empty")}
          </p>
        )}
        {visible.map((preset) => (
          <button
            key={preset.id}
            type="button"
            data-text-preset={preset.id}
            {...draggableMaterial((at) => insertStyledText(preset.style, preset.box, at))}
            onClick={() => insertStyledText(preset.style, preset.box)}
            className="flex min-h-10 items-center border-b border-border py-1.5 text-left text-foreground last:border-b-0 hover:bg-accent"
          >
            <span
              className={cn("w-full leading-snug", preset.preview)}
              style={{ color: preset.style.color ?? undefined }}
            >
              {t(`rail.styles.${preset.id}`)}
            </span>
          </button>
        ))}
      </div>
    </aside>
  );
}
