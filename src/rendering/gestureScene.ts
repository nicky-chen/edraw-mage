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
    doc: frame.history
      ? {
          ...base.doc,
          dirty: frame.dirty,
          can_undo: frame.history.undo.length > 0,
          can_redo: frame.history.redo.length > 0,
        }
      : base.doc.dirty === frame.dirty
        ? base.doc
        : { ...base.doc, dirty: frame.dirty },
    history: frame.history ?? base.history,
    scene_key: frame.scene_key ?? base.scene_key,
    gesture_token: frame.scene_key ? undefined : base.gesture_token,
    selection: frame.selection,
    marquee: frame.marquee,
    lasso: frame.lasso,
    guides: frame.guides,
    glue_points: frame.glue_points,
    waypoints: frame.waypoints,
    custom_ports: frame.custom_ports,
    content_bounds: frame.content_bounds,
    paper_preview: frame.paper_preview,
  };
}
