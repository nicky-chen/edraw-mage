import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";
import type { Point } from "@/lib/types/bindings/Point";
import { draggableMaterial } from "./materialDrag";
import type { artwork } from "./vectorArt";

/** 图标、贴纸和符号搜索共用同一份矢量素材及插入方式。 */
export function ArtworkTile({
  item,
  source,
  replace,
}: {
  item: ReturnType<typeof artwork>[number];
  replace?: { id: string; reset: () => void };
  source?: "icon" | "sticker";
}) {
  const { t } = useTranslation();
  const { insertImage, replaceImage } = useEditorActions();
  const label = t(`rail.icons.${item.id}`);
  const name = source
    ? t(`rail.${source}`) + " · " + label
    : item.multi
      ? label + " · " + t("shelf.multi")
      : label;
  const pick = {
    kind: "picked" as const,
    picked: {
      name: label + ".svg",
      mime: "image/svg+xml",
      width: item.size,
      height: item.size,
      data_url: item.data_url,
    },
  };
  const insert = (at?: Point) => insertImage(pick, at);
  return (
    <button
      type="button"
      className="flex aspect-square min-w-0 bg-secondary/60 items-center justify-center rounded-md border border-transparent p-1 hover:border-primary hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary"
      data-preview-name={source ? undefined : name}
      title={source ? name : undefined}
      aria-label={name}
      data-library-choice={source}
      {...draggableMaterial(insert)}
      onClick={() => {
        if (!replace) return insert();
        replace.reset();
        replaceImage(replace.id, pick);
      }}
    >
      <img src={item.data_url} alt="" draggable={false} className="h-7 w-7 max-w-full" />
    </button>
  );
}
