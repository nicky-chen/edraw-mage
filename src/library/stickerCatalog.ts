import type { TFunction } from "i18next";
import { illustratedPacks } from "./stickerArt";
import { artwork, themes } from "./vectorArt";

const badges = artwork(true);
const classicPacks = Object.entries(themes).map(([key, names]) => {
  const ids = names.split(" ");
  return { key, items: badges.filter((item) => ids.includes(item.id)) };
});
export const stickerPacks = [...illustratedPacks, ...classicPacks];
export const stickers = stickerPacks.flatMap(({ items }) => items);
export function artLabel(t: TFunction, id: string, lng?: string) {
  return id.startsWith("art_")
    ? t(`stickerNames.${id.slice(4)}`, { lng })
    : t(`rail.icons.${id}`, { lng });
}
