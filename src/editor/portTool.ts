/** 连接点工具的按下判定（纯函数：画布的指针流程与组件测试共用）。 */

/** 一次按下落在哪：
 *  - `drag`：压在自定义连接点的标记上，拖动它（`GestureKind::Port`）；
 *  - `remove`：压在标记上且按住 Alt，删除这个连接点（`ports_edit` 的 `remove`）；
 *  - `add`：压在图形上，在按下处加一个连接点（`ports_edit` 的 `add`）；
 *  - `null`：文本框 / 连接线 / 空白处——连接点工具不管它们。 */
export type PortPressDecision =
  | { kind: "drag" | "remove"; element: string; index: number }
  | { kind: "add"; element: string }
  | null;

/**
 * 判定连接点工具里的一次按下。`hit.portElement` / `hit.portIndex` 来自画布上的连接点标记
 * （`data-port-element` / `data-port`），`hit.elementId` 是按下处所属的元素、`hit.itemKind`
 * 是它的渲染类型（没有元素为 undefined）。
 */
export function portPressDecision(
  hit: {
    portElement: string | null;
    portIndex: number | null;
    elementId: string | null;
    itemKind: string | undefined;
  },
  alt: boolean,
): PortPressDecision {
  if (hit.portElement !== null && hit.portIndex !== null) {
    return alt
      ? { kind: "remove", element: hit.portElement, index: hit.portIndex }
      : { kind: "drag", element: hit.portElement, index: hit.portIndex };
  }
  // 只有图形有自定义连接点（文本框、连接线不行——引擎会拒绝）
  if (hit.elementId !== null && hit.itemKind === "shape") {
    return { kind: "add", element: hit.elementId };
  }
  return null;
}
