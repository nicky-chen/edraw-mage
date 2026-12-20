import { useRef, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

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
  /** 下拉是否开着（`aria-expanded`）；普通按钮不设。 */
  expanded?: boolean;
  /** 一句说明：给了就是悬浮提示「名称：说明」；不给提示只有名称。 */
  description?: string;
}

/** 悬浮提示：有说明是「名称：说明」，没有就是名称。 */
const buttonTitle = (label: string, description?: string) =>
  description ? `${label}：${description}` : label;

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
  expanded,
  description,
}: RibbonButtonProps & { iconSize?: number; tall?: boolean; compact?: boolean }) {
  return (
    <button
      type="button"
      title={buttonTitle(label, description)}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={expanded}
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
export function MediumButton({
  icon,
  label,
  menu,
  disabled,
  active,
  onClick,
  expanded,
  description,
}: RibbonButtonProps) {
  return (
    <button
      type="button"
      title={buttonTitle(label, description)}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={expanded}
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
  expanded,
  description,
}: RibbonButtonProps & { iconOnly?: boolean }) {
  return (
    <button
      type="button"
      title={buttonTitle(label, description)}
      aria-label={label}
      aria-pressed={active}
      aria-haspopup={menu ? "menu" : undefined}
      aria-expanded={expanded}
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

/**
 * 分组：左右内边距 8，组间 1px 竖线，组名居中贴底，右下角可带对话框启动器。
 * `label` 为空时仍保留底部行高，让相邻分组的组名对齐。
 * 启动器给 `true` 是装饰（还没接线的组）；给 `{ label, onClick }` 是能点的（打开对应的对话框或面板）。
 */
export function RibbonGroup({
  label,
  launcher = false,
  children,
  className,
}: {
  label?: string;
  launcher?:
    | boolean
    | {
        /** 无障碍名称与悬浮提示（「打开样式面板」）。 */
        label: string;
        onClick: () => void;
      };
  children: ReactNode;
  className?: string;
}) {
  return (
    <div className="relative flex h-full shrink-0 flex-col border-l border-border px-2 first:border-l-0">
      <div className={cn("flex min-h-0 flex-1 items-start gap-0.5 pt-1", className)}>
        {children}
      </div>
      <div className="flex h-5 items-center justify-center text-xs text-tertiary">{label}</div>
      {launcher === true && (
        <span className="absolute bottom-1 right-0.5 text-tertiary" aria-hidden="true">
          <Icon name="launcher" size={10} />
        </span>
      )}
      {typeof launcher === "object" && launcher !== null && (
        <button
          type="button"
          title={launcher.label}
          aria-label={launcher.label}
          onClick={launcher.onClick}
          className="absolute bottom-1 right-0.5 flex h-3.5 w-3.5 items-center justify-center rounded-sm text-tertiary hover:bg-secondary hover:text-foreground"
        >
          <Icon name="launcher" size={10} />
        </button>
      )}
    </div>
  );
}

/**
 * 分离按钮：左边的主体直接套用「上次使用的值」，右边的箭头打开弹层，两半分开响应。
 * `aria-haspopup` / `aria-expanded` 只挂在箭头上。`indicator` 是图标下方的色条，
 * 跟着选中对象当前的颜色走（颜色是文档数据，走内联 style）；为 null 时画一道斜线表示「无」。
 */
export function SplitMenuButton({
  icon,
  label,
  description,
  disabled,
  active,
  expanded,
  onMain,
  onToggle,
  indicator,
}: {
  icon: IconName;
  /** 显示文字，也是主区的名称。 */
  label: string;
  /** 一句说明（悬浮提示「名称：说明」）。 */
  description?: string;
  disabled?: boolean;
  /** 主体处于「当前就是这种状态」（比如已锁定）：高亮。 */
  active?: boolean;
  /** 弹层开着（箭头的 `aria-expanded`）。 */
  expanded?: boolean;
  /** 点主体：套用上次使用的值。 */
  onMain: () => void;
  /** 点箭头：开 / 收弹层。 */
  onToggle: () => void;
  /** 图标下方色条的颜色；undefined 不画色条，null 画「无颜色」。 */
  indicator?: string | null;
}) {
  const { t } = useTranslation();
  const arrowLabel = t("ribbon.moreOptions", { label });
  return (
    <span className="inline-flex h-6 items-stretch rounded-md border border-transparent hover:border-border data-[open=true]:border-border">
      <button
        type="button"
        title={buttonTitle(label, description)}
        aria-label={label}
        aria-pressed={active}
        disabled={disabled}
        onClick={onMain}
        className={cn(
          "flex items-center gap-1 rounded-l-md pl-1.5 pr-1 text-xs",
          stateClass(disabled, active),
        )}
      >
        {indicator === undefined ? (
          <Icon name={icon} size={16} className={cn(disabled && "opacity-50")} />
        ) : (
          <span className="flex h-4 w-4 flex-col items-center justify-center gap-px">
            <Icon name={icon} size={14} className={cn(disabled && "opacity-50")} />
            {indicator === null ? (
              <ColorBar />
            ) : (
              <ColorBar color={indicator} />
            )}
          </span>
        )}
        <span className="whitespace-nowrap">{label}</span>
      </button>
      <span className="my-1 w-px bg-border" aria-hidden="true" />
      <button
        type="button"
        title={buttonTitle(arrowLabel, description)}
        aria-label={arrowLabel}
        aria-haspopup="menu"
        aria-expanded={expanded}
        disabled={disabled}
        onClick={onToggle}
        className={cn(
          "flex w-5 items-center justify-center rounded-r-md",
          stateClass(disabled, expanded),
        )}
      >
        <Icon name="caretDown" size={10} className="text-tertiary" />
      </button>
    </span>
  );
}

/** 分离按钮图标下方的色条：有颜色是一根实色条，「无颜色」是一根带斜线的空条。 */
function ColorBar({ color }: { color?: string }) {
  if (!color) {
    return (
      <svg viewBox="0 0 16 3" width={16} height={3} aria-hidden="true">
        <rect x="0.5" y="0.5" width="15" height="2" className="fill-background stroke-muted-foreground" />
        <path d="M2 2.5 4 0.5" className="stroke-muted-foreground" strokeWidth="1" />
      </svg>
    );
  }
  return (
    <span
      data-color-bar
      className="block h-0.5 w-4 rounded-sm border border-border"
      style={{ backgroundColor: color }}
    />
  );
}

/**
 * 画廊：固定可视宽度的缩略图条（快速样式、主题），放不下的横向滚动；
 * 右侧上下箭头各滚一格（一格 = 第一个缩略图的宽度）。
 */
export function Gallery({
  prev,
  next,
  children,
}: {
  prev: string;
  next: string;
  children: ReactNode;
}) {
  const trackRef = useRef<HTMLDivElement>(null);
  const scroll = (direction: number) => {
    const track = trackRef.current;
    const first = track?.firstElementChild;
    if (!track || !first) return;
    track.scrollBy({ left: direction * (first.clientWidth + 2), behavior: "smooth" });
  };
  return (
    <div className="flex items-start gap-0.5">
      <div ref={trackRef} className="gallery-track flex w-gallery shrink-0 gap-0.5 overflow-x-auto">
        {children}
      </div>
      <span className="flex h-12 shrink-0 flex-col justify-center">
        <button
          type="button"
          aria-label={prev}
          title={prev}
          onClick={() => scroll(-1)}
          className="flex h-5 w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary"
        >
          <Icon name="caretUp" size={10} />
        </button>
        <button
          type="button"
          aria-label={next}
          title={next}
          onClick={() => scroll(1)}
          className="flex h-5 w-4 items-center justify-center rounded-sm text-tertiary hover:bg-secondary"
        >
          <Icon name="caretDown" size={10} />
        </button>
      </span>
    </div>
  );
}
