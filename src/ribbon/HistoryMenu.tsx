import { useLayoutEffect, useRef, type KeyboardEvent } from "react";
import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";

import { cn } from "@/lib/utils";

import type { HistoryEntry } from "@/lib/types/bindings/HistoryEntry";
import type { HistoryKind } from "@/lib/types/bindings/HistoryKind";

import { useCloseRibbonMenu } from "./RibbonMenu";

/** 历史下拉最多列这么多行；更早的折成最后一行。 */
export const HISTORY_LIST_MAX = 30;

/** 下拉里的一行。 */
export interface HistoryRow {
  /** 这一步的种类与数量；「更早的 N 步」那行没有。 */
  kind?: HistoryKind;
  count: number;
  /** 点这一行要跳几步。 */
  steps: number;
  /** 「更早的 N 步」那行折了多少步；普通行没有。 */
  older?: number;
}

/**
 * 把摘要的一侧（最近的在前）折成下拉的行：第 n 行 = 退 / 进 n 步。超过 `max` 行时只列前
 * `max - 1` 步，其余的折成最后一行「更早的 N 步」（点它 = 一直退到那里）。
 */
export function historyRows(
  entries: readonly HistoryEntry[] | null | undefined,
  max = HISTORY_LIST_MAX,
): HistoryRow[] {
  const list = entries ?? [];
  const shown = list.length > max ? list.slice(0, max - 1) : list;
  const rows: HistoryRow[] = shown.map((entry, index) => ({
    kind: entry.kind,
    count: entry.count,
    steps: index + 1,
  }));
  const older = list.length - shown.length;
  if (older > 0) rows.push({ count: 0, older, steps: list.length });
  return rows;
}

/** 行文案里不带「几个元素」的种类：页面操作与套主题不说数量，连接线的一次只动它自己。 */
const UNCOUNTED: ReadonlySet<HistoryKind> = new Set<HistoryKind>([
  "theme.apply",
  "layer.remove",
  "layer.discard",
  "page.add",
  "page.delete",
  "page.duplicate",
  "page.move",
  "page.rename",
  "page.setup",
  "page.fields",
  "page.guide",
  "page.resize",
  "page.background",
  "page.auto_expand",
  "page.fit",
  "connector.insert",
  "connector.endpoint",
  "connector.waypoint",
]);

/**
 * 一行的文案：种类名 + 数量摘要（「移动 3 个元素」「设置填充」）。
 * 只动了一个元素的不带数量；引擎新添、界面还没跟进的种类按「修改」显示。
 */
export function historyRowText(row: HistoryRow, t: TFunction): string {
  if (row.older !== undefined) return t("history.older", { count: row.older });
  const fallback = t("history.edit");
  if (row.kind === undefined) return fallback;
  const name = t(`history.${row.kind}`, { defaultValue: fallback });
  if (row.count < 2 || UNCOUNTED.has(row.kind)) return name;
  return `${name} ${t("history.elementCount", { count: row.count })}`;
}

/**
 * 历史下拉的内容（撤销或重做的一侧）：每行一步，点一行 = 一次跳到那一步（`onJump` 带要跳的步数）。
 * 放在功能区下拉菜单的浮层里。键盘：打开时焦点落在第一行，↑ ↓ 在行间走（到头绕回）、Home / End
 * 跳到首尾、回车选中，Esc 由浮层自己收起；菜单收起时焦点还给开菜单的箭头。
 */
export function HistoryList({
  entries,
  onJump,
}: {
  /** 摘要的一侧：撤销是「从最近到最早」，重做是「从下一步到最远」。 */
  entries: readonly HistoryEntry[] | null | undefined;
  onJump: (steps: number) => void;
}) {
  const { t } = useTranslation();
  const close = useCloseRibbonMenu();
  const rows = historyRows(entries);
  const listRef = useRef<HTMLDivElement>(null);
  /** 打开菜单时焦点所在的元素（箭头按钮）：菜单收起时还给它。 */
  const openerRef = useRef<HTMLElement | null>(null);
  /** 焦点此刻在列表里：只有这时（键盘操作、点了某一行）收起才把焦点还给箭头；点了别处关掉的不抢回来。 */
  const focusInside = useRef(false);

  const items = () =>
    Array.from(listRef.current?.querySelectorAll<HTMLButtonElement>("[role='menuitem']") ?? []);

  // 打开时跑一次：此刻焦点还在箭头上（键盘打开时）——先记下它，再把焦点挪到第一行
  useLayoutEffect(() => {
    const active = document.activeElement;
    openerRef.current = active instanceof HTMLElement && active !== document.body ? active : null;
    listRef.current
      ?.querySelector<HTMLButtonElement>("[role='menuitem']")
      ?.focus({ preventScroll: true });
  }, []);

  // 收起时把焦点还给箭头（键盘用户接着从箭头往下走）。必须在卸载的同步阶段做：点了别处关掉菜单时，
  // 这次提交发生在按下（pointerdown）之后、浏览器把焦点挪给被点的元素（mousedown 的默认行为）之前，
  // 先还、后被点的元素再拿走，焦点不会丢也不会抢；拖到后面的异步清理里就可能反过来把焦点抢回箭头。
  useLayoutEffect(
    () => () => {
      const opener = openerRef.current;
      if (focusInside.current && opener?.isConnected) opener.focus({ preventScroll: true });
    },
    [],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    // Esc 归浮层（它挂在 document 上收菜单），Tab 照常离开菜单
    if (event.key === "Escape" || event.key === "Tab") return;
    // 焦点在菜单里时按键归菜单：不再冒泡到 window 上的编辑器快捷键（方向键微调、回车进文字编辑、删除）
    event.stopPropagation();
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const buttons = items();
    if (buttons.length === 0) return;
    event.preventDefault();
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const target =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : index < 0
            ? event.key === "ArrowUp"
              ? buttons.length - 1
              : 0
            : (index + (event.key === "ArrowUp" ? -1 : 1) + buttons.length) % buttons.length;
    const button = buttons[target];
    button.focus();
    button.scrollIntoView?.({ block: "nearest" });
  };

  return (
    <div
      ref={listRef}
      className="max-h-64 overflow-y-auto"
      onKeyDown={onKeyDown}
      onFocus={() => {
        focusInside.current = true;
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) focusInside.current = false;
      }}
    >
      {rows.map((row) => (
        <button
          key={row.steps}
          type="button"
          role="menuitem"
          onClick={() => {
            close();
            onJump(row.steps);
          }}
          className={cn(
            "flex w-full items-center rounded-sm px-2 py-1 text-left text-foreground hover:bg-accent hover:text-primary focus:bg-accent focus:text-primary focus:outline-none",
            // 「更早的 N 步」上面隔一道线：它代表的是折起来的许多步
            row.older !== undefined && "mt-1 border-t border-border pt-1 text-muted-foreground",
          )}
        >
          {historyRowText(row, t)}
        </button>
      ))}
    </div>
  );
}
