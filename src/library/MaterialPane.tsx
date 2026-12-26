import { AiContext } from "@/components/LocalAi";
import { MaterialGroup, MaterialGroups } from "./MaterialGroup";
import { useMaterialPreview } from "./MaterialPreview";
import { emptyFrame } from "@/lib/dropFrame";
import { TemplateStar } from "@/components/TemplateStar";
import { favoriteTemplates, useRecentTemplates } from "@/lib/templateLists";
import { cn } from "@/lib/utils";
import { clearMaterialSearch, materialKeys } from "./materialKeys";
import { timelineTemplates } from "@/lib/timeline";
import { useContext, useState, useRef, useLayoutEffect, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";
import { useImageAsset } from "@/lib/imageSources";
import { imageFilesOf, isFileDrag } from "@/lib/imageAssets";
import { templateCatalog } from "@/lib/ipc";
import { categoryName, symbolName } from "@/lib/symbolNames";
import type { Point } from "@/lib/types/bindings/Point";
import type { TemplateCategory } from "@/lib/types/bindings/TemplateCategory";
import type { TemplateSummary } from "@/lib/types/bindings/TemplateSummary";
import { draggableMaterial } from "./materialDrag";
import { SymbolGrid } from "./SymbolGrid";
import { StickerHeader, StickerShelf } from "./StickerShelf";
import { ArtShelf, IconFilters } from "./ArtShelf";
import { artworkPick, correctedSticker, type ArtOptions } from "./vectorArt";
import { ChartShelf } from "./ChartShelf";
import type { InsertChart } from "./ChartShelf";
import { IllustrationGroup, illustrations } from "./Illustrations";
import {
  Search,
  Box,
  MapPinned,
  ChartColumn,
  SquareFunction,
  CalendarRange,
  QrCode,
  Stamp,
  CodeXml,
  ImagePlus,
  Sparkles,
} from "lucide-react";

type Pane = "template" | "chart" | "component" | "icon" | "sticker" | "image";
export type MaterialView = {
  collapsed?: string[];
  overviewOffset?: number;
  options?: ArtOptions;
  sub?: string;
  shelf?: "recent" | "saved";
  query: string;
  category: string;
  offset: number;
  values: string;
};
const tile =
  "flex min-w-0 flex-col items-center justify-center gap-1 rounded-md border border-transparent p-1 hover:border-primary hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary";
const action =
  "w-full rounded-md border border-border px-2 py-1.5 text-xs hover:bg-secondary disabled:text-disabled";
function Tile({
  name,
  insert,
  children,
}: {
  name: string;
  insert: (at?: Point) => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      className={tile}
      data-preview-name={name}
      aria-label={name}
      {...draggableMaterial(insert)}
      onClick={() => insert()}
    >
      {children}
    </button>
  );
}

function ExistingImage({ href, name }: { href: string; name: string }) {
  const asset = useImageAsset(href);
  const { insertImage } = useEditorActions();
  if (!asset) return null;
  return (
    <Tile
      name={name}
      insert={(at) => insertImage({ kind: "picked", picked: { ...asset, name } }, at)}
    >
      <img alt="" className="h-14 w-full object-contain" draggable={false} src={asset.data_url} />
    </Tile>
  );
}

const gallery = illustrations();
function Images({ matches, searching }: { matches: (s: string) => boolean; searching: boolean }) {
  const { t } = useTranslation();
  const ai = useContext(AiContext);
  const { scene, insertImage, replaceImage } = useEditorActions();
  const selected = scene?.selection?.ids;
  const image =
    selected?.length === 1 &&
    scene?.items.find((item) => item.id === selected[0] && item.kind === "image");
  const images = gallery.filter(
    (g) => matches(t(`shelf.${g.topic}`)) || matches(t("shelf.clouds")) || matches(g.topic),
  );
  const refs = [...new Set(scene?.items.flatMap((i) => (i.href ? [i.href] : [])))];
  const results = refs
    .map((href, index) => ({ href, name: t("rail.image") + " " + (index + 1) }))
    .filter((item) => matches(item.name));
  return (
    <div className="space-y-3">
      <div
        className="space-y-2 rounded-md border border-dashed border-border p-3 text-center"
        onDragOver={(e) => {
          if (isFileDrag(e.dataTransfer.types)) e.preventDefault();
        }}
        onDrop={(e) => {
          e.preventDefault();
          const files = imageFilesOf(Array.from(e.dataTransfer.files));
          if (files.length) insertImage(files.map((file) => ({ kind: "file", file })));
        }}
      >
        <button
          type="button"
          className="w-full rounded-md bg-primary py-2 text-primary-foreground"
          onClick={() => insertImage()}
        >
          {t("rail.insertImage")}
        </button>
        <p className="text-tertiary">{t("rail.dropImage")}</p>
      </div>
      {!searching && (
        <button
          type="button"
          className="flex w-full items-center justify-center gap-1 rounded-md border border-border py-1.5 text-primary hover:bg-accent"
          onClick={() => ai.open("generate")}
        >
          <Sparkles size={14} aria-hidden />
          {t("insertAi.generate")}
        </button>
      )}
      {image && (
        <button className={action} onClick={() => replaceImage(image.id)}>
          {t("rail.replaceImage")}
        </button>
      )}
      {searching && !results.length && !images.length && (
        <p role="status" className="text-center text-tertiary">
          {t("rail.empty")}
        </p>
      )}
      {results.length > 0 && (
        <>
          <h3>{t("rail.reuse")}</h3>
          <div className="grid grid-cols-2 gap-1">
            {results.map(({ href, name }) => (
              <ExistingImage key={href} href={href} name={name} />
            ))}
          </div>
        </>
      )}
      {!!images.length && <h3 className="font-medium">{t("shelf.clouds")}</h3>}
      {images.map((group) => (
        <IllustrationGroup key={group.topic} {...group} />
      ))}
    </div>
  );
}

function DiagramCards({
  items,
  favorites,
}: {
  items: TemplateSummary[];
  favorites?: { ids: string[]; toggle: (id: string) => void };
}) {
  const { t } = useTranslation();
  const { insertTemplate } = useEditorActions();
  return (
    <div className="grid grid-cols-2 gap-x-1 gap-y-2">
      {items.map((item) => {
        const name = t(`template.${item.id}`);
        return (
          <div className="group relative grid min-w-0" key={item.id}>
            <Tile name={name} insert={(at) => insertTemplate(item.id, at)}>
              <svg
                aria-hidden
                className="h-16 w-full rounded-sm border border-border bg-background"
                viewBox={"0 0 " + item.width + " " + item.height}
                dangerouslySetInnerHTML={{ __html: item.thumbnail }}
              />
              <span className="w-full truncate">{name}</span>
            </Tile>
            {favorites && (
              <div
                className={cn(
                  "absolute right-1 top-1",
                  !favorites.ids.includes(item.id) &&
                    "pointer-events-none opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100",
                )}
              >
                <TemplateStar
                  name={name}
                  saved={favorites.ids.includes(item.id)}
                  toggle={() => favorites.toggle(item.id)}
                />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function DataChart({ values, change }: { values: string; change: (s: string) => void }) {
  const { t } = useTranslation();
  const { insertTemplate } = useEditorActions();
  const data = values
    .trim()
    .split(/[\s,，;；]+/)
    .filter(Boolean)
    .map(Number);
  const valid =
    data.length >= 2 &&
    data.length <= 12 &&
    data.every((v) => Number.isFinite(v) && v >= 0 && v <= 1e9) &&
    data.some((v) => v > 0);
  return (
    <div className="space-y-2">
      <label className="block">
        {t("rail.values")}
        <textarea
          value={values}
          onChange={(e) => change(e.target.value)}
          className="mt-1 w-full resize-y rounded-sm border border-input p-2"
          rows={2}
          aria-invalid={!valid}
        />
      </label>
      {!valid && (
        <p role="alert" className="text-destructive">
          {t("rail.valueHint")}
        </p>
      )}
      <div className="grid grid-cols-3 gap-1">
        {(["bar", "line", "pie"] as const).map((type) => {
          const insert = (at?: Point) => insertTemplate("chart_" + type, at, data);
          return (
            <button
              className={action}
              key={type}
              disabled={!valid}
              {...(valid ? draggableMaterial(insert) : {})}
              onClick={() => insert()}
            >
              {type === "pie" ? t("insertMenu.pie") : t(`rail.${type}`)}
            </button>
          );
        })}
      </div>
      <h3 className="pt-3 font-medium">{t("rail.samples")}</h3>
    </div>
  );
}

export function MaterialPane({
  pane,
  memory,
  onChart,
}: {
  pane: Pane;
  memory: Map<string, MaterialView>;
  onChart: InsertChart;
}) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const { panel, preview } = useMaterialPreview();
  const [view, setView] = useState<MaterialView>(
    () => memory.get(pane) ?? { query: "", category: "", values: "12 25 18 39 26 45", offset: 0 },
  );
  const [categories, setCategories] = useState<TemplateCategory[]>();
  const [error, setError] = useState("");
  const recents = useRecentTemplates();
  const [saved, setSaved] = useState(favoriteTemplates.read);
  const favorites = {
    ids: saved,
    toggle: (id: string) =>
      setSaved(saved.includes(id) ? favoriteTemplates.remove(id) : favoriteTemplates.push(id)),
  };
  const scroll = useRef<HTMLDivElement>(null);
  const charts = pane === "chart" && view.category === "echarts";
  const catalog = pane === "template" || (pane === "chart" && !charts);
  useEffect(() => {
    if (!catalog || error) return;
    let active = true;
    void templateCatalog({ zoom: 1 })
      .then((c) => {
        if (active) setCategories(c.categories);
      })
      .catch((e) => {
        if (active) setError(String(e));
      });
    return () => {
      active = false;
    };
  }, [catalog, error]);
  useLayoutEffect(() => {
    if (scroll.current && (!catalog || categories)) scroll.current.scrollTop = view.offset;
    memory.set(pane, view);
  }, [catalog, categories, view, memory, pane]);
  const pack = pane === "sticker" ? view.sub : undefined;
  const lastPack = useRef(pack);
  useLayoutEffect(() => {
    if (pack === lastPack.current) return;
    const target = pack ? "[data-pack-back]" : `[data-sticker-pack="${lastPack.current}"]`;
    lastPack.current = pack;
    panel.current?.querySelector<HTMLElement>(target)?.focus({ preventScroll: true });
  }, [pack, panel]);
  const backToPacks = () =>
    setView({ ...view, sub: undefined, query: "", offset: view.overviewOffset ?? 0 });
  const name = t(`rail.${pane}`);
  const query = view.query.toLocaleLowerCase().trim();
  const matches = (s: string) => s.toLocaleLowerCase().includes(query);
  const subs = categories?.find((c) => c.id === view.category)?.subcategories.slice(1) ?? [];
  const templates = new Map<string, TemplateSummary>();
  for (const c of categories ?? []) {
    const timeline = view.category === "timeline";
    if (!timeline && view.category && c.id !== view.category) continue;
    const list = timeline
      ? timelineTemplates([c])
      : ((view.sub ? c.subcategories.find((sub) => sub.id === view.sub) : c.subcategories[0])
          ?.templates ?? []);
    for (const item of list) {
      if (pane === "chart" && !item.id.startsWith("chart_")) continue;
      if (matches(t(`template.${item.id}`))) templates.set(item.id, item);
    }
  }
  const ordered = (ids: string[]) => ids.flatMap((id) => templates.get(id) ?? []);
  const recent = pane === "template" ? ordered(recents) : [];
  const featured = !query && !view.shelf && !view.category ? recent.slice(0, 2) : [];
  const results =
    view.shelf === "recent"
      ? recent
      : view.shelf === "saved"
        ? ordered(saved)
        : Array.from(templates.values()).filter((item) => !featured.includes(item));
  const ids = actions.scene?.selection?.ids;
  const selectedImage =
    (pane === "icon" || pane === "sticker") && ids?.length === 1
      ? actions.scene?.items.find((item) => item.id === ids[0] && item.kind === "image")
      : undefined;
  const imageId = selectedImage?.id;
  const asset = useImageAsset(pane === "sticker" ? selectedImage?.href : null);
  const correction = correctedSticker(asset?.data_url);
  const [replacing, setReplacing] = useState<string>();
  if (replacing && replacing !== imageId) setReplacing(undefined);
  const frame = (at?: Point) => actions.insertImage(emptyFrame(t("shelf.frame")), at);
  const tools = [
    { name: t("ribbon.container"), glyph: Box, run: () => actions.insertSymbol("container") },
    { name: t("ribbon.timeline"), glyph: CalendarRange, run: actions.openTimeline },
    { name: t("ribbon.formula"), glyph: SquareFunction, run: actions.openFormula },
    { name: t("shelf.widgets"), glyph: ChartColumn, run: () => actions.openMaterials("echarts") },
    { name: t("ribbon.map"), glyph: MapPinned, run: actions.openMap },
    { name: t("qrcode.title"), glyph: QrCode, run: actions.openQrCode },
    { name: t("shelf.frame"), glyph: ImagePlus, run: frame, drag: frame },
    { name: t("ribbon.watermark"), glyph: Stamp, run: actions.openWatermark },
    { name: t("ribbon.codeDiagram"), glyph: CodeXml, run: actions.openMermaid },
  ].filter((item) => matches(item.name));
  const components =
    pane !== "component"
      ? []
      : actions.symbols.flatMap((g) => {
          if (!g.category.startsWith("pack/") && g.category !== "frame" && g.category !== "callout")
            return [];
          const label = categoryName(t, g);
          const symbols = g.symbols.filter((s) => matches(label) || matches(symbolName(t, s)));
          return symbols.length ? [{ category: g.category, label, symbols }] : [];
        });
  const tableName = t("ribbon.table") + " 3 × 3";
  const empty = (
    <p role="status" className="p-2 text-center text-tertiary">
      {t("rail.empty")}
    </p>
  );
  return (
    <aside
      aria-label={name}
      ref={panel}
      data-pane={pane}
      onKeyDown={(event) => {
        if (!event.currentTarget.contains(event.target as Node)) return;
        if (pack && event.key === "Escape" && !event.nativeEvent.isComposing && !view.query) {
          event.preventDefault();
          event.stopPropagation();
          backToPacks();
        } else materialKeys(event);
      }}
      className={cn(
        "flex w-library shrink-0 flex-col gap-2 bg-background px-4 pt-4 text-xs text-foreground",
        pane === "template" && "xl:w-template-panel",
      )}
    >
      <label className="flex h-8 shrink-0 items-center gap-1.5 rounded-md border border-panel-line px-2 hover:border-tertiary focus-within:border-primary">
        <Search size={15} strokeWidth={2.5} className="shrink-0 text-tertiary" />
        <input
          className="min-w-0 flex-1 bg-transparent text-xs outline-none placeholder:text-tertiary"
          type="search"
          aria-label={t("rail.searchMaterial", { name })}
          placeholder={
            pane === "sticker" ? t("shelf.stickerSearch") : t("rail.searchMaterial", { name })
          }
          value={view.query}
          onKeyDown={(event) =>
            clearMaterialSearch(
              event,
              view.query
                ? () => setView({ ...view, query: "", offset: 0 })
                : pack
                  ? backToPacks
                  : undefined,
            )
          }
          onChange={(e) => setView({ ...view, query: e.target.value, offset: 0 })}
        />
      </label>
      {pane === "sticker" && (
        <StickerHeader
          category={view.category}
          pack={pack}
          query={view.query}
          filter={(category) => setView({ ...view, category, offset: 0 })}
          back={backToPacks}
        />
      )}
      {pane === "icon" && (
        <IconFilters
          options={view.options ?? {}}
          change={(options) => setView({ ...view, options, offset: 0 })}
        />
      )}
      {pane === "chart" && (
        <div
          role="group"
          aria-label={t("shelf.chartPage")}
          className="grid grid-cols-2 gap-1 border-b border-border"
        >
          {["", "echarts"].map((id) => (
            <button
              key={id}
              type="button"
              aria-pressed={view.category === id}
              className="min-w-0 border-b-2 border-transparent py-1.5 text-muted-foreground hover:bg-accent aria-pressed:border-primary aria-pressed:font-medium aria-pressed:text-primary"
              onClick={() => setView({ ...view, category: id, offset: 0 })}
            >
              {id ? "ECharts" : t("insertMenu.chart")}
            </button>
          ))}
        </div>
      )}
      {pane === "template" && (
        <div className="flex shrink-0 items-center justify-between gap-1">
          <button
            type="button"
            className="min-w-0 truncate rounded-sm px-1 py-1 font-medium hover:bg-accent aria-pressed:text-primary"
            title={t("shelf.suggested")}
            aria-pressed={!view.shelf && !view.category}
            onClick={() =>
              setView({
                ...view,
                category: "",
                shelf: undefined,
                sub: undefined,
                query: "",
                offset: 0,
              })
            }
          >
            {t("shelf.suggested")}
          </button>
          <div className="flex min-w-0 gap-1">
            {(["recent", "saved"] as const).map((key) => (
              <button
                key={key}
                type="button"
                title={t(`studio.${key}`)}
                className={cn(
                  "h-7 min-w-0 truncate rounded-sm px-1 hover:bg-accent",
                  view.shelf === key && "bg-accent text-primary",
                )}
                aria-pressed={view.shelf === key}
                onClick={() =>
                  setView({ ...view, shelf: view.shelf === key ? undefined : key, offset: 0 })
                }
              >
                {t(`studio.${key}`)}
              </button>
            ))}
          </div>
        </div>
      )}
      {imageId && correction && (
        <button
          type="button"
          className={cn(action, "flex shrink-0 items-center justify-center gap-2")}
          onClick={() => {
            setReplacing(undefined);
            actions.replaceImage(
              imageId,
              artworkPick(correction, t(`rail.icons.${correction.id}`)),
            );
            panel.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus();
          }}
        >
          <img src={correction.data_url} alt="" draggable={false} className="size-6" />
          {t("rail.straightenSticker")}
        </button>
      )}
      {imageId && (
        <label className="flex min-h-7 items-center gap-2 px-1">
          <input
            type="checkbox"
            checked={replacing === imageId}
            className="accent-primary"
            onChange={(event) => setReplacing(event.target.checked ? imageId : undefined)}
          />
          {t("rail.replaceImage")}
        </label>
      )}
      {pane === "template" && (
        <select
          className="h-7 shrink-0 rounded-sm border border-border bg-background"
          aria-label={name}
          value={view.category}
          onChange={(e) =>
            setView({ ...view, category: e.target.value, sub: undefined, offset: 0 })
          }
        >
          <option value="">{t("rail.all")}</option>
          <option value="timeline">{t("ribbon.timeline")}</option>
          {categories?.map((c) => (
            <option key={c.id} value={c.id}>
              {t(`start.category.${c.id}`)}
            </option>
          ))}
        </select>
      )}
      {pane === "template" && subs.length > 1 && (
        <select
          aria-label={t("shelf.sub")}
          className="h-7 min-w-0 shrink-0 rounded-sm border border-border bg-background"
          value={view.sub ?? ""}
          onChange={(e) => setView({ ...view, sub: e.target.value, offset: 0 })}
        >
          <option value="">{t("rail.all")}</option>
          {subs.map((g) => (
            <option value={g.id} key={g.id}>
              {t(`start.sub.${g.id}`)}
            </option>
          ))}
        </select>
      )}
      <div
        ref={scroll}
        onScroll={(e) => memory.set(pane, { ...view, offset: e.currentTarget.scrollTop })}
        className={cn(
          "min-h-0 flex-1 space-y-2 overflow-y-auto pb-3",
          pane === "sticker" && "-mr-3.5 pr-3.5 pt-px",
        )}
      >
        <MaterialGroups.Provider
          value={{
            collapsed: view.collapsed ?? [],
            query,
            toggle: (id) =>
              setView((previous) => {
                const collapsed = previous.collapsed ?? [];
                return {
                  ...previous,
                  offset: scroll.current?.scrollTop ?? previous.offset,
                  collapsed: collapsed.includes(id)
                    ? collapsed.filter((key) => key !== id)
                    : [...collapsed, id],
                };
              }),
          }}
        >
          {charts && <ChartShelf matches={matches} open={onChart} />}
          {pane === "chart" && !charts && !query && (
            <DataChart values={view.values} change={(values) => setView({ ...view, values })} />
          )}
          {catalog &&
            (error ? (
              <div role="alert" className="space-y-2 break-words">
                <p>{error}</p>
                <button className={action} type="button" onClick={() => setError("")}>
                  {t("start.retry")}
                </button>
              </div>
            ) : !categories ? (
              <p>{t("rail.loading")}</p>
            ) : featured.length || results.length ? (
              <>
                {featured.length > 0 && (
                  <>
                    <div className="flex items-center justify-between">
                      <h3>{t("studio.recent")}</h3>
                      <button
                        type="button"
                        className="h-7 rounded-sm px-2 text-primary hover:bg-accent"
                        onClick={() => setView({ ...view, shelf: "recent", offset: 0 })}
                      >
                        {t("rail.all")}
                      </button>
                    </div>
                    <DiagramCards items={featured} favorites={favorites} />
                    {!!results.length && <h3>{t("rail.all")}</h3>}
                  </>
                )}
                <DiagramCards
                  items={results}
                  favorites={pane === "template" ? favorites : undefined}
                />
              </>
            ) : view.shelf && !query && !view.category ? (
              <p role="status" className="p-2 text-center text-tertiary">
                {t(view.shelf === "recent" ? "studio.noRecent" : "studio.noSaved")}
              </p>
            ) : (
              empty
            ))}
          {pane === "image" && <Images matches={matches} searching={!!query} />}
          {pane === "sticker" && (
            <StickerShelf
              category={view.category}
              pack={pack}
              query={query}
              enter={(sub) =>
                setView({ ...view, sub, overviewOffset: scroll.current?.scrollTop ?? 0, offset: 0 })
              }
              replace={
                replacing ? { id: replacing, reset: () => setReplacing(undefined) } : undefined
              }
            />
          )}
          {pane === "icon" && (
            <ArtShelf
              options={view.options ?? {}}
              matches={matches}
              replace={
                replacing ? { id: replacing, reset: () => setReplacing(undefined) } : undefined
              }
            />
          )}
          {pane === "component" && (
            <>
              {!!tools.length && (
                <div className="grid grid-cols-2 gap-2">
                  {tools.map(({ name, glyph: Glyph, run, drag }) => (
                    <button
                      type="button"
                      data-material-action=""
                      key={name}
                      {...(drag ? draggableMaterial(drag) : {})}
                      onClick={() => run()}
                      title={name}
                      className="flex min-w-0 flex-col items-center gap-2 rounded-md bg-secondary/60 p-2 hover:bg-accent"
                    >
                      <Glyph size={22} className="text-primary" aria-hidden />
                      <span className="w-full break-words">{name}</span>
                    </button>
                  ))}
                </div>
              )}
              {matches(tableName) && (
                <button
                  className={action}
                  {...draggableMaterial((at) => actions.insertTable(3, 3, true, at))}
                  onClick={() => actions.insertTable(3, 3, true)}
                >
                  {tableName}
                </button>
              )}
              {components.map(({ category, label, symbols }) => (
                <MaterialGroup key={category} id={category} title={label}>
                  <SymbolGrid symbols={symbols} onInsert={(s) => actions.insertSymbol(s.id)} />
                </MaterialGroup>
              ))}
              {!components.length && !tools.length && !matches(tableName) && empty}
            </>
          )}
        </MaterialGroups.Provider>
      </div>
      {preview}
    </aside>
  );
}
