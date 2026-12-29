import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { restoreNote } from "@/lib/noteContent";
import { Icon } from "@/components/icons/Icon";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";

/** 角标在屏幕上的边长（px）：不随缩放变，与手柄同一套「屏幕恒定」的口径。 */
const BADGE_SIZE = 14;
/** 角标离元素边框的距离（屏幕 px）。 */
const BADGE_MARGIN = 2;
/** 图标在角标里占的比例。 */
const ICON_RATIO = 0.72;

/**
 * 元素的小角标：注释在左上角、超链接在右下角。屏幕尺寸恒定（按 `1 / zoom` 换算成页面坐标），
 * 画在元素的 `<g data-element-id>` 里——点角标等于点元素，拾取不受影响。注释的全文放在
 * SVG 的 `<title>` 里，悬浮时由浏览器显示。
 */
export function MetaBadges({
  item,
  zoom,
  showNote = true,
}: {
  item: RenderItem;
  zoom: number;
  showNote?: boolean;
}) {
  const { t } = useTranslation();
  const hasLink = !!item.link || !!item.link_actions?.length;
  if (!item.attachments?.length && !hasLink && (!item.note || !showNote)) return null;
  const size = BADGE_SIZE / zoom;
  const margin = BADGE_MARGIN / zoom;
  const icon = size * ICON_RATIO;
  const inset = (size - icon) / 2;
  const badge = (
    at: { x: number; y: number },
    kind: "note" | "link" | "attachment",
    title: string,
  ) => (
    <g data-badge={kind} transform={`translate(${at.x} ${at.y})`}>
      <title>{title}</title>
      <circle
        cx={size / 2}
        cy={size / 2}
        r={size / 2}
        className="fill-background stroke-border"
        strokeWidth={1 / zoom}
      />
      <g transform={`translate(${inset} ${inset})`}>
        <Icon
          name={kind === "attachment" ? "attachment" : kind === "note" ? "noteBadge" : "linkBadge"}
          size={icon}
        />
      </g>
    </g>
  );
  return (
    <g data-meta-badges>
      {showNote &&
        item.note &&
        badge({ x: item.x + margin, y: item.y + margin }, "note", item.note)}
      {!!item.attachments?.length &&
        badge(
          { x: item.x + item.width - size - margin, y: item.y + margin },
          "attachment",
          item.attachments.map((file) => file.name).join("\n"),
        )}
      {hasLink &&
        badge(
          {
            x: item.x + item.width - size - margin,
            y: item.y + item.height - size - margin,
          },
          "link",
          item.links?.find((entry) => entry.url === item.link)?.description ??
            item.link ??
            t("link.actions"),
        )}
    </g>
  );
}

function NoteCard({ item, zoom }: { item: RenderItem; zoom: number }) {
  const { t } = useTranslation();
  const card = useRef<HTMLDivElement>(null);
  const label = t("note.picture");
  const { note, note_content } = item;
  useEffect(() => {
    if (card.current) restoreNote(card.current, note ?? "", note_content, label, () => {});
  }, [note, note_content, label]);
  return (
    <foreignObject
      data-note-card={item.id}
      x={item.x}
      y={item.y}
      width={208 / zoom}
      height={144 / zoom}
      className="pointer-events-none"
    >
      <div
        ref={card}
        className="note-editor max-h-full overflow-hidden whitespace-pre-wrap break-words rounded-md border border-border bg-background p-2 text-sm"
        style={{
          width: 208,
          maxHeight: 144,
          transformOrigin: "top left",
          transform: "scale(" + 1 / zoom + ")",
        }}
      />
    </foreignObject>
  );
}
/** 注释都在内容之上，卡片不拦截画布上的指针。 */
export function ExpandedNotes({ items, zoom }: { items: RenderItem[]; zoom: number }) {
  return items
    .filter((i) => i.note)
    .map((item) => <NoteCard key={item.id} item={item} zoom={zoom} />);
}
