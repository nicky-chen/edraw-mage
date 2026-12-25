import { clearMaterialSearch, materialKeys } from "./materialKeys";
import { timelineTemplates } from "@/lib/timeline";
import { useState, useRef, useLayoutEffect, useEffect, type ReactNode } from "react";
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
import { artwork } from "./vectorArt";
import { ArtworkTile } from "./ArtworkTile";

type Pane = "template" | "chart" | "component" | "icon" | "sticker" | "image";
type View = { query: string; category: string; offset: number; values: string };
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
      title={name}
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

function Images({ matches, searching }: { matches: (s: string) => boolean; searching: boolean }) {
  const { t } = useTranslation();
  const { scene, insertImage, replaceImage } = useEditorActions();
  const selected = scene?.selection?.ids;
  const image =
    selected?.length === 1 &&
    scene?.items.find((item) => item.id === selected[0] && item.kind === "image");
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
      {image && (
        <button className={action} onClick={() => replaceImage(image.id)}>
          {t("rail.replaceImage")}
        </button>
      )}
      {searching && !results.length && (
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
    </div>
  );
}

function DiagramCards({ items }: { items: TemplateSummary[] }) {
  const { t } = useTranslation();
  const { insertTemplate } = useEditorActions();
  return (
    <div className="grid grid-cols-2 gap-x-1 gap-y-2">
      {items.map((item) => {
        const name = t(`template.${item.id}`);
        return (
          <Tile name={name} key={item.id} insert={(at) => insertTemplate(item.id, at)}>
            <svg
              aria-hidden
              className="h-16 w-full rounded-sm border border-border bg-background"
              viewBox={"0 0 " + item.width + " " + item.height}
              dangerouslySetInnerHTML={{ __html: item.thumbnail }}
            />
            <span className="w-full truncate">{name}</span>
          </Tile>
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

export function MaterialPane({ pane, memory }: { pane: Pane; memory: Map<string, View> }) {
  const { t } = useTranslation();
  const actions = useEditorActions();
  const [view, setView] = useState<View>(
    () => memory.get(pane) ?? { query: "", category: "", values: "12 25 18 39 26 45", offset: 0 },
  );
  const [categories, setCategories] = useState<TemplateCategory[]>();
  const [error, setError] = useState("");
  const scroll = useRef<HTMLDivElement>(null);
  const catalog = pane === "template" || pane === "chart";
  useEffect(() => {
    if (!catalog) return;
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
  }, [catalog]);
  useLayoutEffect(() => {
    if (scroll.current && (!catalog || categories)) scroll.current.scrollTop = view.offset;
    memory.set(pane, view);
  }, [catalog, categories, view, memory, pane]);
  const name = t(`rail.${pane}`);
  const query = view.query.toLocaleLowerCase().trim();
  const matches = (s: string) => s.toLocaleLowerCase().includes(query);
  const templates = new Map<string, TemplateSummary>();
  for (const c of categories ?? []) {
    const timeline = view.category === "timeline";
    if (!timeline && view.category && c.id !== view.category) continue;
    const list = timeline ? timelineTemplates([c]) : (c.subcategories[0]?.templates ?? []);
    for (const item of list) {
      if (pane === "chart" && !item.id.startsWith("chart_")) continue;
      if (matches(t(`template.${item.id}`))) templates.set(item.id, item);
    }
  }
  const ids = actions.scene?.selection?.ids;
  const imageId = (pane === "icon" || pane === "sticker") && ids?.length === 1
    ? actions.scene?.items.find((item) => item.id === ids[0] && item.kind === "image")?.id
    : undefined;
  const [replacing, setReplacing] = useState<string>();
  if (replacing && replacing !== imageId) setReplacing(undefined);
  const art =
    pane === "icon" || pane === "sticker"
      ? artwork(pane === "sticker").filter((a) => matches(t(`rail.icons.${a.id}`)))
      : [];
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
      data-pane={pane}
      onKeyDown={materialKeys}
      className="flex w-library shrink-0 flex-col gap-3 bg-background px-3 pt-4 text-xs text-foreground"
    >
      <h2 className="pl-1 text-sm font-medium">{name}</h2>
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
      {pane === "chart" && (
        <select
          aria-label={t("insertMenu.chartType")}
          className="h-7 shrink-0 rounded-sm border border-border bg-background"
          value=""
          onChange={(e) => {
            if (e.target.value === "echarts") actions.openMaterials("echarts");
          }}
        >
          <option value="">{t("insertMenu.chart")}</option>
          <option value="echarts">{t("insertMenu.echarts")}</option>
        </select>
      )}
      <input
        className="h-8 shrink-0 rounded-md bg-secondary px-2 outline-none focus:ring-1 focus:ring-primary"
        type="search"
        aria-label={t("rail.searchMaterial", { name })}
        placeholder={t("rail.searchMaterial", { name })}
        value={view.query}
        onKeyDown={(event) =>
          clearMaterialSearch(
            event,
            view.query ? () => setView({ ...view, query: "", offset: 0 }) : undefined,
          )
        }
        onChange={(e) => setView({ ...view, query: e.target.value, offset: 0 })}
      />
      {pane === "template" && (
        <select
          className="h-7 shrink-0 rounded-sm border border-border bg-background"
          aria-label={name}
          value={view.category}
          onChange={(e) => setView({ ...view, category: e.target.value, offset: 0 })}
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
      <div
        ref={scroll}
        onScroll={(e) => memory.set(pane, { ...view, offset: e.currentTarget.scrollTop })}
        className="min-h-0 flex-1 space-y-2 overflow-y-auto pb-3"
      >
        {pane === "chart" && !query && (
          <DataChart values={view.values} change={(values) => setView({ ...view, values })} />
        )}
        {catalog &&
          (error ? (
            <p role="alert">{error}</p>
          ) : !categories ? (
            <p>{t("rail.loading")}</p>
          ) : templates.size ? (
            <DiagramCards items={Array.from(templates.values())} />
          ) : (
            empty
          ))}
        {pane === "image" && <Images matches={matches} searching={!!query} />}
        {(pane === "icon" || pane === "sticker") &&
          (art.length ? (
            <div className="grid grid-cols-4 gap-1">
              {art.map((a) => (
                <ArtworkTile
                  key={a.id}
                  item={a}
                  replace={replacing ? { id: replacing, reset: () => setReplacing(undefined) } : undefined}
                />
              ))}
            </div>
          ) : (
            empty
          ))}
        {pane === "component" && (
          <>
            {matches(tableName) && (
              <button
                className={action}
                {...draggableMaterial((at) => actions.insertTable(3, 3, true, at))}
                onClick={() => actions.insertTable(3, 3, true)}
              >
                {tableName}
              </button>
            )}
            {matches(t("qrcode.title")) && (
              <button data-material-action="" className={action} onClick={actions.openQrCode}>
                {t("qrcode.title")}
              </button>
            )}
            {matches(t("ribbon.codeDiagram")) && (
              <button data-material-action="" className={action} onClick={actions.openMermaid}>
                {t("ribbon.codeDiagram")}
              </button>
            )}
            {components.map(({ category, label, symbols }) => (
              <details key={category} open>
                <summary className="cursor-pointer py-2">{label}</summary>
                <SymbolGrid symbols={symbols} onInsert={(s) => actions.insertSymbol(s.id)} />
              </details>
            ))}
            {!components.length &&
              ![tableName, t("qrcode.title"), t("ribbon.codeDiagram")].some(matches) &&
              empty}
          </>
        )}
      </div>
    </aside>
  );
}
