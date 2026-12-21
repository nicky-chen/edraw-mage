import { replaceItems } from "@/lib/sceneItems";
import type { GestureFrame } from "@/lib/types/bindings/GestureFrame";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

/** 始终与起手帧合并。中间帧可丢弃，拖回原位也不会残留上一次的位置。 */
export function gestureScene(base: SceneDto, frame: GestureFrame | null): SceneDto | null {
  if (
    !frame ||
    base.gesture_token !== frame.token ||
    base.doc.id !== frame.doc_id ||
    base.page.id !== frame.page_id
  )
    return null;
  const items = replaceItems(base.items, frame.items);
  if (!items) return null;
  return {
    ...base,
    items,
    doc: base.doc.dirty === frame.dirty ? base.doc : { ...base.doc, dirty: frame.dirty },
    selection: frame.selection,
    marquee: frame.marquee,
    lasso: frame.lasso,
    guides: frame.guides,
    glue_points: frame.glue_points,
    waypoints: frame.waypoints,
    custom_ports: frame.custom_ports,
    content_bounds: frame.content_bounds,
  };
}
