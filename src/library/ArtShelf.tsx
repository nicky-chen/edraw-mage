import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { PropertyColor } from "@/components/PropertyFields";
import { MaterialGroup } from "./MaterialGroup";
import { RotateCcw } from "lucide-react";
import colors from "@/lib/documentColors.json";
import { artwork, themes, type ArtOptions } from "./vectorArt";
import { ArtworkTile } from "./ArtworkTile";

export function IconFilters({
  options,
  change,
}: {
  options: ArtOptions;
  change: (v: ArtOptions) => void;
}) {
  const { t } = useTranslation();
  const select = "min-w-0 flex-1 rounded-sm border border-border bg-background px-1";
  return (
    <>
      <div className="flex items-center justify-between border-b border-border pb-2">
        <h2 className="font-medium">{t("shelf.local")}</h2>
        <button
          type="button"
          className="rounded-sm p-1 hover:bg-secondary"
          title={t("shelf.reset")}
          aria-label={t("shelf.reset")}
          onClick={() => change({})}
        >
          <RotateCcw size={14} />
        </button>
      </div>
      <div className="my-2 flex h-7 shrink-0 gap-2">
        <select
          className={select}
          aria-label={t("shelf.iconStyle")}
          value={options.style ?? ""}
          onChange={(e) =>
            change({
              ...options,
              style:
                e.target.value === "multi"
                  ? "multi"
                  : e.target.value === "mono"
                    ? "mono"
                    : undefined,
            })
          }
        >
          <option value="">{t("rail.all")}</option>
          <option value="mono">{t("shelf.mono")}</option>
          <option value="multi">{t("shelf.multi")}</option>
        </select>
        <select
          className={select}
          aria-label={t("shelf.pixels")}
          value={options.size ?? 48}
          onChange={(e) => change({ ...options, size: Number(e.target.value) })}
        >
          {[16, 24, 32, 48, 64, 128].map((n) => (
            <option key={n} value={n}>
              {n}px
            </option>
          ))}
        </select>
        <PropertyColor
          compact={options.color ? "color" : "auto"}
          label={t("shelf.tint")}
          themeColors={colors.ribbon.standard}
          color={options.color ?? colors.palette[1]}
          onPick={(color) => change({ ...options, color })}
        />
      </div>
    </>
  );
}
export function ArtShelf({
  sticker,
  category,
  options,
  matches,
  replace,
}: {
  sticker: boolean;
  category: string;
  options: ArtOptions;
  matches: (s: string) => boolean;
  replace?: { id: string; reset: () => void };
}) {
  const { t } = useTranslation();
  const { size, style, color } = options;
  const all = useMemo(
    () =>
      sticker || style
        ? artwork(sticker, { size, style, color })
        : [...artwork(false, { size, color }), ...artwork(false, { size, color, style: "multi" })],
    [sticker, size, style, color],
  );
  const groups = Object.entries(themes).map(([key, value]) => ({ key, ids: value.split(" ") }));
  const topic = sticker && category ? groups.find((g) => g.key === category) : undefined;
  const scoped = topic ? all.filter((item) => topic.ids.includes(item.id)) : all;
  const items = scoped.filter(
    (a) =>
      matches(t(`rail.icons.${a.id}`)) ||
      matches(a.id) ||
      groups.some((g) => g.ids.includes(a.id) && matches(t(`shelf.${g.key}`))),
  );
  if (!items.length)
    return (
      <p role="status" className="text-center text-tertiary">
        {t("rail.empty")}
      </p>
    );
  const grid = (list: typeof all) => (
    <div className="grid grid-cols-4 gap-2">
      {list.map((item) => (
        <ArtworkTile key={item.id + item.multi} item={item} replace={replace} />
      ))}
    </div>
  );
  if (!sticker || topic) return grid(items);
  return (
    <>
      {groups.map(({ key, ids }) => {
        const filtered = items.filter((item) => ids.includes(item.id));
        return (
          filtered.length > 0 && (
            <MaterialGroup key={key} id={key} title={t(`shelf.${key}`)}>
              {grid(filtered)}
            </MaterialGroup>
          )
        );
      })}
    </>
  );
}
