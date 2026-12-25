import { pressLibraryItem } from "./libraryPointer";
import type { DragEvent, PointerEvent } from "react";
import type { Point } from "@/lib/types/bindings/Point";

// 拖放只在当前编辑器里生效，不把文件字节、路径或回调传给外部窗口。
const MIME = "application/x-edraw-material";
let pending: ((at: Point) => void) | undefined;
export function draggableMaterial(insert: (at: Point) => void) {
  return {
    draggable: true,
    onPointerDown: (event: PointerEvent<HTMLElement>) => pressLibraryItem(event, { insert }),
    onDragStart: (event: DragEvent) => {
      event.dataTransfer.setData(MIME, "insert");
      event.dataTransfer.effectAllowed = "copy";
      pending = insert;
    },
    onDragEnd: () => {
      pending = undefined;
    },
  };
}
export function materialDrop(event: DragEvent) {
  return event.dataTransfer?.types.includes(MIME) ? pending : undefined;
}
