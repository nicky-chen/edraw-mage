import { useState, useLayoutEffect, useRef } from "react";
import { clearMaterialSearch, materialKeys } from "./materialKeys";
import { draggableMaterial } from "./materialDrag";
import { useTranslation } from "react-i18next";

import documentColors from "@/lib/documentColors.json";
import { textStylePatch, useEditorActions } from "@/lib/editorActions";
import type { TextStylePatch } from "@/lib/types/bindings/TextStylePatch";
import type { Point } from "@/lib/types/bindings/Point";
import type { SmartRule } from "@/lib/types/bindings/SmartRule";
import type { ShapeKind } from "@/lib/types/bindings/ShapeKind";
import {
  Search,
  Circle,
  Diamond,
  Triangle,
  ArrowRight,
  RectangleHorizontal,
  Hexagon,
  Columns3,
  LayoutGrid,
  CircleDashed,
  Rows3,
} from "lucide-react";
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

export type TextShelfState = { query?: string; design?: boolean; count?: number; scroll?: number };
const layouts = [
  ["circle", "linear", Circle],
  ["diamond", "linear", Diamond],
  ["triangle", "linear", Triangle],
  ["arrow_right", "linear", ArrowRight],
  ["rounded_rectangle", "linear", RectangleHorizontal],
  ["hexagon", "linear", Hexagon],
  ["circle", "arc", CircleDashed],
  ["square", "grid", LayoutGrid],
  ["rectangle", "snake", Rows3],
  ["rounded_rectangle", "grid", Columns3],
] as const;
export function TextPane({
  memory,
  insertLayout,
}: {
  memory?: Map<string, TextShelfState>;
  insertLayout?: (shape: ShapeKind, rule: SmartRule, at?: Point) => void;
}) {
  const { t } = useTranslation();
  const { insertStyledText, openVectorText, openSmartShape } = useEditorActions();
  const previous = memory?.get("text");
  const [query, setQuery] = useState(previous?.query ?? "");
  const [design, setDesign] = useState(previous?.design ?? false);
  const [count, setCount] = useState(previous?.count ?? 3);
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (memory && body.current) body.current.scrollTop = memory.get("text")?.scroll ?? 0;
  }, [memory]);
  useLayoutEffect(() => {
    memory?.set("text", { query, design, count, scroll: body.current?.scrollTop });
  }, [memory, query, design, count]);
  const search = t("rail.searchMaterial", { name: t("rail.text") });
  const needle = query.trim().toLocaleLowerCase();
  const matches = (s: string) => s.toLocaleLowerCase().includes(needle);
  const preset = (id: PresetId) => {
    const item = PRESETS.find((p) => p.id === id)!;
    return (
      <button
        key={id}
        type="button"
        title={t("rail.textHint")}
        data-text-preset={id}
        {...draggableMaterial((at) => insertStyledText(item.style, item.box, at))}
        onClick={() => insertStyledText(item.style, item.box)}
        className="flex min-h-10 w-full items-center rounded-md bg-secondary/60 px-2 py-1.5 text-left hover:bg-accent"
      >
        <span
          className={cn("w-full break-words leading-snug", item.preview)}
          style={{ color: item.style.color ?? undefined }}
        >
          {t(`rail.styles.${id}`)}
        </span>
      </button>
    );
  };
  const visible = PRESETS.filter((p) => matches(t(`rail.styles.${p.id}`)));
  const choices = layouts.filter(
    ([shape, layout]) => matches(t(`shape.${shape}`)) || matches(t(`smart.${layout}`)),
  );
  const mode =
    "min-w-0 flex-1 rounded-sm px-1 py-1.5 hover:bg-secondary aria-pressed:bg-accent aria-pressed:text-primary";
  return (
    <aside
      aria-label={t("rail.text")}
      className="flex w-library shrink-0 flex-col gap-2 bg-background px-4 pt-4 text-xs text-foreground"
      data-pane="text"
      onKeyDown={materialKeys}
    >
      <label className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-panel-line px-2 hover:border-tertiary focus-within:border-primary">
        <Search size={15} strokeWidth={2.5} className="shrink-0 text-tertiary" />
        <input
          type="search"
          aria-label={search}
          placeholder={search}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            body.current?.scrollTo?.(0, 0);
          }}
          onKeyDown={(e) => clearMaterialSearch(e, query ? () => setQuery("") : undefined)}
          className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-tertiary"
        />
      </label>
      <div
        ref={body}
        onScroll={(e) => {
          memory?.set("text", { query, design, count, scroll: e.currentTarget.scrollTop });
        }}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-3"
      >
        {needle ? (
          visible.map((p) => preset(p.id))
        ) : (
          <>
            {preset("title")}
            {preset("subtitle")}
            {preset("body")}
            <div className="flex gap-1 border-b border-border py-1">
              <button className={mode} aria-pressed={!design} onClick={() => setDesign(false)}>
                {t("shelf.layout")}
              </button>
              <button className={mode} aria-pressed={design} onClick={() => setDesign(true)}>
                {t("shelf.design")}
              </button>
            </div>
          </>
        )}
        {((design && !needle) || (needle && matches(t("ribbon.vectorText")))) && (
          <>
            <button
              data-material-action=""
              className="w-full rounded-md border border-border py-2 font-bold text-primary hover:bg-accent"
              onClick={openVectorText}
            >
              {t("ribbon.vectorText")}
            </button>
            {!needle && (
              <>
                {preset("minor")}
                {preset("emphasis")}
                {preset("quote")}
                {preset("note")}
              </>
            )}
          </>
        )}
        {insertLayout && (!design || needle) && choices.length > 0 && (
          <>
            <div className="grid grid-cols-3 gap-1">
              {[2, 3, 4, 5, 6].map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={n === 6 ? count >= 6 : count === n}
                  className={mode}
                  onClick={() => setCount(n)}
                >
                  {n === 6 ? t("shelf.many") : t("shelf.count", { count: n })}
                </button>
              ))}
              <button type="button" className={mode} onClick={openSmartShape}>
                {t("shelf.smart")}
              </button>
            </div>
            {count >= 6 && (
              <select
                aria-label={t("smart.count")}
                value={count}
                onChange={(e) => setCount(Number(e.target.value))}
                className="w-full rounded-sm border bg-background px-2 py-1"
              >
                {Array.from({ length: 59 }, (_, i) => (
                  <option key={i} value={i + 6}>
                    {t("shelf.count", { count: i + 6 })}
                  </option>
                ))}
              </select>
            )}
            <div className="grid grid-cols-2 gap-2">
              {choices.map(([shape, layout, Glyph]) => {
                const label =
                  t(`shape.${shape}`) +
                  " · " +
                  t(`smart.${layout}`) +
                  " · " +
                  t("shelf.count", { count });
                const insert = (at?: Point) =>
                  insertLayout(
                    shape,
                    {
                      layout,
                      count,
                      columns: count <= 4 ? 2 : 3,
                      gap_x: 16,
                      gap_y: 16,
                      vertical: false,
                      reverse: false,
                      angle: -90,
                      sweep: 360,
                      diameter: 320,
                      odd: documentColors.smartShape.odd,
                      even: documentColors.smartShape.even,
                    },
                    at,
                  );
                return (
                  <button
                    key={shape + layout}
                    type="button"
                    aria-label={label}
                    title={label}
                    data-layout={shape + "-" + layout}
                    className="flex h-14 min-w-0 items-center justify-center rounded-md border border-border p-1 text-primary hover:bg-accent"
                    {...draggableMaterial(insert)}
                    onClick={() => insert()}
                  >
                    {Array.from(
                      { length: layout === "linear" ? Math.min(count, 6) : 1 },
                      (_, i) => (
                        <Glyph
                          key={i}
                          size={layout === "linear" ? 18 : 26}
                          className="min-w-0 fill-accent"
                        />
                      ),
                    )}
                  </button>
                );
              })}
            </div>
            <p className="text-muted-foreground">{t("shelf.layoutHint")}</p>
          </>
        )}
        {needle &&
          !visible.length &&
          (!insertLayout || !choices.length) &&
          !matches(t("ribbon.vectorText")) && (
            <p role="status" className="text-center text-tertiary">
              {t("rail.empty")}
            </p>
          )}
      </div>
    </aside>
  );
}
