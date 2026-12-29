// 删除 / 剪切之后右下角的「已删除 N 个元素 · 撤销」提示条：按撤销栈顶那一步的种类与数量出文案
// （动作名复用历史菜单的 `history.<键>` 词条）。历史一变（撤销、重做、再改图）栈顶就不是那一步，
// 提示随之收起——否则点它会撤错。

import type { TFunction } from "i18next";

import type { HistoryEntry } from "@/lib/types/bindings/HistoryEntry";

/** 会出提示条的历史种类：删掉东西的那几种，以及清空表格单元格（元素还在、文字没了）。 */
const HINTED: ReadonlySet<string> = new Set(["delete", "cut", "table.clear"]);

/** 提示条停这么久自己消失。 */
export const UNDO_HINT_MS = 6000;

export interface UndoHint {
  /** 这一步的标识：撤销栈深度 + 种类 + 数量。历史一变它就变。 */
  key: string;
  /** 这一步离栈顶多深：撤销栈的长度，1 就是栈顶。交给引擎核对「栈顶还是不是这一步」用。 */
  depth: number;
  kind: string;
  count: number;
}

/** 撤销栈顶（最近的一步）是删除 / 剪切时就给一条提示，否则没有。 */
export function undoHintOf(undo: readonly HistoryEntry[] | null | undefined): UndoHint | null {
  const top = undo?.[0];
  if (!top || !HINTED.has(top.kind)) return null;
  const depth = undo.length;
  return { key: `${depth}:${top.kind}:${top.count}`, depth, kind: top.kind, count: top.count };
}

/** 提示条的文案：「已删除 3 个元素」；清空单元格是「已清空 2 个单元格」。 */
export function undoHintText(hint: UndoHint, t: TFunction): string {
  if (hint.kind === "table.clear") return t("undoHint.clearMessage", { count: hint.count });
  return t("undoHint.message", { action: t(`history.${hint.kind}`), count: hint.count });
}
