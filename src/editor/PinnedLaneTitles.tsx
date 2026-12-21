import type { Bounds } from "@/lib/types/bindings/Bounds";
import type { RenderItem } from "@/lib/types/bindings/RenderItem";
import { renderItemText } from "@/rendering/SvgScene";
import { pinnedTitleY } from "./layout";

export function PinnedLaneTitles({
  items,
  viewport,
}: {
  items: readonly RenderItem[];
  viewport: Bounds;
}) {
  return (
    <g pointerEvents="none" aria-hidden="true">
      {items.map((item) => {
        if (
          item.shape !== "container" ||
          item.rotation ||
          !item.text.length ||
          item.text_box.min_y !== 0
        )
          return null;
        const box = item.text_box;
        const x = item.x + box.min_x;
        const w = box.max_x - box.min_x;
        if (x >= viewport.max_x || x + w <= viewport.min_x) return null;
        const h = box.max_y - box.min_y;
        const top = pinnedTitleY(viewport, item.y, item.y + item.height, h);
        if (top === null) return null;
        return (
          <svg
            key={item.id}
            data-pinned-lane={item.id}
            x={x}
            y={top}
            width={w}
            height={h}
            overflow="hidden"
          >
            <rect width={w} height={h} className="fill-canvas-paper" />
            <rect
              width={w}
              height={h}
              fill={item.fill ?? "none"}
              fillOpacity={item.fill_opacity ?? 1}
              stroke={item.stroke}
              strokeWidth={item.stroke_width}
            />
            {renderItemText(item, "translate(" + -box.min_x + " 0)")}
          </svg>
        );
      })}
    </g>
  );
}
