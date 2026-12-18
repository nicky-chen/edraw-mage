import type { ReactNode } from "react";

import { Icon, type IconName } from "@/components/icons/Icon";
import { cn } from "@/lib/utils";

export interface RibbonButtonProps {
  icon: IconName;
  /** 显示文字；iconOnly 时只用于提示与无障碍名称。 */
  label: string;
  /** 带下拉菜单：右上角（大按钮）或文字后（小按钮）显示小箭头。 */
  menu?: boolean;
  disabled?: boolean;
  active?: boolean;
  onClick?: () => void;
}

const stateClass = (disabled?: boolean, active?: boolean) =>
  cn(
    disabled ? "text-disabled" : "text-foreground hover:bg-secondary",
    active && "bg-accent text-primary hover:bg-accent",
  );

/**
 * 大按钮：图标在上、12 号标签在下。功能区默认按钮形态。
 * `tall` 把标签压到底部，与组名同一行（用于单行分组的唯一按钮）；
 * `compact` 是缩小版（小图标 + 标签，高 32），用于两行堆叠的按钮网格。
 */
export function BigButton({
  icon,
  label,
  menu,
  disabled,
  active,
  onClick,
  iconSize = 32,
  tall = false,
  compact = false,
}: RibbonButtonProps & { iconSize?: number; tall?: boolean; compact?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "relative flex min-w-12 flex-col items-center rounded-md px-1 text-xs leading-4",
        tall
          ? "h-ribbon-tall justify-between pb-0.5 pt-1.5"
          : compact
            ? "h-8 justify-center gap-0 py-0.5"
            : "h-14 justify-start gap-0.5 pt-1",
        stateClass(disabled, active),
      )}
    >
      <Icon name={icon} size={iconSize} className={cn(disabled && "opacity-50")} />
      <span className="whitespace-nowrap">{label}</span>
      {menu && (
        <Icon name="caretDown" size={8} className="absolute right-0.5 top-0.5 text-tertiary" />
      )}
    </button>
  );
}

/** 中按钮：20px 图标与标签并排（工具类分组）。 */
export function MediumButton({ icon, label, menu, disabled, active, onClick }: RibbonButtonProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-7 items-center gap-1 rounded-md px-1.5 text-xs",
        stateClass(disabled, active),
      )}
    >
      <Icon name={icon} size={20} className={cn(disabled && "opacity-50")} />
      <span className="whitespace-nowrap">{label}</span>
      {menu && <Icon name="caretDown" size={10} className="text-tertiary" />}
    </button>
  );
}

/** 小按钮：16px 图标 + 12 号文字一行；iconOnly 时只有图标。 */
export function SmallButton({
  icon,
  label,
  menu,
  disabled,
  active,
  onClick,
  iconOnly = false,
}: RibbonButtonProps & { iconOnly?: boolean }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex h-6 items-center gap-1 rounded-md px-1.5 text-xs",
        iconOnly && "w-7 justify-center px-0",
        stateClass(disabled, active),
      )}
    >
      <Icon name={icon} size={16} className={cn(disabled && "opacity-50")} />
      {!iconOnly && <span className="whitespace-nowrap">{label}</span>}
      {menu && <Icon name="caretDown" size={10} className="text-tertiary" />}
    </button>
  );
}

/** 模拟下拉框：只读的白色边框盒子（静态外壳阶段不展开）。 */
export function ComboBox({ value, wide = false }: { value: string; wide?: boolean }) {
  return (
    <button
      type="button"
      aria-haspopup="listbox"
      className={cn(
        "flex h-6 items-center justify-between gap-2 rounded-sm border border-border bg-background px-2 text-xs text-foreground hover:border-muted-foreground/40",
        wide ? "w-combo-wide" : "w-14",
      )}
    >
      <span className="truncate">{value}</span>
      <Icon name="caretDown" size={10} className="shrink-0 text-tertiary" />
    </button>
  );
}

/**
 * 分组：左右内边距 8，组间 1px 竖线，组名居中贴底，右下角可带对话框启动器。
 * `label` 为空时仍保留底部行高，让相邻分组的组名对齐。
 */
export function RibbonGroup({
  label,
  launcher = false,
  children,
  className,
}: {
  label?: string;
  launcher?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className="relative flex h-full shrink-0 flex-col border-l border-border px-2 first:border-l-0">
      <div className={cn("flex min-h-0 flex-1 items-start gap-0.5 pt-1", className)}>
        {children}
      </div>
      <div className="flex h-5 items-center justify-center text-xs text-tertiary">{label}</div>
      {launcher && (
        <span className="absolute bottom-1 right-0.5 text-tertiary" aria-hidden="true">
          <Icon name="launcher" size={10} />
        </span>
      )}
    </div>
  );
}

/** 竖排的上下滚动按钮（画廊右侧）。 */
export function GalleryScroller({ prev, next }: { prev: string; next: string }) {
  return (
    <span className="flex h-12 flex-col justify-center">
      <button
        type="button"
        aria-label={prev}
        title={prev}
        className="flex h-5 w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary"
      >
        <Icon name="caretUp" size={10} />
      </button>
      <button
        type="button"
        aria-label={next}
        title={next}
        className="flex h-5 w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary"
      >
        <Icon name="caretDown" size={10} />
      </button>
    </span>
  );
}
