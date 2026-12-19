import { useState } from "react";

import { cn } from "@/lib/utils";

const round = (value: number) => Math.round(value * 100) / 100;

/**
 * 带前缀标签的数字输入：回车或失焦时提交，超出范围的值收到范围内，不是数字就退回原值。
 * 功能区「大小」菜单与页面设置面板共用。没在输入时显示的是外部值（选中别的元素会跟着变）。
 */
export function NumberField({
  label,
  value,
  min = -Infinity,
  max = Infinity,
  onCommit,
  className,
}: {
  /** 字段名（宽度 / 高度），显示在输入框前，也是无障碍名称。 */
  label: string;
  value: number;
  min?: number;
  max?: number;
  /** 回车或失焦时提交；值没变不提交。 */
  onCommit: (value: number) => void;
  className?: string;
}) {
  // 正在输入的草稿；null 表示没在输入，显示外部值
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft === null) return;
    const parsed = Number.parseFloat(draft);
    if (Number.isFinite(parsed)) {
      const next = round(Math.min(max, Math.max(min, parsed)));
      if (next !== value) onCommit(next);
    }
    setDraft(null);
  };

  return (
    <label className={cn("flex items-center gap-1 text-xs text-foreground", className)}>
      <span className="shrink-0">{label}</span>
      <input
        type="text"
        inputMode="decimal"
        aria-label={label}
        value={draft ?? String(round(value))}
        onFocus={() => setDraft(String(round(value)))}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            commit();
            event.currentTarget.blur();
          } else if (event.key === "Escape") {
            // 放弃输入：草稿清掉再失焦（失焦不会提交）
            setDraft(null);
            event.currentTarget.blur();
          }
        }}
        className="h-6 w-16 rounded-sm border border-border bg-background px-1.5 text-xs text-foreground outline-none focus:border-primary"
      />
    </label>
  );
}
