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
export function MetaBadges({ item, zoom }: { item: RenderItem; zoom: number }) {
  if (!item.link && !item.note) return null;
  const size = BADGE_SIZE / zoom;
  const margin = BADGE_MARGIN / zoom;
  const icon = size * ICON_RATIO;
  const inset = (size - icon) / 2;
  const badge = (at: { x: number; y: number }, kind: "note" | "link", title: string) => (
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
        <Icon name={kind === "note" ? "noteBadge" : "linkBadge"} size={icon} />
      </g>
    </g>
  );
  return (
    <g data-meta-badges>
      {item.note && badge({ x: item.x + margin, y: item.y + margin }, "note", item.note)}
      {item.link &&
        badge(
          {
            x: item.x + item.width - size - margin,
            y: item.y + item.height - size - margin,
          },
          "link",
          item.links?.find(entry => entry.url === item.link)?.description ?? item.link,
        )}
    </g>
  );
}
