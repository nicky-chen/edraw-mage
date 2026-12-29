// 图层操作的转发：功能区 / 面板只认 `LayerAction`（去掉缩放的契约，见 editorActions.ts），
// 这里拼成各个图层命令的请求发给引擎。图层本身全在引擎里（src-tauri/src/engine/layers.rs）。

import {
  layerAdd,
  layerMoveElements,
  layerRemove,
  layerRename,
  layerReorder,
  layerSet,
} from "@/lib/ipc";
import type { LayerAction } from "@/lib/editorActions";
import type { SceneDto } from "@/lib/types/bindings/SceneDto";

/**
 * 发一个图层操作：拼好请求（带上缩放）交给引擎，返回新场景。
 * 引擎拒收时抛出，消息已本地化，可以直接展示。
 */
export function runLayerAction(action: LayerAction, zoom: number): Promise<SceneDto> {
  switch (action.kind) {
    case "add":
      return layerAdd({ ...withName(action.name), zoom });
    case "remove":
      return layerRemove({
        ...withId(action.id),
        ...(action.destination === undefined ? {} : { destination: action.destination }),
        ...(action.delete_count === undefined ? {} : { delete_count: action.delete_count }),
        zoom,
      });
    case "rename":
      return layerRename({ id: action.id, name: action.name, zoom });
    case "reorder":
      return layerReorder({ id: action.id, order: action.order, zoom });
    case "set":
      return layerSet({
        ...withId(action.id),
        visible: action.visible ?? null,
        locked: action.locked ?? null,
        active: action.active ?? null,
        ...(action.printable === undefined ? {} : { printable: action.printable }),
        ...(action.view_only === undefined ? {} : { view_only: action.view_only }),
        zoom,
      });
    case "move_elements":
      return layerMoveElements({
        ...withId(action.layer, "layer"),
        require_visible: true,
        // 不给 `ids` 引擎就取当前选择集
        ...(action.ids === undefined ? {} : { ids: action.ids }),
        zoom,
      });
  }
}

/** 图层标识进请求：默认层（`null`）不带这个字段——引擎把缺省当作默认层。 */
function withId(
  id: string | null,
  field: "id" | "layer" = "id",
): { id?: string } | { layer?: string } {
  return id === null ? {} : { [field]: id };
}

/** 图层名字进请求：没给就不带这个字段（引擎起「图层-N」）。 */
function withName(name: string | undefined): { name?: string } {
  return name === undefined ? {} : { name };
}
