import type { DragEvent } from "react";
import type { PartRole } from "@/lib/types/bindings/PartRole";

const STRUCTURE_MIME = "application/x-edraw-structure";
export type LibraryStructure = Extract<PartRole, "entity" | "class" | "lifeline" | "rack">;

export function writeStructureDrag(transfer: DataTransfer, role: LibraryStructure) {
  transfer.setData(STRUCTURE_MIME, role);
  transfer.effectAllowed = "copy";
}

export function isStructureDrag(transfer: DataTransfer) {
  return Array.from(transfer.types).includes(STRUCTURE_MIME);
}

export function readStructureDrop(transfer: DataTransfer): LibraryStructure | null {
  if (!isStructureDrag(transfer)) return null;
  const role = transfer.getData(STRUCTURE_MIME);
  return role === "entity" || role === "class" || role === "lifeline" || role === "rack"
    ? role
    : null;
}

/** 从符号库往画布拖符号时写进 `dataTransfer` 的自定类型（内容是一段 JSON，见 [`SymbolDragPayload`]）。 */
const SYMBOL_MIME = "application/x-edraw-symbol";

/**
 * 拖动载荷：`symbol` 是符号目录里的标识（内置形状名，或符号包的 `包/符号`）；
 * `stencil` 是它引用的符号包符号，内置形状为 null——与插入请求的 `shape` + `stencil` 两个字段对应。
 */
export interface SymbolDragPayload {
  symbol: string;
  stencil: string | null;
}

/** 拖动开始：把载荷写进去，并声明只允许「复制」（放下去是插入一份，不是搬走什么）。 */
export function writeSymbolDrag(dataTransfer: DataTransfer, payload: SymbolDragPayload): void {
  dataTransfer.setData(SYMBOL_MIME, JSON.stringify(payload));
  dataTransfer.effectAllowed = "copy";
}

/** 这次拖动带的是不是一个符号（拖经画布时判断要不要接）。 */
export function isSymbolDrag(event: Pick<DragEvent, "dataTransfer">): boolean {
  const transfer = event.dataTransfer;
  return !!transfer && Array.from(transfer.types).includes(SYMBOL_MIME);
}

/**
 * 读出松开时的载荷：不是符号拖放（或者内容坏了）返回 null，调用方不要拦默认行为。
 * 画布的松开事件里 `dataTransfer` 一定在；类型上仍可能为 null，按「不是符号」处理。
 */
export function readSymbolDrop(event: Pick<DragEvent, "dataTransfer">): SymbolDragPayload | null {
  const transfer = event.dataTransfer;
  if (!transfer || !isSymbolDrag(event)) return null;
  try {
    const parsed: unknown = JSON.parse(transfer.getData(SYMBOL_MIME));
    if (typeof parsed !== "object" || parsed === null) return null;
    const { symbol, stencil } = parsed as Record<string, unknown>;
    if (typeof symbol !== "string" || symbol === "") return null;
    return { symbol, stencil: typeof stencil === "string" && stencil !== "" ? stencil : null };
  } catch {
    return null;
  }
}
