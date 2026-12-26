import { ChevronLeft, Sparkles } from "lucide-react";
import { useContext } from "react";
import { useTranslation } from "react-i18next";
import { Icon } from "@/components/icons/Icon";
import { AiContext } from "@/components/LocalAi";
import { ArtworkTile } from "./ArtworkTile";
import { MaterialGroup } from "./MaterialGroup";
import { artLabel, stickerPacks } from "./stickerCatalog";

type Browse = { pack?: string; category: string; query: string };
export function StickerHeader({
  pack,
  category,
  query,
  filter,
  back,
}: Browse & {
  filter: (key: string) => void;
  back: () => void;
}) {
  const { t } = useTranslation();
  const ai = useContext(AiContext);
  return (
    <>
      <div className="-mx-4 flex h-9 shrink-0 items-center justify-between border-b border-panel-line px-4 pb-1">
        <h2 className="font-bold">{t("rail.sticker")}</h2>
        <button
          type="button"
          disabled={!!ai.task}
          className="flex items-center gap-1 rounded-sm py-1.5 text-primary enabled:hover:underline disabled:text-disabled"
          onClick={() =>
            ai.open(
              "generate",
              t("aiHome.chosen", {
                type: t("aiKind.sticker"),
                prompt: query.trim() || t("aiSample.sticker"),
              }),
            )
          }
        >
          <Sparkles size={15} aria-hidden />
          {t("rail.generateSticker")}
        </button>
      </div>
      {pack ? (
        <button
          type="button"
          data-pack-back
          aria-label={t("shelf.backToPacks") + " · " + t(`shelf.${pack}`)}
          onClick={back}
          className="flex h-8 shrink-0 items-center gap-1 self-start rounded-sm font-bold hover:text-primary"
        >
          <ChevronLeft className="-ml-0.5" size={14} strokeWidth={2.5} aria-hidden />
          {t(`shelf.${pack}`)}
        </button>
      ) : (
        <label className="relative flex h-8 shrink-0 items-center gap-1 self-start rounded-sm font-bold hover:text-primary focus-within:ring-1 focus-within:ring-primary">
          <span aria-hidden>{category ? t(`shelf.${category}`) : t("rail.all")}</span>
          <Icon name="menuTriangle" size={9} className="text-tertiary" />
          <select
            aria-label={t("rail.stickerCategory")}
            value={category}
            className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
            onChange={(e) => filter(e.target.value)}
          >
            <option value="">{t("rail.all")}</option>
            {stickerPacks.map(({ key }) => (
              <option key={key} value={key}>
                {t(`shelf.${key}`)}
              </option>
            ))}
            <option value="grouped">{t("shelf.grouped")}</option>
          </select>
        </label>
      )}
    </>
  );
}

export function StickerShelf({
  pack,
  category,
  query,
  enter,
  replace,
}: Browse & {
  enter: (key: string) => void;
  replace?: { id: string; reset: () => void };
}) {
  const { t } = useTranslation();
  if (!query && !pack && !category)
    return (
      <div className="grid grid-cols-2 gap-2">
        {stickerPacks.map(({ key, items }) => (
          <button
            key={key}
            type="button"
            data-material-action
            data-sticker-pack={key}
            onClick={() => enter(key)}
            className="group min-w-0 rounded-md text-left focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"
          >
            <span className="grid aspect-square grid-cols-3 grid-rows-3 place-items-center rounded-md border border-transparent bg-shelf-tile p-1 group-hover:border-primary group-hover:bg-accent">
              {items.slice(0, 9).map((item) => (
                <img
                  key={item.id}
                  src={item.data_url}
                  alt=""
                  draggable={false}
                  className="size-5 object-contain"
                />
              ))}
            </span>
            <span
              className="mt-1.5 block truncate font-medium group-hover:text-primary"
              title={t(`shelf.${key}`)}
            >
              {t(`shelf.${key}`)}
            </span>
          </button>
        ))}
      </div>
    );
  const selected = pack || category;
  const grouped = selected === "grouped";
  const matches = (value: string) => value.toLocaleLowerCase().includes(query);
  const sections = stickerPacks.flatMap(({ key, items }) => {
    if (selected && !grouped && selected !== key) return [];
    const filtered =
      !query || matches(t(`shelf.${key}`))
        ? items
        : items.filter(
            (item) => matches(artLabel(t, item.id)) || matches(item.id.replace(/^art_/, "")),
          );
    return filtered.length ? [{ key, items: filtered }] : [];
  });
  if (!sections.length)
    return (
      <p role="status" className="text-center text-tertiary">
        {t("rail.empty")}
      </p>
    );
  const grid = (items: (typeof stickerPacks)[number]["items"]) => (
    <div className="grid grid-cols-4 gap-2">
      {items.map((item) => (
        <ArtworkTile key={item.id} item={item} replace={replace} />
      ))}
    </div>
  );
  return grouped ? (
    <>
      {sections.map(({ key, items }) => (
        <MaterialGroup key={key} id={key} title={t(`shelf.${key}`)}>
          {grid(items)}
        </MaterialGroup>
      ))}
    </>
  ) : (
    grid(sections.flatMap((section) => section.items))
  );
}
