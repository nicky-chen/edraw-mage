import { useTranslation } from "react-i18next";
import { useEditorActions } from "@/lib/editorActions";
import type { Point } from "@/lib/types/bindings/Point";
import { draggableMaterial } from "./materialDrag";
import type { artwork } from "./vectorArt";

/** 图标、贴纸和符号搜索共用同一份矢量素材及插入方式。 */
export function ArtworkTile({
  item,
  source,
}: {
  item: ReturnType<typeof artwork>[number];
  source?: "icon" | "sticker";
}) {
  const { t } = useTranslation();
  const { insertImage } = useEditorActions();
  const label = t(`rail.icons.${item.id}`);
  const name = source ? t(`rail.${source}`) + " · " + label : label;
  const insert = (at?: Point) =>
    insertImage(
      {
        kind: "picked",
        picked: {
          name: label + ".svg",
          mime: "image/svg+xml",
          width: 96,
          height: 96,
          data_url: item.data_url,
        },
      },
      at,
    );
  return (
    <button
      type="button"
      className="flex min-w-0 items-center justify-center rounded-md border border-transparent p-1 hover:border-primary hover:bg-accent focus-visible:ring-1 focus-visible:ring-primary"
      title={name}
      aria-label={name}
      data-library-choice={source}
      {...draggableMaterial(insert)}
      onClick={() => insert()}
    >
      <img src={item.data_url} alt="" draggable={false} className="h-9 w-9 max-w-full" />
    </button>
  );
}
