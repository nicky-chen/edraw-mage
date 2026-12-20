import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

/**
 * 色块与色块网格：取色菜单、功能区弹层与样式面板共用这一份画法。
 * 颜色都是文档数据（引擎下发的主题颜色、`documentColors` 的标准色池），走内联 style；
 * 选中态是品牌蓝描边 + 外圈，不要在各处自己拼按钮样式。
 */

/** 色块按钮的外框：尺寸两档 + 选中 / 悬停的描边（色块与「无颜色」格共用）。 */
export function swatchButtonClass(active: boolean, size: "sm" | "md"): string {
  return cn(
    size === "sm" ? "h-4 w-4" : "h-5 w-5",
    "rounded-sm border bg-background p-0",
    active
      ? "border-primary ring-1 ring-primary"
      : "border-border hover:ring-1 hover:ring-primary",
  );
}

/** 一个色块：`size` 小档 16px（菜单 / 弹层）、大档 20px（面板）；`active` 是当前值。 */
export function ColorSwatch({
  color,
  active = false,
  disabled = false,
  size = "sm",
  name,
  onPick,
}: {
  color: string;
  active?: boolean;
  disabled?: boolean;
  size?: "sm" | "md";
  /** 无障碍名称：默认是色值；分区色板可以带上分区名。 */
  name?: string;
  onPick: (color: string) => void;
}) {
  const label = name ?? color;
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={() => onPick(color)}
      className={swatchButtonClass(active, size)}
    >
      <span className="block h-full w-full rounded-sm" style={{ backgroundColor: color }} />
    </button>
  );
}

/** 色块网格：列数随色板变（运行时才知道），所以写在行内 style 里；`count` 个格子按行填。 */
export function SwatchGrid({
  columns,
  count,
  children,
}: {
  columns: number;
  count?: number;
  children: ReactNode;
}) {
  const cols = Math.max(columns, 1);
  const rows = count === undefined ? undefined : Math.max(1, Math.ceil(count / cols));
  return (
    <div
      className="grid gap-1"
      style={{
        gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
        gridTemplateRows: rows === undefined ? undefined : `repeat(${rows}, auto)`,
      }}
    >
      {children}
    </div>
  );
}